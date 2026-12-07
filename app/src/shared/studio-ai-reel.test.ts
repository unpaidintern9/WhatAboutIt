import {describe,expect,it} from "vitest";
import {planReelShots,reelCaptions,reelAss,validateReelRequest,validateReelCoverage,rmsWindows,reelRenderArgs,reelCaptionCandidates,reelContextCandidates,reelRangeAvailable,reviseReelSelection} from "./studio-ai-reel";
import type {ReelRequest,ReelPlan,ReelSource} from "./studio-ai-reel-types";
const request:ReelRequest={episodeId:"episode",expectedIdentity:"saved",startMs:1000,endMs:16000,cameraA:"camera-1",cameraB:"camera-2",micA:"morgan-mic",micB:"guest-mic",wideCamera:"camera-3",mode:"auto",syncConfirmed:true,captions:true};
const sources:ReelSource[]=[request.cameraA,request.cameraB,request.wideCamera!,request.micA,request.micB].map((id,i)=>({id,kind:i<3?"video":"audio",durationMs:20000,offsetMs:0,focusX:.5,focusY:.5,sha256:"a".repeat(64),bytes:100}));
describe("bounded portrait reel plan",()=>{
 it("requires explicit sync confirmation and distinct physical assignments",()=>{expect(validateReelRequest(request,20000)).toHaveLength(5);expect(()=>validateReelRequest({...request,micB:request.micA},20000)).toThrow();expect(()=>validateReelRequest({...request,endMs:16001},20000)).toThrow();expect(()=>validateReelCoverage(request,[...sources.slice(0,4),{...sources[4],offsetMs:6000}])).toThrow();});
 it("uses sustained acoustic evidence for focus, stack and wide without inventing reactions",()=>{const a=[...Array(8).fill(-20),...Array(8).fill(-25),...Array(8).fill(-55),...Array(6).fill(-60)],b=[...Array(8).fill(-55),...Array(8).fill(-24),...Array(8).fill(-20),...Array(6).fill(-60)];const s=planReelShots(request,a,b);expect(s.map(x=>x.layout)).toEqual(["speaker-a","stack","speaker-b","wide"]);expect(s[0].startMs).toBe(0);expect(s.at(-1)?.endMs).toBe(15000);expect(s.every((v,i)=>i===0||v.startMs===s[i-1].endMs)).toBe(true);});
 it("rejects steady weak background and brief isolated microphone spikes",()=>{
  const a=Array(30).fill(-35),b=Array(30).fill(-60);a[10]=-12;b[15]=-10;
  expect(planReelShots(request,a,b).map(s=>s.layout)).toEqual(["wide"]);
  expect(planReelShots({...request,wideCamera:undefined},a,b).map(s=>s.layout)).toEqual(["stack"]);
 });
 it("keeps short alternating interruptions stable and manual layouts unchanged",()=>{
  const a=Array.from({length:30},(_,i)=>i%2?-55:-20),b=Array.from({length:30},(_,i)=>i%2?-20:-55);
  expect(planReelShots(request,a,b).map(s=>s.layout)).toEqual(["wide"]);
  expect(planReelShots({...request,mode:"speaker-a"}).map(s=>s.layout)).toEqual(["speaker-a"]);
  expect(()=>planReelShots(request,a.slice(1),b)).toThrow();
 });
 it("returns only distinct actual matching caption ranges without padding short cues",()=>{
  const c={id:"a",startMs:1100,endMs:3400,text:"Exact words"};
  const candidates=reelCaptionCandidates([c,{...c,id:"b"},{...c,id:"c",startMs:5000,endMs:6000},{...c,id:"d",startMs:7001,endMs:10001,text:"More exact words"},{...c,id:"e",startMs:11000,endMs:14000,text:"Other subject"}],20000,"exact words");
  expect(candidates.map(x=>[x.startMs,x.endMs])).toEqual([[1100,3400],[7000,10100]]);
  expect(reelCaptionCandidates([c],20000,"absent")).toEqual([]);
 });
 it("rejects unsupported saved treatments instead of silently substituting",()=>{
  expect(()=>validateReelCoverage(request,[{...sources[0],brightness:.2},...sources.slice(1)])).toThrow();
  expect(()=>validateReelCoverage(request,[...sources.slice(0,4),{...sources[4],gain:NaN}])).toThrow();
  expect(()=>validateReelCoverage(request,[{...sources[0],gain:1},...sources.slice(1)])).toThrow();
 });
 it("requires exact decoded sample coverage",()=>{expect(rmsWindows(new Int16Array(8000),1000)).toEqual([-120,-120]);expect(()=>rmsWindows(new Int16Array(7999),1000)).toThrow();});
 it("preserves repeated spoken words, rebases captions, rejects overlapping or unsafe control text",()=>{const c={id:"a",startMs:1100,endMs:1500,text:"yes yes"};const v=reelCaptions([c,{...c,id:"b"},{...c,id:"c",startMs:2000,endMs:2500}],1000,3000);expect(v).toHaveLength(2);expect(v[0]).toEqual({startMs:100,endMs:500,text:"yes yes"});expect(reelAss(v)).toContain("yes yes");expect(()=>reelCaptions([c,{...c,id:"b",text:"{\\pos(0,0)}"}],1000,3000)).toThrow();});
 it("builds a real two-input stack and a single continuous audio mix",()=>{const p:ReelPlan={id:"id",episodeId:request.episodeId,draftVersion:1,sourceRevision:"a",startMs:request.startMs,endMs:request.endMs,cameraA:request.cameraA,cameraB:request.cameraB,micA:request.micA,micB:request.micB,wideCamera:request.wideCamera,mode:"stack",sourceChecks:sources,shots:planReelShots({...request,mode:"stack"}),captions:[],captionTiming:"centisecond-nearest",audio:"continuous-two-microphone-mix",width:1080,height:1920,fps:30,qualityStatus:"EDITORIAL_REVIEW_REQUIRED",planHash:"x",expiresAt:0};p.sourceChecks=sources.map(s=>s.id===request.cameraA?{...s,brightness:.05}:s.id===request.micA?{...s,gain:1.2}:s);const f=reelRenderArgs(p,Object.fromEntries(sources.map(x=>[x.id,x.id+".mov"])),undefined,"result.mp4");expect(f.join(" ")).toContain("eq=brightness=0.05");expect(f.join(" ")).toContain("volume=1.2");expect(f.join(" ")).toContain("vstack=inputs=2:shortest=1");expect(f.join(" ")).toContain("amix=inputs=2:duration=shortest");expect(f.at(-1)).toBe("result.mp4");});
 it("renders the saved camera finish and rejects out-of-bounds values",()=>{
   const p:ReelPlan={id:"finish",episodeId:request.episodeId,draftVersion:1,sourceRevision:"source",startMs:1000,endMs:3000,cameraA:request.cameraA,cameraB:request.cameraB,micA:request.micA,micB:request.micB,mode:"speaker-a",sourceChecks:sources.map(s=>s.id===request.cameraA?{...s,brightness:.04,pictureTreatment:{sharpness:29,denoise:12,contrast:106,saturation:104}}:s),shots:[{startMs:0,endMs:2000,layout:"speaker-a",reason:"mapped speaker"}],captions:[],captionTiming:"centisecond-nearest",audio:"continuous-two-microphone-mix",width:1080,height:1920,fps:30,qualityStatus:"EDITORIAL_REVIEW_REQUIRED",planHash:"finish",expiresAt:0};
   const render=()=>reelRenderArgs(p,Object.fromEntries(sources.map(s=>[s.id,s.id+".mov"])),undefined,"clip.mp4").join(" ");
   expect(render()).toContain("eq=brightness=0.04:contrast=1.06:saturation=1.04,hqdn3d=0.48:0.48:0.72:0.72,unsharp=5:5:0.43:5:5:0");
   p.sourceChecks[0].pictureTreatment={sharpness:101};
   expect(render).toThrow("camera treatment");
 });

});

