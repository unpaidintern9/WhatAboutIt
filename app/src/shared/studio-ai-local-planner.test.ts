import {describe,expect,it} from "vitest";
import {createTimelineDraft,undoTimelineEdit,getTimelineKeepRanges,setTimelineRange} from "./timeline";
import type {ReviewMediaInventory} from "./review-media";
import {planLocalRequest,applyLocalProposal} from "./studio-ai-local-planner";
import {answerEditQuestion,editChoices} from "./studio-ai-edit-conversation";
import {parseVerifiedLocalRequest} from "./studio-ai-v26-request";
const draft={...createTimelineDraft({episodeId:"ep",durationMs:30000,deviceDefaults:{cameras:{camera2:"c"},microphones:{guestMic:"m"}}}),captions:[{id:"cue",startMs:1000,endMs:2000,text:"Exact words"}]};
const base={status:"ready" as const,message:"Ready",sourceVersion:"v1",durationMs:30000,relativePath:"local"};
const media:ReviewMediaInventory={episodeId:"ep",episodeFolder:"private",loadedAt:"now",hasPlayableProgram:true,message:"Ready",program:{...base,id:"program",label:"Program",kind:"program"},cameras:[{...base,id:"camera-2",label:"Camera 2",kind:"camera"}],audio:[{...base,id:"guest-mic",label:"Guest Mic",kind:"audio"}]};
describe("bounded local natural-language edits",()=>{
 it("prepares multi-track changes, groups them in one undo, never mutates original",()=>{const p=planLocalRequest("Brighten camera two a little and clean up the guest's microphone",draft,media).proposal!;expect(p.actions).toHaveLength(2);const next=applyLocalProposal(draft,media,p);expect(next.tracks.find(t=>t.sourceAssetId==="camera-2")?.brightness).toBe(10);expect(next.tracks.find(t=>t.sourceAssetId==="guest-mic")?.noiseReduction).toBe(20);expect(undoTimelineEdit(next).tracks).toEqual(draft.tracks);expect(draft.history).toHaveLength(0);});
 it("turns a plain HD request into a previewable, reversible camera finish",()=>{
   const q=answerEditQuestion("Make this look as HD as possible",undefined,draft,media);
   const action=answerEditQuestion("Camera 2",q.question,draft,media);
   const proposal=planLocalRequest(action.command!,draft,media).proposal!;
   const next=applyLocalProposal(draft,media,proposal);
   expect(next.tracks.find(t=>t.sourceAssetId==="camera-2")).toMatchObject({denoise:8,sharpness:10,contrast:102,zoom:100});
   expect(undoTimelineEdit(next).tracks).toEqual(draft.tracks);
 });
 it("offers a stronger finish from a conversational request and keeps framing",()=>{
   const q=answerEditQuestion("we also need enhanced better",undefined,draft,media);
   const action=answerEditQuestion("Camera 2",q.question,draft,media);
   const proposal=planLocalRequest(action.command!,draft,media).proposal!;
   expect(applyLocalProposal(draft,media,proposal).tracks.find(t=>t.sourceAssetId==="camera-2")).toMatchObject({sharpness:29,contrast:106,zoom:100});
 });
 it("holds stale versions and changed source identity",()=>{const p=planLocalRequest("Brighten camera two",draft,media).proposal!;expect(()=>applyLocalProposal({...draft,version:draft.version+1},media,p)).toThrow();expect(()=>applyLocalProposal(draft,{...media,cameras:[{...media.cameras[0],sourceVersion:"v2"}]},p)).toThrow();});
 it("uses exact caption evidence and does not guess absent words or unsupported operations",()=>{expect(planLocalRequest('remove "Exact words"',draft,media).proposal?.actions).toHaveLength(1);expect(planLocalRequest('remove "not present"',draft,media).proposal).toBeUndefined();expect(planLocalRequest("delete all originals",draft,media).proposal).toBeUndefined();expect(planLocalRequest("find Exact words",draft,media).message).toContain("1 matching");});
});

