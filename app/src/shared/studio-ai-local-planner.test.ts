import {describe,expect,it} from "vitest";
import {createTimelineDraft,undoTimelineEdit} from "./timeline";
import type {ReviewMediaInventory} from "./review-media";
import {planLocalRequest,applyLocalProposal} from "./studio-ai-local-planner";
const draft={...createTimelineDraft({episodeId:"ep",durationMs:30000,deviceDefaults:{cameras:{camera2:"c"},microphones:{guestMic:"m"}}}),captions:[{id:"cue",startMs:1000,endMs:2000,text:"Exact words"}]};
const base={status:"ready" as const,message:"Ready",sourceVersion:"v1",durationMs:30000,relativePath:"local"};
const media:ReviewMediaInventory={episodeId:"ep",episodeFolder:"private",loadedAt:"now",hasPlayableProgram:true,message:"Ready",program:{...base,id:"program",label:"Program",kind:"program"},cameras:[{...base,id:"camera-2",label:"Camera 2",kind:"camera"}],audio:[{...base,id:"guest-mic",label:"Guest Mic",kind:"audio"}]};
describe("bounded local natural-language edits",()=>{
 it("prepares multi-track changes, groups them in one undo, never mutates original",()=>{const p=planLocalRequest("Brighten camera two a little and clean up the guest's microphone",draft,media).proposal!;expect(p.actions).toHaveLength(2);const next=applyLocalProposal(draft,media,p);expect(next.tracks.find(t=>t.sourceAssetId==="camera-2")?.brightness).toBe(10);expect(next.tracks.find(t=>t.sourceAssetId==="guest-mic")?.noiseReduction).toBe(20);expect(undoTimelineEdit(next).tracks).toEqual(draft.tracks);expect(draft.history).toHaveLength(0);});
 it("holds stale versions and changed source identity",()=>{const p=planLocalRequest("Brighten camera two",draft,media).proposal!;expect(()=>applyLocalProposal({...draft,version:draft.version+1},media,p)).toThrow();expect(()=>applyLocalProposal(draft,{...media,cameras:[{...media.cameras[0],sourceVersion:"v2"}]},p)).toThrow();});
 it("uses exact caption evidence and does not guess absent words or unsupported operations",()=>{expect(planLocalRequest('remove "Exact words"',draft,media).proposal?.actions).toHaveLength(1);expect(planLocalRequest('remove "not present"',draft,media).proposal).toBeUndefined();expect(planLocalRequest("delete all originals",draft,media).proposal).toBeUndefined();expect(planLocalRequest("find Exact words",draft,media).message).toContain("1 matching");});
});
