/** Dedicated portrait output. Uses the existing FFmpeg binaries and scheduler, not the full-episode export pipeline. */
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {createHash,randomUUID} from "node:crypto";
import {BrowserWindow,dialog,shell,type WebContents} from "electron";
import type {ReviewMediaInventory} from "../shared/review-media";
import type {ReelRequest,ReelSource,ReelPlan,ReelReceipt} from "../shared/studio-ai-reel-types";
import {validateReelRequest,validateReelCoverage,rmsWindows,planReelShots,reelCaptions,reelAss,reelRenderArgs,reelRangeAvailable} from "../shared/studio-ai-reel";
import {stableJson} from "../shared/studio-ai-v26";
import {parseReelAudio,compareReelAudio} from "../shared/studio-ai-output-audio";
import {localReelId,storeReelReceipt,recoverReelMetadata} from "../shared/studio-ai-reel-history";
import {getTimelineKeepRanges} from "../shared/timeline";
import {captionEditorialReview} from "../shared/vendor/studio-sprint27/production-captions.mjs";
import {episodeRoot,readSaved,hashAsset,safeFile,child,idle} from "./studio-ai-local-v26";
import {requireMediaTools,runFfmpeg,runFfprobe,runFfmpegWithProgress,type MediaTools} from "./ffmpeg-tools";
import {mediaFilePlaybackUrl} from "./review-media-store";
import {onCapturePriorityChange} from "./media-work-scheduler";
const hash=(value:unknown)=>createHash("sha256").update(stableJson(value)).digest("hex");
const sec=(n:number)=>(n/1000).toFixed(3);
type Bound={root:string;files:Record<string,string>;sources:ReelSource[];revision:string;draft:Awaited<ReturnType<typeof readSaved>>};
type Pending={plan:ReelPlan;request:ReelRequest;owner:string};
export async function hashReelFile(file:string,signal:AbortSignal){
 const handle=await fs.open(file,"r");try{const h=createHash("sha256"),buffer=Buffer.allocUnsafe(1024*1024),before=await handle.stat();let pos=0;
 while(pos<before.size){idle(signal);const n=Math.min(buffer.length,before.size-pos),r=await handle.read(buffer,0,n,pos);if(r.bytesRead!==n)throw Error("File changed during verification.");h.update(buffer.subarray(0,n));pos+=n;}
 const after=await handle.stat();if(before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)throw Error("File changed during verification.");return {sha256:h.digest("hex"),bytes:before.size};
 }finally{await handle.close();}
}
export async function verifyReelOutput(file:string,duration:number,tools:MediaTools,signal:AbortSignal){
 idle(signal);const probe=JSON.parse((await runFfprobe(["-v","error","-show_streams","-show_format","-of","json",file],tools)).stdout) as {streams?:{codec_type?:string;codec_name?:string;width?:number;height?:number;avg_frame_rate?:string;nb_frames?:string;duration?:string;start_time?:string}[];format?:{duration?:string}};
 const v=probe.streams?.filter(s=>s.codec_type==="video")??[],a=probe.streams?.filter(s=>s.codec_type==="audio")??[];
 if(v.length!==1||a.length!==1||v[0].width!==1080||v[0].height!==1920||v[0].codec_name!=="h264"||a[0].codec_name!=="aac"||v[0].avg_frame_rate!=="30/1"||Number(v[0].nb_frames)!==duration*30/1000)throw Error("Portrait output geometry, frame count or codec verification failed.");
 const durations=[probe.format?.duration,v[0].duration,a[0].duration].map(x=>Number(x)*1000);
 if(durations.some(x=>!Number.isFinite(x)||Math.abs(x-duration)>70)||[v[0].start_time,a[0].start_time].some(x=>!Number.isFinite(Number(x))||Math.abs(Number(x)*1000)>40))throw Error("Output audio/video clock or duration verification failed.");
 const decoded=await runFfmpeg(["-v","info","-i",file,"-map","0:v:0","-map","0:a:0","-af","volumedetect","-f","null","-"],tools,signal);
 return {...await hashReelFile(file,signal),audioAssessment:parseReelAudio(decoded.stderr)};
}
export class StudioReelSession{
 private pending?:Pending;
 private outputs=new Map<string,{root:string;file:string;owner:string;receipt:ReelReceipt}>();
 private controller?:AbortController;
 private status?:{phase:"preparing"|"rendering"|"validating";progress:number};
 constructor(private readonly contents:WebContents,private readonly inventory:()=>ReviewMediaInventory|undefined,private readonly lifetime:AbortSignal){}
 snapshot(){
  const episodeId=this.inventory()?.episodeId;
  const receipts=[...this.outputs.values()].filter(o=>o.receipt.episodeId===episodeId).map(o=>o.receipt).reverse();
  return {reelPlan:this.pending?.plan.episodeId===episodeId?this.pending?.plan:undefined,reelReceipt:receipts[0],reelReceipts:receipts,reelProgress:this.status};
 }
 clear(){this.cancel();this.pending=undefined;this.outputs.clear();}
 cancel(){this.controller?.abort(new Error("Reel processing cancelled."));}
 private async work<T>(phase:"preparing"|"rendering",fn:(signal:AbortSignal)=>Promise<T>){
  if(this.controller)throw Error("Reel processing already active.");
  const controller=new AbortController();this.controller=controller;this.status={phase,progress:0};
  const signal=AbortSignal.any([controller.signal,this.lifetime]);
  const unsub=onCapturePriorityChange(active=>{if(active)controller.abort(new Error("Reel processing stopped for recording."));});
  try{idle(signal);return await fn(signal);}finally{unsub();this.controller=undefined;this.status=undefined;}
 }
 private async bind(request:ReelRequest,signal:AbortSignal):Promise<Bound>{
  idle(signal);const media=this.inventory();if(!media||media.episodeId!==request.episodeId||!media.hasPlayableProgram)throw Error("Open the saved local episode in Review first.");
  const root=await episodeRoot(request.episodeId);
  if(path.relative(root,await fs.realpath(media.episodeFolder))!=="")throw Error("Review source folder changed.");
  try{await fs.lstat(path.join(root,"Session","imported-media.json"));throw Error("Imported or converted originals need verified clock mapping first.");}catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e;}
  const draft=await readSaved(root,request.episodeId,request.expectedIdentity);
  if(!reelRangeAvailable(getTimelineKeepRanges(draft),request.startMs,request.endMs))throw Error("This range crosses a removed section of the episode. Select a continuous retained range in Review.");
  const ids=validateReelRequest(request,draft.durationMs),catalog=[...media.cameras,...media.audio],sources:ReelSource[]=[],files:Record<string,string>={};
  for(const id of ids){
   const a=catalog.find(x=>x.id===id),tracks=draft.tracks.filter(x=>x.sourceAssetId===id&&x.includedInProgram);
   if(!a?.filePath||tracks.length!==1||!Number.isSafeInteger(a.durationMs)||a.durationMs!<=0)throw Error("Choose ready local original tracks.");
   const track=tracks[0];
   if(!Number.isSafeInteger(track.syncOffsetMs))throw Error("Source clock offset is unknown.");
   if(a.kind==="camera"&&track.kind!=="camera"||a.kind==="audio"&&track.kind!=="microphone")throw Error("Track type does not match the mapped source.");
   if(a.kind==="audio"&&(track.muted||a.audioSignal==="silent"))throw Error("Both microphone sources must be available and audible.");
   const pin=await hashAsset(root,a,track.syncOffsetMs,signal,media.episodeFolder);
   const focus=(n:number)=>Math.max(0,Math.min(1,(n+100)/200));
   files[id]=await safeFile(root,path.join(root,path.relative(path.resolve(media.episodeFolder),path.resolve(a.filePath))));
   sources.push({id,kind:pin.kind,durationMs:a.durationMs!,offsetMs:track.syncOffsetMs,focusX:focus(track.positionX),focusY:focus(track.positionY),...(a.kind==="audio"?{gain:track.volume/100}:{brightness:track.brightness/100}),sha256:pin.sha256,bytes:pin.bytes});
  }
  validateReelCoverage(request,sources);await readSaved(root,request.episodeId,request.expectedIdentity);idle(signal);
  if(this.inventory()!==media)throw Error("Review inventory changed during source verification.");
  return {root,files,sources,revision:hash(sources),draft};
 }
 private async levels(bound:Bound,id:string,start:number,duration:number,folder:string,tools:MediaTools,signal:AbortSignal){
  const src=bound.sources.find(x=>x.id===id)!;const out=path.join(folder,id+".pcm");
  await runFfmpeg(["-y","-v","error","-ss",sec(start+src.offsetMs),"-i",bound.files[id],"-t",sec(duration),"-map","0:a:0","-vn","-ac","1","-ar","8000","-f","s16le",out],tools,signal);
  const bytes=await fs.readFile(out);if(bytes.length!==duration*16)throw Error("Microphone decoded sample count does not match its source clock.");
  const samples=new Int16Array(bytes.length/2);for(let i=0;i<samples.length;i++)samples[i]=bytes.readInt16LE(i*2);
  return rmsWindows(samples,duration);
 }
 private async checkPrior(request:ReelRequest,bound:Bound,owner:string,signal:AbortSignal){
  if(request.priorReelId){const prior=this.outputs.get(request.priorReelId),s=prior?.receipt.revisionSource;if(!prior||prior.owner!==owner||prior.receipt.episodeId!==request.episodeId||!s||s.draftVersion!==bound.draft.version||s.sourceRevision!==bound.revision||s.cameraA!==request.cameraA||s.cameraB!==request.cameraB||s.micA!==request.micA||s.micB!==request.micB||s.wideCamera!==request.wideCamera)throw Error("The previous reel or its exact source revision is no longer current. Prepare a new independent reel.");const verified=await hashReelFile(await safeFile(prior.root,prior.file),signal);if(verified.sha256!==prior.receipt.sha256||verified.bytes!==prior.receipt.bytes)throw Error("The previous reel artifact changed.");}
 }
 async prepare(request:ReelRequest,owner:string){
  if(this.controller)throw Error("Reel processing already active.");
  this.pending=undefined;await this.work("preparing",async signal=>{
   const bound=await this.bind(request,signal),tools=await requireMediaTools(),duration=request.endMs-request.startMs;
   await this.checkPrior(request,bound,owner,signal);
   const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"wai-reel-analysis-"));
   try{
    const a=await this.levels(bound,request.micA,request.startMs,duration,tmp,tools,signal);
    const b=await this.levels(bound,request.micB,request.startMs,duration,tmp,tools,signal);
    const shots=planReelShots(request,a,b),captions=request.captions?reelCaptions(bound.draft.captions,request.startMs,request.endMs):[];
    if(request.captions&&!captions.length)throw Error("No saved captions cover this source interval. Transcribe or review captions first, or explicitly turn captions off.");
    const {episodeId,startMs,endMs,cameraA,cameraB,micA,micB,wideCamera,mode}=request;
    const captionReview=captionEditorialReview([],captions.map(c=>({start_ticks:c.startMs*90,end_ticks:c.endMs*90,text:c.text})));
    const body:Omit<ReelPlan,"planHash"|"expiresAt">={id:randomUUID(),episodeId,draftVersion:bound.draft.version,sourceRevision:bound.revision,...(request.priorReelId?{priorReelId:request.priorReelId}:{}),startMs,endMs,cameraA,cameraB,micA,micB,wideCamera,mode,sourceChecks:bound.sources,shots,captions,captionSize:request.captionSize??"standard",captionReview,captionTiming:"centisecond-nearest",audio:"continuous-two-microphone-mix",width:1080,height:1920,fps:30,qualityStatus:"EDITORIAL_REVIEW_REQUIRED"};
    idle(signal);await readSaved(bound.root,episodeId,request.expectedIdentity);
    this.pending={plan:{...body,planHash:hash(body),expiresAt:Date.now()+15*60*1000},request:{...request},owner};
   }finally{await fs.rm(tmp,{recursive:true,force:true});}
  });
 }
 async render(id:string,planHash:string,owner:string){
  const pending=this.pending;if(!pending||pending.plan.id!==id||pending.plan.planHash!==planHash||pending.owner!==owner||pending.plan.expiresAt<=Date.now())throw Error("Prepare a current exact reel plan.");
  const plan=pending.plan,request=pending.request;
  await this.work("rendering",async signal=>{
   const win=BrowserWindow.fromWebContents(this.contents);if(!win||win.isDestroyed())throw Error("Studio window is unavailable.");
   const answer=await dialog.showMessageBox(win,{type:"question",title:"Render reviewed portrait reel",message:"Render this exact 1080 × 1920 reel?",detail:((plan.endMs-plan.startMs)/1000)+" seconds · "+plan.shots.length+" shots · "+plan.captions.length+" captions\n"+plan.shots.map(s=>sec(s.startMs)+"–"+sec(s.endMs)+"s: "+s.layout).join("\n")+"\nSaved track treatments: "+plan.sourceChecks.map(s=>s.id+" "+(s.kind==="audio"?"gain "+(s.gain??1)+"×":"brightness "+(s.brightness??0))).join("; ")+"\nContinuous audio from confirmed microphones. Original files and the episode draft stay unchanged.\nPlan SHA-256: "+planHash,buttons:["Cancel","Render reel"],defaultId:0,cancelId:0,noLink:true});
   if(answer.response!==1)throw Error("Render cancelled. No media changed.");
   const bound=await this.bind(request,signal);
   await this.checkPrior(request,bound,owner,signal);
   if(plan.expiresAt<=Date.now()||bound.revision!==plan.sourceRevision||bound.draft.version!==plan.draftVersion)throw Error("Source or draft changed after plan review.");
   const tools=await requireMediaTools(),exports=path.join(bound.root,"Exports");
   await fs.mkdir(exports,{recursive:true});const es=await fs.lstat(exports);
   if(!es.isDirectory()||es.isSymbolicLink()||path.relative(exports,await fs.realpath(exports))!=="")throw Error("The export directory is not a safe local directory.");
   const folder=path.join(exports,"AI Reel "+plan.id);
   await fs.mkdir(folder);
   let published=false;
   try{
    const captionFile=plan.captions.length?path.join(folder,"captions.ass"):undefined,temporary=path.join(folder,".rendering.mp4"),final=path.join(folder,"reel.mp4");
    if(captionFile)await fs.writeFile(captionFile,reelAss(plan.captions,plan.captionSize),{encoding:"utf8",flag:"wx"});
    await runFfmpegWithProgress(reelRenderArgs(plan,bound.files,captionFile,temporary),{durationMs:plan.endMs-plan.startMs,signal,onProgress:p=>{this.status={phase:"rendering",progress:Math.min(99,p)};}},tools);
    this.status={phase:"validating",progress:99};
    const verification=await verifyReelOutput(temporary,plan.endMs-plan.startMs,tools,signal);
    // Independently rehash originals and compare the same saved draft before making output visible.
    const finalBound=await this.bind(request,signal);if(finalBound.revision!==plan.sourceRevision||finalBound.root!==bound.root)throw Error("Source changed during rendering; output held.");
    idle(signal);await safeFile(bound.root,temporary);await fs.rename(temporary,final);await safeFile(bound.root,final);
    const readback=await hashReelFile(final,signal);if(verification.sha256!==readback.sha256||verification.bytes!==readback.bytes)throw Error("Final reel readback mismatch.");
    const audioAssessment=compareReelAudio(verification.audioAssessment,request.priorReelId?this.outputs.get(request.priorReelId)?.receipt.audioAssessment:undefined);
    const receipt:ReelReceipt={id:plan.id,audioAssessment,episodeId:plan.episodeId,planHash,sha256:readback.sha256,bytes:readback.bytes,width:1080,height:1920,fps:30,durationMs:plan.endMs-plan.startMs,playbackUrl:mediaFilePlaybackUrl(final),qualityStatus:"EDITORIAL_REVIEW_REQUIRED",technicalStatus:"TECHNICALLY_VERIFIED",ownerApproved:false,audio:plan.audio,shotCount:plan.shots.length,captionCount:plan.captions.length,revisionSource:{draftVersion:plan.draftVersion,sourceRevision:plan.sourceRevision,startMs:plan.startMs,endMs:plan.endMs,cameraA:plan.cameraA,cameraB:plan.cameraB,micA:plan.micA,micB:plan.micB,wideCamera:plan.wideCamera,mode:plan.mode,captions:request.captions,captionSize:plan.captionSize},...(plan.priorReelId?{priorReelId:plan.priorReelId}:{})};
    await readSaved(bound.root,plan.episodeId,request.expectedIdentity);idle(signal);
    if(this.pending!==pending||this.inventory()?.episodeId!==plan.episodeId)throw Error("Reel approval or Review episode changed before publication.");
    const receiptTemp=path.join(folder,".receipt.tmp");
    await fs.writeFile(receiptTemp,JSON.stringify(storeReelReceipt(hash("local-reel-owner-v2:"+owner),plan,receipt),null,2),{encoding:"utf8",flag:"wx",mode:0o600});
    idle(signal);await fs.rename(receiptTemp,path.join(folder,"reel-receipt.json"));
    this.outputs.set(plan.id,{root:bound.root,file:final,owner,receipt});
    while(this.outputs.size>8){const oldest=this.outputs.keys().next().value;if(oldest===undefined)break;this.outputs.delete(oldest);}
    this.pending=undefined;published=true;
   }finally{if(!published){const stat=await fs.lstat(folder).catch(()=>undefined);if(stat?.isDirectory()&&!stat.isSymbolicLink()&&child(bound.root,folder)&&path.relative(folder,await fs.realpath(folder))==="")await fs.rm(folder,{recursive:true,force:true});}}
  });
 }
 async restore(episodeId:string,owner:string){
  const media=this.inventory();if(!media||media.episodeId!==episodeId)throw Error("Open the local episode first.");
  return this.work("preparing",async signal=>{
   const root=await episodeRoot(episodeId),exports=path.join(root,"Exports");
   if(path.relative(root,await fs.realpath(media.episodeFolder))!=="")throw Error("Review source folder changed.");
   const stat=await fs.lstat(exports).catch(e=>{if((e as NodeJS.ErrnoException).code==="ENOENT")return undefined;throw e;});
   if(!stat)return {restored:0,held:0};
   if(!stat.isDirectory()||stat.isSymbolicLink()||path.relative(exports,await fs.realpath(exports))!=="")throw Error("Unsafe export directory.");
   const entries=(await fs.readdir(exports,{withFileTypes:true})).filter(e=>e.isDirectory()&&!e.isSymbolicLink()&&e.name.startsWith("AI Reel ")&&localReelId(e.name.slice(8)));
   if(entries.length>256)throw Error("Too many export folders for bounded recovery. Use the existing export library.");
   const sorted=await Promise.all(entries.map(async e=>({name:e.name,mtime:(await fs.lstat(path.join(exports,e.name))).mtimeMs})));
   const tools=await requireMediaTools(),next=new Map<string,{root:string;file:string;owner:string;receipt:ReelReceipt}>();let held=0;
   for(const e of sorted.sort((a,b)=>b.mtime-a.mtime).slice(0,8).reverse()){
    idle(signal);if(this.inventory()?.episodeId!==episodeId)throw Error("Review episode changed.");
    try{
     const id=e.name.slice(8),folder=path.join(exports,e.name);
     const rp=await safeFile(root,path.join(folder,"reel-receipt.json"));
     if((await fs.stat(rp)).size>2*1024*1024)throw Error("Receipt exceeds recovery bound.");
     const data=recoverReelMetadata(JSON.parse(await fs.readFile(rp,"utf8")),hash("local-reel-owner-v2:"+owner),episodeId,id,hash);
     const file=await safeFile(root,path.join(folder,"reel.mp4"));
     const checked=await verifyReelOutput(file,data.receipt.durationMs,tools,signal);
     if(checked.sha256!==data.receipt.sha256||checked.bytes!==data.receipt.bytes)throw Error("Saved output no longer matches its receipt.");
     next.set(id,{root,file,owner,receipt:{...data.receipt,playbackUrl:mediaFilePlaybackUrl(file),audioAssessment:checked.audioAssessment}});
    }catch{idle(signal);held++;}
   }
   idle(signal);if(this.inventory()?.episodeId!==episodeId)throw Error("Review episode changed.");
   for(const [id,o] of this.outputs)if(o.receipt.episodeId===episodeId)this.outputs.delete(id);
   for(const [id,o] of next)this.outputs.set(id,o);
   while(this.outputs.size>8){const oldest=this.outputs.keys().next().value;if(oldest===undefined)break;this.outputs.delete(oldest);}
   return {restored:next.size,held};
  });
 }
 async open(id:string,owner:string){
  const o=this.outputs.get(id);if(!o||o.receipt.id!==id||o.owner!==owner||this.inventory()?.episodeId!==o.receipt.episodeId)throw Error("Select the current verified reel.");
  const file=await safeFile(o.root,o.file),readback=await hashReelFile(file,this.lifetime);
  if(readback.sha256!==o.receipt.sha256||readback.bytes!==o.receipt.bytes)throw Error("Export changed after verification.");
  shell.showItemInFolder(file);
 }
}
