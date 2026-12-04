import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {createHash} from "node:crypto";
import type {WebContents} from "electron";
import {createTimelineDraft} from "../shared/timeline";
import {draftIdentity} from "../shared/studio-ai-v26";
import type {ReviewMediaAsset,ReviewMediaInventory} from "../shared/review-media";
import type {ReelRequest} from "../shared/studio-ai-reel-types";
import {requireMediaTools,runFfmpeg} from "./ffmpeg-tools";
import {StudioReelSession} from "./studio-ai-reel-service";
import {trackFromWindowsSamples} from "./studio-ai-face-detector";
const mock=vi.hoisted(()=>({root:"",response:1,dialogs:0}));
vi.mock("electron",()=>({app:{isPackaged:false},dialog:{showMessageBox:async()=>{mock.dialogs++;return {response:mock.response};}},BrowserWindow:{fromWebContents:()=>({isDestroyed:()=>false})},shell:{showItemInFolder:vi.fn()}}));
vi.mock("./config-service",()=>({getEpisodesRoot:()=>mock.root}));
vi.mock("./media-work-scheduler",()=>({mediaWorkStatus:()=>({capturing:0,finalizing:0,running:0}),onCapturePriorityChange:()=>()=>undefined,runCaptureYieldingWork:async(fn:(signal:AbortSignal)=>Promise<unknown>,signal?:AbortSignal)=>fn(signal??new AbortController().signal)}));
vi.mock("./local-project-save",()=>({withLocalProjectSave:async(_id:string,fn:()=>Promise<unknown>)=>fn()}));
vi.mock("./review-media-store",()=>({mediaFilePlaybackUrl:(p:string)=>p}));
vi.mock("./local-transcription-store",()=>({analyzeLocalReelSpeech:async()=>{throw Error("Windows model fixture not available");}}));
const digest=async(file:string)=>createHash("sha256").update(await fs.readFile(file)).digest("hex");
describe("native six-workstream reel execution",()=>{
 let root:string,episode:string,inventory:ReviewMediaInventory,request:ReelRequest,session:StudioReelSession;
 let originals:Record<string,string>;
 beforeEach(async()=>{
  mock.response=1;mock.dialogs=0;mock.root=await fs.mkdtemp(path.join(os.tmpdir(),"wai-reel-batch-"));root=mock.root;episode=path.join(root,"ep");
  for(const folder of ["Session","Program","Cameras","Audio","Originals"])await fs.mkdir(path.join(episode,folder),{recursive:true});
  const tools=await requireMediaTools();
  const assets:ReviewMediaAsset[]=[],manifest:Record<string,{relativePath:string;sizeBytes:number;sha256:string}>={};originals={};
  for(const [id,kind,color] of [["camera-1","camera","red"],["camera-2","camera","blue"],["morgan-mic","audio","440"],["guest-mic","audio","660"]] as const){
   const relative=kind==="camera"?path.join("Cameras",id+".webm"):path.join("Audio",id+".m4a");
   const editor=path.join(episode,relative);
   if(kind==="camera")await runFfmpeg(["-y","-v","error","-f","lavfi","-i","color=c="+color+":s=320x240:r=30:d=6","-c:v","libvpx",editor],tools);
   else await runFfmpeg(["-y","-v","error","-f","lavfi","-i","sine=frequency="+color+":sample_rate=48000:duration=6","-c:a","aac",editor],tools);
   const original=path.join(episode,"Originals",id+(kind==="camera"?".webm":".m4a"));
   await fs.copyFile(editor,original);
   const stat=await fs.stat(editor),sha256=await digest(original);
   manifest[id]={relativePath:path.relative(episode,original),sizeBytes:stat.size,sha256};
   originals[original]=sha256;originals[editor]=await digest(editor);
   assets.push({id,kind,label:id,relativePath:relative,filePath:editor,originalFilePath:original,status:"ready",message:"fixture",durationMs:6000,sizeBytes:stat.size,sourceVersion:[stat.size,stat.mtimeMs,stat.ctimeMs].join(":"),...(kind==="audio"?{audioSignal:"audible" as const}:{})});
  }
  await fs.writeFile(path.join(episode,"Session","imported-media.json"),JSON.stringify({version:2,assets:manifest}));
  const programFile=path.join(episode,"Program","program.webm");await fs.copyFile(assets[0].filePath!,programFile);
  const st=await fs.stat(programFile);
  inventory={episodeId:"ep",episodeFolder:episode,loadedAt:"fixture",hasPlayableProgram:true,message:"fixture",program:{id:"program",kind:"program",label:"Program",relativePath:"Program/program.webm",filePath:programFile,status:"ready",message:"fixture",durationMs:6000,sizeBytes:st.size,sourceVersion:[st.size,st.mtimeMs,st.ctimeMs].join(":")},cameras:assets.filter(a=>a.kind==="camera"),audio:assets.filter(a=>a.kind==="audio")};
  const draft=createTimelineDraft({episodeId:"ep",durationMs:6000,deviceDefaults:{cameras:{camera1:"a",camera2:"b"},microphones:{morganMic:"m1",guestMic:"m2"}}});
  await fs.writeFile(path.join(episode,"metadata.json"),JSON.stringify({id:"ep"}));
  await fs.writeFile(path.join(episode,"Session","draft-timeline.json"),JSON.stringify(draft));
  request={episodeId:"ep",expectedIdentity:draftIdentity(draft),startMs:0,endMs:2000,cameraA:"camera-1",cameraB:"camera-2",micA:"morgan-mic",micB:"guest-mic",mode:"stack",syncConfirmed:true,captions:false,sourceBasis:"verified-editor-copy"};
  session=new StudioReelSession({} as WebContents,()=>inventory,new AbortController().signal);
 },90000);
 afterEach(async()=>{if(root)await fs.rm(root,{recursive:true,force:true});});
 it("requires explicit editor-copy basis; prepares two distinct plans and renders both after one exact native approval",async()=>{
  await expect(session.prepare({...request,sourceBasis:"native-original"},"owner")).rejects.toThrow("Imported episode");
  await expect(session.prepareBatch([request,{...request,startMs:1000,endMs:3000}],"owner")).rejects.toThrow("distinct");
  await session.prepareBatch([request,{...request,startMs:3000,endMs:5000}],"owner");
  const batch=session.snapshot().reelBatch!;
  expect(batch.items).toHaveLength(2);expect(batch.items.every(i=>i.plan.sourceChecks.every(s=>!!s.protectedOriginal))).toBe(true);
  expect(mock.dialogs).toBe(0);
  await expect(session.renderBatch(batch.id,"wrong","owner")).rejects.toThrow();
  await session.renderBatch(batch.id,batch.batchHash,"owner");
  const done=session.snapshot().reelBatch!;expect(mock.dialogs).toBe(1);expect(done.status).toBe("finished");expect(done.items.map(i=>i.status)).toEqual(["completed","completed"]);
  expect(done.items.every(i=>i.receipt?.technicalStatus==="TECHNICALLY_VERIFIED")).toBe(true);
  expect(new Set(done.items.map(i=>i.receipt?.id)).size).toBe(2);
  for(const i of done.items){expect(await digest(i.receipt!.playbackUrl)).toBe(i.receipt!.sha256);expect(i.receipt?.durationMs).toBe(2000);}
  await expect(session.renderBatch(batch.id,batch.batchHash,"owner")).rejects.toThrow();
  for(const [f,sha] of Object.entries(originals))expect(await digest(f)).toBe(sha);
  const restarted=new StudioReelSession({} as WebContents,()=>inventory,new AbortController().signal);
  expect(await restarted.restore("ep","owner")).toMatchObject({restored:2,held:0});
  expect(restarted.snapshot().reelReceipts).toHaveLength(2);
 },180000);
 it("holds changed protected originals and declines cancelled approval",async()=>{
  await session.prepareBatch([request,{...request,startMs:3000,endMs:5000}],"owner");
  const batch=session.snapshot().reelBatch!;
  mock.response=0;await expect(session.renderBatch(batch.id,batch.batchHash,"owner")).rejects.toThrow("cancelled");
  expect(session.snapshot().reelReceipts).toHaveLength(0);
  mock.response=1;await fs.appendFile(inventory.cameras[0].originalFilePath!,"changed");
  await expect(session.prepare(request,"owner")).rejects.toThrow("Protected original");
 },90000);
});
describe("canonical framing from actual-sample schema",()=>{
 it("accepts bounded geometry and uses the canonical trajectory controller without inferring identity",()=>{
 const frames=Array.from({length:8},(_,i)=>({index:i,width:960,height:540,faces:[{x:180+i*20,y:100,width:100,height:120}]}));
 const t=trackFromWindowsSamples({schema:"studio.windows-face-samples.v1",frames},"camera-1",4000);
 expect(t.singleFaceSamples).toBe(8);expect(t.points[0].atMs).toBe(0);expect(t.points.at(-1)?.atMs).toBe(4000);expect(t.points.at(-1)!.x).toBeGreaterThan(t.points[0].x);
 expect(()=>trackFromWindowsSamples({schema:"studio.windows-face-samples.v1",frames:frames.map(f=>({...f,faces:[]}))},"camera-1",4000)).toThrow();
 });
});