describe("guided local edits",()=>{
 it("uses the microphone selected in chat for the reviewed proposal",()=>{
   const first=answerEditQuestion("fix the audio",undefined,draft,media);
   const names=editChoices(first.question,draft,media);
   expect(names).toHaveLength(1);
   const next=answerEditQuestion(names[0],first.question,draft,media);
   const result=answerEditQuestion("too loud",next.question,draft,media);
   expect(planLocalRequest(result.command!,draft,media).proposal?.actions[0]).toMatchObject({kind:"gain",assetId:"guest-mic"});
   expect(answerEditQuestion("too loud",next.question,draft,{...media,audio:[]}).command).toBeUndefined();
 });
 it("asks again for missing times and accepts a typed range",()=>{
   const range=answerEditQuestion("Cut a section",undefined,draft,media).question;
   expect(answerEditQuestion("somewhere near the end",range,draft,media).question).toEqual(range);
   const command=answerEditQuestion("0:03 to 0:05",range,draft,media).command!;
   expect(planLocalRequest(command,draft,media).proposal?.actions[0]).toMatchObject({kind:"range-cut",startMs:3000,endMs:5000});
 });
});

describe("verified multi-operation local requests",()=>{
 it("resolves cuts, named gain, brightness and camera intervals in one typed request",()=>{
  const ops=parseVerifiedLocalRequest("cut 0.1 to 0.5; set guest mic gain to 1.2 and set camera two brightness to 0.05; use camera two from 3 to 4",draft,media);
  expect(ops.map(o=>o.kind)).toEqual(["cut","microphone-gain","brightness","camera"]);
  expect(ops[0]).toMatchObject({start_ticks:9000,end_ticks:45000});
  expect(ops[1]).toMatchObject({asset_id:"guest-mic",gain:1.2});
 });
 it("cuts one exact unique saved caption and holds absent or ambiguous text",()=>{
  expect(parseVerifiedLocalRequest('remove "Exact words"',draft,media)[0]).toMatchObject({kind:"cut",start_ticks:90000,end_ticks:180000,evidence_reference:"owner-reviewed-caption"});
  expect(()=>parseVerifiedLocalRequest('remove "not present"',draft,media)).toThrow();
  expect(()=>parseVerifiedLocalRequest('remove "Exact words"',{...draft,captions:[...draft.captions,{...draft.captions[0],id:"other",startMs:3000,endMs:4000}]},media)).toThrow();
 });
 it("does not split quoted caption text and fails the whole request on an unsupported clause",()=>{
  const d={...draft,captions:[{id:"quoted",startMs:1000,endMs:3000,text:"yes; and cut that"}]};
  expect(parseVerifiedLocalRequest('remove "yes; and cut that"; set guest mic gain to 1.2',d,media)).toHaveLength(2);
  expect(()=>parseVerifiedLocalRequest("cut 1 to 2; delete all originals",draft,media)).toThrow();
  expect(()=>parseVerifiedLocalRequest('remove "Exact words',draft,media)).toThrow();
  expect(()=>parseVerifiedLocalRequest("cut 1 to 2",draft,{...media,episodeId:"other"})).toThrow();
 });
});

