import { describe, expect, it } from "vitest";
import { createTimelineDraft, undoTimelineEdit } from "./timeline";
import { applyLocalCaptionCut } from "./studio-ai-local-edit";
const cue={id:"cue-1",startMs:1000,endMs:2000,text:"Existing local caption"};
const draft={...createTimelineDraft({episodeId:"episode-1",deviceDefaults:{cameras:{},microphones:{}}}),durationMs:5000,captions:[cue]};
const request={episodeId:"episode-1",draftVersion:draft.version,cue};
describe("local transcript cut adapter",()=>{
  it("creates a reversible existing timeline edit without altering the input",()=>{const next=applyLocalCaptionCut(draft,request,"2026-12-03T00:00:00Z");expect(draft.editLog).toHaveLength(0);expect(next.editLog.at(-1)).toMatchObject({type:"delete-section",timestampMs:1000,endTimestampMs:2000,targetTrackId:"program"});expect(undoTimelineEdit(next).editLog).toEqual(draft.editLog);});
  it("refuses stale drafts, foreign episodes and changed cues",()=>{expect(()=>applyLocalCaptionCut(draft,{...request,draftVersion:draft.version+1})).toThrow();expect(()=>applyLocalCaptionCut(draft,{...request,episodeId:"another"})).toThrow();expect(()=>applyLocalCaptionCut(draft,{...request,cue:{...cue,text:"different"}})).toThrow();});
});
