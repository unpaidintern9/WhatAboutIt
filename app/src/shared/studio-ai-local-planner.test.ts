import {describe,expect,it} from "vitest";
import {createTimelineDraft,undoTimelineEdit} from "./timeline";
import type {ReviewMediaInventory} from "./review-media";
import {planLocalRequest,applyLocalProposal} from "./studio-ai-local-planner";
import {parseVerifiedLocalRequest} from "./studio-ai-v26-request";
const draft={...createTimelineDraft({episodeId:"ep",durationMs:30000,deviceDefaults:{cameras:{camera2:"c"},microphones:{guestMic:"m"}}}),captions:[{id:"cue",startMs:1000,endMs:2000,text:"Exact words"}]};
const base={status:"ready" as const,message:"Ready",sourceVersion:"v1",durationMs:30000,relativePath:"local"};
const media:ReviewMediaInventory={episodeId:"ep",episodeFolder:"private",loadedAt:"now",hasPlayableProgram:true,message:"Ready",program:{...base,id:"program",label:"Program",kind:"program"},cameras:[{...base,id:"camera-2",label:"Camera 2",kind:"camera"}],audio:[{...base,id:"guest-mic",label:"Guest Mic",kind:"audio"}]};
describe("bounded local natural-language edits",()=>{
 it("prepares multi-track changes, groups them in one undo, never mutates original",()=>{const p=planLocalRequest("Brighten camera two a little and clean up the guest's microphone",draft,media).proposal!;expect(p.actions).toHaveLength(2);const next=applyLocalProposal(draft,media,p);expect(next.tracks.find(t=>t.sourceAssetId==="camera-2")?.brightness).toBe(10);expect(next.tracks.find(t=>t.sourceAssetId==="guest-mic")?.noiseReduction).toBe(20);expect(undoTimelineEdit(next).tracks).toEqual(draft.tracks);expect(draft.history).toHaveLength(0);});
 it("holds stale versions and changed source identity",()=>{const p=planLocalRequest("Brighten camera two",draft,media).proposal!;expect(()=>applyLocalProposal({...draft,version:draft.version+1},media,p)).toThrow();expect(()=>applyLocalProposal(draft,{...media,cameras:[{...media.cameras[0],sourceVersion:"v2"}]},p)).toThrow();});
 it("uses exact caption evidence and does not guess absent words or unsupported operations",()=>{expect(planLocalRequest('remove "Exact words"',draft,media).proposal?.actions).toHaveLength(1);expect(planLocalRequest('remove "not present"',draft,media).proposal).toBeUndefined();expect(planLocalRequest("delete all originals",draft,media).proposal).toBeUndefined();expect(planLocalRequest("find Exact words",draft,media).message).toContain("1 matching");});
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
