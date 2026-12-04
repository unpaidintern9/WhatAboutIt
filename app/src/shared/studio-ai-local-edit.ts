import type { TimelineDraft, TimelineCaptionCue } from "./timeline";
import { applyTimelineEdit, getTimelineKeepRanges, setTimelineRange } from "./timeline";
export type LocalCaptionCut = { episodeId: string; draftVersion: number; cue: TimelineCaptionCue };
export function applyLocalCaptionCut(draft:TimelineDraft, request:LocalCaptionCut, now=new Date().toISOString()):TimelineDraft {
  const c=request.cue;
  if(!draft.nonDestructive||!draft.episodeId||draft.episodeId!==request.episodeId||draft.version!==request.draftVersion||!c||!Number.isSafeInteger(c.startMs)||!Number.isSafeInteger(c.endMs)||c.startMs<0||c.endMs<=c.startMs||c.endMs>draft.durationMs||!draft.tracks.some(x=>x.id==="program"))throw new Error("The local draft changed. Review the current transcript again.");
  if(!draft.captions.some(x=>x.id===c.id&&x.startMs===c.startMs&&x.endMs===c.endMs&&x.text===c.text))throw new Error("Caption evidence changed.");
  const ranges=getTimelineKeepRanges(draft);let cursor=c.startMs;
  for(const r of ranges){if(r.endMs<=cursor)continue;if(r.startMs>cursor)break;cursor=Math.max(cursor,r.endMs);if(cursor>=c.endMs)break;}
  if(cursor<c.endMs)throw new Error("This passage overlaps an existing cut. Review it in the timeline.");
  return applyTimelineEdit(setTimelineRange(draft,c.startMs,c.endMs,"program",now),"delete-section",now,"program");
}
