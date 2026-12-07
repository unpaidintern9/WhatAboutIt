/** Dedicated portrait output. Uses the existing FFmpeg binaries and scheduler, not the full-episode export pipeline. */
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {createHash,randomUUID} from "node:crypto";
import {BrowserWindow,dialog,shell,type WebContents} from "electron";
import type {ReviewMediaInventory} from "../shared/review-media";
import type {ReelRequest,ReelSource,ReelPlan,ReelReceipt,ReelBatch} from "../shared/studio-ai-reel-types";
import {validateReelRequest,validateReelCoverage,rmsWindows,planReelShots,reelCaptions,reelAss,reelRenderArgs,reelRangeAvailable,masteringFilter,parseReelLoudness} from "../shared/studio-ai-reel";
import {stableJson} from "../shared/studio-ai-v26";
import {parseReelAudio,compareReelAudio} from "../shared/studio-ai-output-audio";
import {localReelId,storeReelReceipt,recoverReelMetadata} from "../shared/studio-ai-reel-history";
import {getTimelineKeepRanges} from "../shared/timeline";
import {readReelExamples} from "./reel-preference-store";
import {fitReelPreference} from "../shared/reel-preference";
import {listSavedSocialClips} from "./export-store";
import {buildReelRanking,uncutReelPassages} from "../shared/studio-ai-reel-ranking";
import {analyzeLocalReelSpeech} from "./local-transcription-store";
import {detectReelFaces} from "./studio-ai-face-detector";
import {captionEditorialReview} from "../shared/vendor/studio-sprint27/production-captions.mjs";
import {episodeRoot,readSaved,hashAsset,safeFile,child,idle} from "./studio-ai-local-v26";
import {readImportedReelBindings,protectedOriginalForEditor} from "./studio-ai-imported-reel";
import {requireMediaTools,runFfmpeg,runFfprobe,runFfmpegWithProgress,type MediaTools} from "./ffmpeg-tools";
import {mediaFilePlaybackUrl} from "./review-media-store";
import {onCapturePriorityChange} from "./media-work-scheduler";
const hash=(value:unknown)=>createHash("sha256").update(stableJson(value)).digest("hex");
const sec=(n:number)=>(n/1000).toFixed(3);
type Bound={root:string;files:Record<string,string>;sources:ReelSource[];revision:string;draft:Awaited<ReturnType<typeof readSaved>>};
type Pending={plan:ReelPlan;request:ReelRequest;owner:string};
type BatchPending={review:ReelBatch;entries:Pending[];owner:string};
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
 private batch?:BatchPending;
 private outputs=new Map<string,{root:string;file:string;owner:string;receipt:ReelReceipt}>();
 private controller?:AbortController;
 private status?:{phase:"preparing"|"rendering"|"validating";progress:number};
 constructor(private readonly contents:WebContents,private readonly inventory:()=>ReviewMediaInventory|undefined,private readonly lifetime:AbortSignal){}
 snapshot(){
  const episodeId=this.inventory()?.episodeId;
  const receipts=[...this.outputs.values()].filter(o=>o.receipt.episodeId===episodeId).map(o=>o.receipt).reverse();
  return {reelPlan:this.pending?.plan.episodeId===episodeId?this.pending?.plan:undefined,reelReceipt:receipts[0],reelReceipts:receipts,reelBatch:this.batch?.review.episodeId===episodeId?this.batch?.review:undefined,reelProgress:this.status};
 }
 clear(){this.cancel();this.pending=undefined;this.batch=undefined;this.outputs.clear();}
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
  const imports=await readImportedReelBindings(root);
  if(imports&&request.sourceBasis!=="verified-editor-copy")throw Error("Imported episode: explicitly choose the verified editor-copy clock. Full-quality original-clock rendering remains unavailable.");
  const draft=await readSaved(root,request.episodeId,request.expectedIdentity);
  if(!reelRangeAvailable(getTimelineKeepRanges(draft),request.startMs,request.endMs))throw Error("This range crosses a removed section of the episode. Select a continuous retained range in Review.");
  const ids=validateReelRequest(request,draft.durationMs),catalog=[...media.cameras,...media.audio],sources:ReelSource[]=[],files:Record<string,string>={};
  for(const id of ids){
   const a=catalog.find(x=>x.id===id),tracks=draft.tracks.filter(x=>x.sourceAssetId===id&&x.includedInProgram);
   if(a?.isDownloadedReviewCopy)throw Error("This track is a downloaded review copy. Use Social Clip to edit it locally, or restore the original for verified reel production.");
   if(!a?.filePath||tracks.length!==1||!Number.isSafeInteger(a.durationMs)||a.durationMs!<=0)throw Error("Choose ready local original tracks.");
   const track=tracks[0];
   if(!Number.isSafeInteger(track.syncOffsetMs))throw Error("Source clock offset is unknown.");
   if(a.kind==="camera"&&track.kind!=="camera"||a.kind==="audio"&&track.kind!=="microphone")throw Error("Track type does not match the mapped source.");
   if(a.kind==="audio"&&(track.muted||a.audioSignal==="silent"))throw Error("Both microphone sources must be available and audible.");
   const protectedOriginal=imports?await protectedOriginalForEditor(root,media.episodeFolder,a,imports,signal):undefined;
   const pin=await hashAsset(root,protectedOriginal?{...a,originalFilePath:undefined}:a,track.syncOffsetMs,signal,media.episodeFolder);
   const focus=(n:number)=>Math.max(0,Math.min(1,(n+100)/200));
   files[id]=await safeFile(root,path.join(root,path.relative(path.resolve(media.episodeFolder),path.resolve(a.filePath))));
   sources.push({id,kind:pin.kind,durationMs:a.durationMs!,offsetMs:track.syncOffsetMs,focusX:focus(track.positionX),focusY:focus(track.positionY),...(a.kind==="audio"?{gain:track.volume/100,audioTreatment:{audioPreset:track.audioPreset,noiseReduction:track.noiseReduction,noiseGateDb:track.noiseGateDb,deEsser:track.deEsser,compression:track.compression,eqLowDb:track.eqLowDb,eqMidDb:track.eqMidDb,eqHighDb:track.eqHighDb}}:{
    brightness:track.brightness/100,
    pictureTreatment:{contrast:track.contrast??100,saturation:track.saturation??100,temperature:track.temperature??0,tint:track.tint??0,denoise:track.denoise??0,sharpness:track.sharpness??0}
   }),sha256:pin.sha256,bytes:pin.bytes,...(protectedOriginal?{protectedOriginal}:{})});
  }
  validateReelCoverage(request,sources);await readSaved(root,request.episodeId,request.expectedIdentity);idle(signal);
  if(this.inventory()!==media)throw Error("Review inventory changed during source verification.");
  return {root,files,sources,revision:hash(sources),draft};
 }
 private async levels(bound:Bound,id:string,start:number,duration:number,folder:string,tools:MediaTools,signal:AbortSignal){
  const src=bound.sources.find(x=>x.id===id)!;const out=path.join(folder,id+".pcm");
  // Trim decoded PCM after downmix/resampling, not compressed AAC packet timestamps.
  // Never pad a short source or truncate a mismatched byte buffer after the fact.
  const expectedSamples=duration*8;
  await runFfmpeg(["-y","-v","error","-ss",sec(start+src.offsetMs),"-i",bound.files[id],"-map","0:a:0","-vn","-af","aformat=channel_layouts=mono,aresample=8000,atrim=end_sample="+expectedSamples+",asetpts=N/SR/TB","-ac","1","-ar","8000","-f","s16le",out],tools,signal);
  const bytes=await fs.readFile(out);if(bytes.length!==expectedSamples*2)throw Error("Microphone decoded sample count does not match its source clock: expected "+expectedSamples+", received "+bytes.length/2+".");
  const samples=new Int16Array(bytes.length/2);for(let i=0;i<samples.length;i++)samples[i]=bytes.readInt16LE(i*2);
  return rmsWindows(samples,duration);
 }
 private async checkPrior(request:ReelRequest,bound:Bound,owner:string,signal:AbortSignal){
  if(request.priorReelId){const prior=this.outputs.get(request.priorReelId),s=prior?.receipt.revisionSource;if(!prior||prior.owner!==owner||prior.receipt.episodeId!==request.episodeId||!s||s.draftVersion!==bound.draft.version||s.sourceRevision!==bound.revision||s.cameraA!==request.cameraA||s.cameraB!==request.cameraB||s.micA!==request.micA||s.micB!==request.micB||s.wideCamera!==request.wideCamera)throw Error("The previous reel or its exact source revision is no longer current. Prepare a new independent reel.");const verified=await hashReelFile(await safeFile(prior.root,prior.file),signal);if(verified.sha256!==prior.receipt.sha256||verified.bytes!==prior.receipt.bytes)throw Error("The previous reel artifact changed.");}
 }
 private async prepareOne(request:ReelRequest,owner:string,signal:AbortSignal):Promise<Pending>{
   const bound=await this.bind(request,signal),tools=await requireMediaTools(),duration=request.endMs-request.startMs;
   await this.checkPrior(request,bound,owner,signal);
   const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"wai-reel-analysis-"));
   try{
    const a=await this.levels(bound,request.micA,request.startMs,duration,tmp,tools,signal);
    const b=await this.levels(bound,request.micB,request.startMs,duration,tmp,tools,signal);
    const speechEvidence=request.speechAware?await analyzeLocalReelSpeech(request.episodeId,[request.micA,request.micB].map(id=>({file:bound.files[id],startMs:request.startMs+bound.sources.find(s=>s.id===id)!.offsetMs})),duration,tmp,tools,signal):undefined;
    const shots=planReelShots(request,a,b,speechEvidence),captions=request.captions?reelCaptions(bound.draft.captions,request.startMs,request.endMs):[];
    if(request.captions&&!captions.length)throw Error("No saved captions cover this source interval. Transcribe or review captions first, or explicitly turn captions off.");
    const {episodeId,startMs,endMs,cameraA,cameraB,micA,micB,wideCamera,mode}=request;
    const faceTracks=request.faceCenter?await (async()=>{const used=new Set(shots.flatMap(s=>s.layout==="stack"?[cameraA,cameraB]:s.layout==="speaker-a"?[cameraA]:s.layout==="speaker-b"?[cameraB]:[]));const out=[];for(const id of used){idle(signal);out.push(await detectReelFaces(bound.files[id],startMs+bound.sources.find(s=>s.id===id)!.offsetMs,duration,id,path.join(tmp,"faces-"+id),tools,signal));}if(!out.length)throw Error("Face centering is for individual or stacked speaker views, not the wide-only layout.");return out;})():undefined;
    const captionReview=captionEditorialReview([],captions.map(c=>({start_ticks:c.startMs*90,end_ticks:c.endMs*90,text:c.text})));
    const body:Omit<ReelPlan,"planHash"|"expiresAt">={id:randomUUID(),episodeId,draftVersion:bound.draft.version,sourceRevision:bound.revision,...(request.priorReelId?{priorReelId:request.priorReelId}:{}),startMs,endMs,cameraA,cameraB,micA,micB,wideCamera,mode,sourceChecks:bound.sources,shots,captions,...(speechEvidence?{speechEvidence}:{}),...(faceTracks?{faceTracks}:{}),sourceBasis:request.sourceBasis??"native-original",...(request.enhanceAudio?{mastering:{targetLufs:bound.draft.loudnessTargetLufs,truePeakDb:bound.draft.truePeakDb}}:{}),captionSize:request.captionSize??"standard",captionReview,captionTiming:"centisecond-nearest",audio:"continuous-two-microphone-mix",width:1080,height:1920,fps:30,qualityStatus:"EDITORIAL_REVIEW_REQUIRED"};
    if(body.mastering)masteringFilter(body.mastering);
    idle(signal);await readSaved(bound.root,episodeId,request.expectedIdentity);
    return {plan:{...body,planHash:hash(body),expiresAt:Date.now()+15*60*1000},request:{...request},owner};
   }finally{await fs.rm(tmp,{recursive:true,force:true});}
 }
 async prepare(request:ReelRequest,owner:string){
  if(this.controller)throw Error("Reel processing already active.");
  this.pending=undefined;this.batch=undefined;
  await this.work("preparing",async signal=>{this.pending=await this.prepareOne(request,owner,signal);});
 }
 async prepareBatch(requests:ReelRequest[],owner:string){
  if(this.controller)throw Error("Reel processing already active.");
  if(!Array.isArray(requests)||requests.length<2||requests.length>5)throw Error("Review two to five distinct reel intervals.");
  const first=requests[0];
  for(const r of requests)if(!r||r.episodeId!==first.episodeId||r.expectedIdentity!==first.expectedIdentity||r.cameraA!==first.cameraA||r.cameraB!==first.cameraB||r.micA!==first.micA||r.micB!==first.micB||r.wideCamera!==first.wideCamera||r.priorReelId||r.sourceBasis!==first.sourceBasis||r.mode!==first.mode||r.captions!==first.captions||r.captionSize!==first.captionSize||r.enhanceAudio!==first.enhanceAudio||r.speechAware!==first.speechAware||r.faceCenter!==first.faceCenter)throw Error("Batch items must share one exact source draft and production profile.");
  const intervals=[...requests].sort((a,b)=>a.startMs-b.startMs);
  if(intervals.some((r,i)=>!Number.isSafeInteger(r.startMs)||!Number.isSafeInteger(r.endMs)||r.endMs-r.startMs<2000||r.endMs-r.startMs>120000||i>0&&r.startMs<intervals[i-1].endMs)||intervals.reduce((n,r)=>n+r.endMs-r.startMs,0)>300000)throw Error("Batch intervals must be distinct, 2–120 seconds each, at most 300 seconds total.");
  this.pending=undefined;this.batch=undefined;
  await this.work("preparing",async signal=>{
   const entries:Pending[]=[];
   for(const r of requests){idle(signal);entries.push(await this.prepareOne(r,owner,signal));}
   if(entries.some(x=>x.plan.sourceRevision!==entries[0].plan.sourceRevision||x.plan.draftVersion!==entries[0].plan.draftVersion))throw Error("Source or saved draft changed across batch preparation.");
   const id=randomUUID(),expiresAt=Date.now()+15*60*1000;
   for(const e of entries)e.plan.expiresAt=expiresAt;
   const batchHash=hash({id,episodeId:first.episodeId,plans:entries.map(e=>e.plan.planHash)});
   this.batch={owner,entries,review:{id,episodeId:first.episodeId,batchHash,expiresAt,status:"prepared",items:entries.map(e=>({plan:e.plan,status:"prepared"}))}};
  });
 }
 async render(id:string,planHash:string,owner:string){
  const pending=this.pending;if(!pending||pending.plan.id!==id||pending.plan.planHash!==planHash||pending.owner!==owner||pending.plan.expiresAt<=Date.now())throw Error("Prepare a current exact reel plan.");
  const plan=pending.plan;
  await this.work("rendering",async signal=>{
   const win=BrowserWindow.fromWebContents(this.contents);if(!win||win.isDestroyed())throw Error("Studio window is unavailable.");
   const answer=await dialog.showMessageBox(win,{type:"question",title:"Render reviewed portrait reel",message:"Render this exact 1080 × 1920 reel?",detail:((plan.endMs-plan.startMs)/1000)+" seconds · "+plan.shots.length+" shots · "+plan.captions.length+" captions\n"+plan.shots.map(s=>sec(s.startMs)+"–"+sec(s.endMs)+"s: "+s.layout).join("\n")+"\nSaved track treatments: "+plan.sourceChecks.map(s=>s.id+" "+(s.kind==="audio"?"gain "+(s.gain??1)+"×":"brightness "+(s.brightness??0))).join("; ")+"\nSource basis: "+(plan.sourceBasis==="verified-editor-copy"?"editor copies; protected originals checked, no original-clock equivalence claim":"native originals")+". "+(plan.faceTracks?.length?"Smooth local face-geometry centering on "+plan.faceTracks.length+" mapped speaker cameras. ":"")+"Continuous audio from confirmed microphones; saved noise reduction/EQ/compression apply. "+(plan.mastering?"Normalize to "+plan.mastering.targetLufs+" LUFS, "+plan.mastering.truePeakDb+" dBTP. ":"")+"Original files and the episode draft stay unchanged.\nPlan SHA-256: "+planHash,buttons:["Cancel","Render reel"],defaultId:0,cancelId:0,noLink:true});
   if(answer.response!==1)throw Error("Render cancelled. No media changed.");
   await this.renderOne(pending,signal,()=>this.pending===pending);
   this.pending=undefined;
  });
 }
 async renderBatch(id:string,batchHash:string,owner:string){
  const b=this.batch;
  if(!b||b.owner!==owner||b.review.id!==id||b.review.batchHash!==batchHash||b.review.status!=="prepared"||b.review.expiresAt<=Date.now())throw Error("Prepare a current exact batch.");
  await this.work("rendering",async signal=>{
   const win=BrowserWindow.fromWebContents(this.contents);if(!win||win.isDestroyed())throw Error("Studio window unavailable.");
   const detail=b.entries.map((e,i)=>"Reel "+(i+1)+": "+sec(e.plan.startMs)+"–"+sec(e.plan.endMs)+"s, "+e.plan.shots.length+" shots, "+e.plan.captions.length+" captions; "+e.plan.sourceBasis+(e.plan.mastering?", mastered":"")+"\n"+e.plan.planHash).join("\n\n");
   const answer=await dialog.showMessageBox(win,{type:"question",title:"Approve exact reel batch",message:"Render these "+b.entries.length+" reviewed reels sequentially?",detail:detail+"\n\nBatch SHA-256: "+batchHash+"\nExisting recordings and drafts remain unchanged. Failed items are not published; completed outputs are retained.",buttons:["Cancel","Render batch"],defaultId:0,cancelId:0,noLink:true});
   if(answer.response!==1)throw Error("Batch approval cancelled.");
   if(this.batch!==b||b.review.expiresAt<=Date.now())throw Error("Batch expired before approval.");
   b.review.status="running";
   try{
    for(let i=0;i<b.entries.length;i++){
     const item=b.review.items[i],entry=b.entries[i];
     if(signal.aborted){item.status="cancelled";continue;}
     item.status="rendering";
     try{item.receipt=await this.renderOne(entry,signal,()=>this.batch===b);item.status="completed";}
     catch(e){item.status=signal.aborted?"cancelled":"failed";item.message=signal.aborted?"Cancelled. Completed outputs are retained.":(e instanceof Error?e.message.slice(0,500):"Render failed. Prepare a fresh exact plan.");}
    }
   }finally{for(const item of b.review.items)if(item.status==="prepared"||item.status==="rendering")item.status="cancelled";b.review.status="finished";}
  });
 }
 private async renderOne(pending:Pending,signal:AbortSignal,current:()=>boolean):Promise<ReelReceipt>{
   const {plan,request,owner}=pending,planHash=plan.planHash;
   idle(signal);if(!current()||plan.expiresAt<=Date.now())throw Error("Reel approval is stale.");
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
    const loudness=plan.mastering?parseReelLoudness((await runFfmpeg(["-v","info","-i",temporary,"-map","0:a:0","-af",masteringFilter(plan.mastering)+":print_format=json","-f","null","-"],tools,signal)).stderr,plan.mastering):undefined;
    if(plan.mastering&&!loudness?.withinTolerance)throw Error("Mastered output did not meet measured loudness/true-peak tolerance. Review the microphone settings or render without normalization.");
    // Independently rehash originals and compare the same saved draft before making output visible.
    const finalBound=await this.bind(request,signal);if(finalBound.revision!==plan.sourceRevision||finalBound.root!==bound.root)throw Error("Source changed during rendering; output held.");
    idle(signal);await safeFile(bound.root,temporary);await fs.rename(temporary,final);await safeFile(bound.root,final);
    const readback=await hashReelFile(final,signal);if(verification.sha256!==readback.sha256||verification.bytes!==readback.bytes)throw Error("Final reel readback mismatch.");
    const audioAssessment=compareReelAudio(verification.audioAssessment,request.priorReelId?this.outputs.get(request.priorReelId)?.receipt.audioAssessment:undefined);
    const receipt:ReelReceipt={id:plan.id,audioAssessment,...(loudness?{loudness}:{}),episodeId:plan.episodeId,planHash,sha256:readback.sha256,bytes:readback.bytes,width:1080,height:1920,fps:30,durationMs:plan.endMs-plan.startMs,playbackUrl:mediaFilePlaybackUrl(final),qualityStatus:"EDITORIAL_REVIEW_REQUIRED",technicalStatus:"TECHNICALLY_VERIFIED",ownerApproved:false,audio:plan.audio,shotCount:plan.shots.length,captionCount:plan.captions.length,revisionSource:{draftVersion:plan.draftVersion,sourceRevision:plan.sourceRevision,startMs:plan.startMs,endMs:plan.endMs,cameraA:plan.cameraA,cameraB:plan.cameraB,micA:plan.micA,micB:plan.micB,wideCamera:plan.wideCamera,mode:plan.mode,captions:request.captions,captionSize:plan.captionSize,enhanceAudio:!!plan.mastering,sourceBasis:plan.sourceBasis,speechAware:!!plan.speechEvidence,faceCenter:!!plan.faceTracks?.length},...(plan.priorReelId?{priorReelId:plan.priorReelId}:{})};
    await readSaved(bound.root,plan.episodeId,request.expectedIdentity);idle(signal);
    if(!current()||this.inventory()?.episodeId!==plan.episodeId)throw Error("Reel approval or Review episode changed before publication.");
    const receiptTemp=path.join(folder,".receipt.tmp");
    await fs.writeFile(receiptTemp,JSON.stringify(storeReelReceipt(hash("local-reel-owner-v2:"+owner),plan,receipt),null,2),{encoding:"utf8",flag:"wx",mode:0o600});
    idle(signal);await fs.rename(receiptTemp,path.join(folder,"reel-receipt.json"));
    this.outputs.set(plan.id,{root:bound.root,file:final,owner,receipt});
    while(this.outputs.size>8){const oldest=this.outputs.keys().next().value;if(oldest===undefined)break;this.outputs.delete(oldest);}
    published=true;return receipt;
   }finally{if(!published){const stat=await fs.lstat(folder).catch(()=>undefined);if(stat?.isDirectory()&&!stat.isSymbolicLink()&&child(bound.root,folder)&&path.relative(folder,await fs.realpath(folder))==="")await fs.rm(folder,{recursive:true,force:true});}}
 }
 async rankingContext(episodeId:string,expectedIdentity:string,goal:string,targetMs:number,selection?:{startMs:number;endMs:number}){
  const media=this.inventory();if(!media||media.episodeId!==episodeId)throw Error("Open the current saved episode.");
  return this.work("preparing",async signal=>{
   const root=await episodeRoot(episodeId);
   if(path.relative(root,await fs.realpath(media.episodeFolder))!=="")throw Error("Review folder changed.");
   const draft=await readSaved(root,episodeId,expectedIdentity);
   if(selection && (!Number.isSafeInteger(selection.startMs) || !Number.isSafeInteger(selection.endMs) || selection.endMs<=selection.startMs || selection.startMs!==draft.selection?.timestampMs || selection.endMs!==draft.selection?.endTimestampMs)) throw Error("The selected passage changed. Select it in Review and try again.");
   const ranges=getTimelineKeepRanges(draft).map(r=>selection ? {startMs:Math.max(selection.startMs,r.startMs),endMs:Math.min(selection.endMs,r.endMs)} : r).filter(r=>r.endMs>r.startMs);
   const examples=await readReelExamples();
   const preference=fitReelPreference([...examples.values()]);
   const wantsNew = !selection && /\b(?:more|different|another|fresh|new (?:clips?|reels?|moments?|highlights?))\b/i.test(goal) && !/\b(?:remake|recut|re-edit|same passage)\b/i.test(goal);
   const available = wantsNew ? uncutReelPassages(ranges,(await listSavedSocialClips(episodeId)).flatMap(c=>c.sourceRange?[c.sourceRange]:[])) : ranges;
   const context=buildReelRanking(draft.captions,draft.durationMs,available,targetMs,goal,randomUUID(),preference);
   const win=BrowserWindow.fromWebContents(this.contents);if(!win||win.isDestroyed())throw Error("Studio window unavailable.");
   const answer=await dialog.showMessageBox(win,{type:"question",title:"Compare local highlight candidates",message:"Share these "+context.candidates.length+" exact caption excerpts for editorial ranking?",detail:(selection?"Selected passage "+(selection.startMs/1000)+"–"+(selection.endMs/1000)+" seconds. ":"")+"Sample of "+context.eligibleCount+" non-overlapping eligible caption windows. This is not exhaustive episode-wide semantic coverage. The private text-ranking service receives these excerpts and saves the result. No recording or paths are uploaded.\n\n"+context.prompt,buttons:["Cancel","Rank selected excerpts"],defaultId:0,cancelId:0,noLink:true});
   if(answer.response!==1)throw Error("Highlight context sharing cancelled.");
   idle(signal);await readSaved(root,episodeId,expectedIdentity);if(this.inventory()?.episodeId!==episodeId)throw Error("Episode changed.");
   return context;
  });
 }
 async confirmRankingDraft(episodeId:string,identity:string){
  const media=this.inventory();if(!media||media.episodeId!==episodeId)throw Error("The local episode changed.");
  idle(this.lifetime);const root=await episodeRoot(episodeId);await readSaved(root,episodeId,identity);
  if(this.inventory()?.episodeId!==episodeId)throw Error("The local episode changed.");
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
     const loudness=data.plan.mastering?parseReelLoudness((await runFfmpeg(["-v","info","-i",file,"-map","0:a:0","-af",masteringFilter(data.plan.mastering)+":print_format=json","-f","null","-"],tools,signal)).stderr,data.plan.mastering):undefined;
     if(data.plan.mastering&&!loudness?.withinTolerance)throw Error("Recovered mastering evidence does not pass.");
     next.set(id,{root,file,owner,receipt:{...data.receipt,playbackUrl:mediaFilePlaybackUrl(file),audioAssessment:checked.audioAssessment,...(loudness?{loudness}:{})}});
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