describe("Sprint 29 reel selection and revision",()=>{
 it("never renders across an existing removed program interval",()=>{
  expect(reelRangeAvailable([{startMs:0,endMs:1000},{startMs:1000,endMs:2000}],0,2000)).toBe(true);
  expect(reelRangeAvailable([{startMs:0,endMs:1000},{startMs:2000,endMs:6000}],500,3500)).toBe(false);
 });
 it("finds distinct contiguous whole-caption context near the requested duration",()=>{
  const rows=Array.from({length:12},(_,i)=>({id:String(i),startMs:i*2500,endMs:(i+1)*2500,text:i===2||i===9?"exact subject":"context"}));
  const v=reelContextCandidates(rows,30000,"exact subject",15000);
  expect(v.length).toBeGreaterThan(0);expect(v.every(c=>c.endMs-c.startMs>=9750&&c.endMs-c.startMs<=19500&&c.text.includes("exact subject"))).toBe(true);
  expect(reelContextCandidates(rows,30000,"invented quote",15000)).toEqual([]);
  expect(v.every((a,i)=>v.slice(i+1).every(b=>a.endMs<=b.startMs||b.endMs<=a.startMs))).toBe(true);
 });
 it("keeps source mappings and unrelated settings when revising an exact prior reel",()=>{
  const source={draftVersion:1,sourceRevision:"source",startMs:1000,endMs:16000,cameraA:"a",cameraB:"b",micA:"m1",micB:"m2",mode:"auto" as const,captions:true};
  expect(reviseReelSelection("make it 10 seconds",source)).toEqual({...source,endMs:11000});
  expect(reviseReelSelection("show both of us",source)).toEqual({...source,mode:"stack"});
  expect(()=>reviseReelSelection("use the wide camera",source)).toThrow();
  expect(()=>reviseReelSelection("make it 30 seconds",source)).toThrow();
  expect(()=>reviseReelSelection("delete all originals",source)).toThrow();
 });
});