describe("Sprint 29 actual local timeline editing",()=>{
 it("cuts the reviewed selection without cloud login, retains original and supports undo",()=>{
  const selected=setTimelineRange(draft,3000,5000,"program");
  const proposal=planLocalRequest("remove that part",selected,media).proposal!;
  expect(proposal.actions[0]).toMatchObject({kind:"range-cut",startMs:3000,endMs:5000});
  const next=applyLocalProposal(selected,media,proposal);
  expect(getTimelineKeepRanges(next)).toEqual([{startMs:0,endMs:3000},{startMs:5000,endMs:30000}]);
  expect(next.version).toBe(selected.version+1);
  expect(undoTimelineEdit(next).editLog).toEqual(selected.editLog);
  expect(selected.editLog).toEqual([]);
 });
 it("sets actual volume instead of noise reduction and supports grouped edits",()=>{
  const proposal=planLocalRequest("turn down the guest mic and cut 3 to 5",draft,media).proposal!;
  expect(proposal.actions.map(a=>a.kind)).toEqual(["gain","range-cut"]);
  const next=applyLocalProposal(draft,media,proposal);
  const t=next.tracks.find(t=>t.sourceAssetId==="guest-mic");
  expect(t?.volume).toBe(90);expect(t?.noiseReduction).toBe(0);
  expect(getTimelineKeepRanges(next)).toEqual([{startMs:0,endMs:3000},{startMs:5000,endMs:30000}]);
  expect(undoTimelineEdit(next).tracks).toEqual(draft.tracks);
 });
 it("does not fabricate selection, erase whole program or accept stale drafts",()=>{
  expect(planLocalRequest("remove that part",draft,media).proposal).toBeUndefined();
  expect(planLocalRequest("cut 0 to 30",draft,media).proposal).toBeUndefined();
  expect(planLocalRequest("cut 0.0001 to 1",draft,media).proposal).toBeUndefined();
  const entire={...draft,captions:[{id:"entire",startMs:0,endMs:30000,text:"all words"}]};
  expect(planLocalRequest('remove "all words"',entire,media).proposal).toBeUndefined();
  expect(planLocalRequest("cut 1 to 2; delete all originals",draft,media).proposal).toBeUndefined();
  const proposal=planLocalRequest("cut 3 to 5",draft,media).proposal!;
  expect(()=>applyLocalProposal({...draft,version:draft.version+1},media,proposal)).toThrow();
 });
 it("preserves quoted caption text with command-like words",()=>{
  const d={...draft,captions:[{id:"quote",startMs:1000,endMs:2000,text:"yes; and cut that"}]};
  expect(planLocalRequest('remove "yes; and cut that"; set guest mic volume to 80%',d,media).proposal?.actions.map(a=>a.kind)).toEqual(["cut","gain"]);
 });
});

describe("dialogue-directed local camera cuts", () => {
  it("resolves quoted dialogue and a second instruction atomically", () => {
    const answer = planLocalRequest('Start on Camera 2 when she says "Exact words", then cut to Camera 2 at 4 seconds',draft,media);
    expect(answer.proposal?.actions).toMatchObject([{kind:"camera",timestampMs:1000},{kind:"camera",timestampMs:4000}]);
    expect(planLocalRequest('Start on Camera 2 at 4 seconds, then cut to Camera 2 when she says "invented words"',draft,media).proposal).toBeUndefined();
    const repeated = {...draft,captions:[...draft.captions,{...draft.captions[0],id:"another",startMs:6000,endMs:7000}]};
    expect(planLocalRequest('Show Camera 2 when she says "Exact words"',repeated,media).message).toContain("more than once");
  });
});

describe("cutting on spoken words",()=>{
 const captions=[
   {id:"a",startMs:1000,endMs:2600,speaker:"Susan",text:"Well, he took me"},
   {id:"b",startMs:2600,endMs:4450,speaker:"Susan",text:"home in a buggy."},
   {id:"c",startMs:6400,endMs:8100,speaker:"Morgan",text:"Home in a buggy?"}];
 const episode={...draft,captions};
 it("previews every affected caption and applies the source cut in one undo",()=>{
   const answer=answerEditQuestion('Cut the part where Susan says “took me home”',undefined,episode,media);
   expect(answer.text).toContain("Well, he took me home in a buggy.");
   const proposal=planLocalRequest(answer.command!,episode,media).proposal!;
   expect(proposal.actions[0]).toMatchObject({kind:"range-cut",startMs:1000,endMs:4450});
   const edited=applyLocalProposal(episode,media,proposal);
   expect(answerEditQuestion('Cut “took me home”',undefined,edited,media).command).toBeUndefined();
   expect(getTimelineKeepRanges(undoTimelineEdit(edited))).toEqual(getTimelineKeepRanges(episode));
 });
 it("asks which occurrence to use and refuses stale choices",()=>{
   const question=answerEditQuestion('Remove “home in a buggy”',undefined,episode,media).question;
   expect(question?.step).toBe("quote-choice");
   expect(answerEditQuestion("option 2",question,episode,media).command).toBe("cut 6.4 to 8.1");
   expect(answerEditQuestion("2",question,{...episode,version:episode.version+1},media).command).toBeUndefined();
   expect(answerEditQuestion('cut the part where Morgan says “took me home”',undefined,episode,media).command).toBeUndefined();
 });
});
