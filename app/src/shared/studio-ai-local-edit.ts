import {detailedCameraFinish, gentleCameraFinish} from "./auto-edit";
import type { TimelineDraft, TimelineCaptionCue } from "./timeline";
import { applyTimelineEdit, getTimelineKeepRanges, setTimelineRange, updateTimelineTrackMix, selectTimelinePoint, addCameraDecision, replaceTimelineCaptions } from "./timeline";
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

export type LocalAiEdit = LocalCaptionCut & { kind: "cut" } | {kind:"audio"|"video";episodeId:string;draftVersion:number;trackId:string;assetId:string;sourceVersion:string;amount:number} | {kind:"picture-finish";detail?:"stronger";episodeId:string;draftVersion:number;trackId:string;assetId:string;sourceVersion:string} | {kind:"camera";episodeId:string;draftVersion:number;trackId:string;assetId:string;sourceVersion:string;timestampMs:number} | {kind:"captions";episodeId:string;draftVersion:number;cues:TimelineCaptionCue[]};
export function applyLocalAiEdit(draft:TimelineDraft, request:LocalAiEdit, media:import("./review-media").ReviewMediaInventory, now=new Date().toISOString()):TimelineDraft {
  if(!draft.nonDestructive||draft.episodeId!==request.episodeId||draft.version!==request.draftVersion||media.episodeId!==request.episodeId)throw new Error("The local episode changed. Reopen and review the current draft.");
  if(request.kind==="cut"){
    if(!media.hasPlayableProgram)throw new Error("The local program is unavailable.");
    return applyLocalCaptionCut(draft,request,now);
  }
  if(request.kind==="captions"){
    if(!Array.isArray(request.cues)||request.cues.length<1||request.cues.length>50000||request.cues.some(c=>typeof c.id!=="string"||typeof c.text!=="string"||!c.text.trim()||!Number.isSafeInteger(c.startMs)||!Number.isSafeInteger(c.endMs)||c.startMs<0||c.endMs<=c.startMs||c.endMs>draft.durationMs))throw new Error("Caption timing is outside the current local recording.");
    return replaceTimelineCaptions(draft,request.cues,"Apply reviewed local transcription",now);
  }
  const track=draft.tracks.find(t=>t.id===request.trackId&&t.sourceAssetId===request.assetId);
  const asset=[media.program,...media.cameras,...media.audio].find(a=>a.id===request.assetId);
  if(!track||!asset||asset.status!=="ready"||!asset.sourceVersion||asset.sourceVersion!==request.sourceVersion)throw new Error("The selected local recording changed or is not ready.");
  if(request.kind==="picture-finish"){
    if(track.kind!=="camera" || asset.kind!=="camera" || !track.includedInProgram)throw Error("Select an available camera.");
    return updateTimelineTrackMix(draft,track.id,request.detail === "stronger" ? detailedCameraFinish : gentleCameraFinish,now);
  }
  if(request.kind==="camera"){
    if(track.kind!=="camera"||asset.kind!=="camera"||!track.includedInProgram||!Number.isSafeInteger(request.timestampMs)||request.timestampMs<0||request.timestampMs>=draft.durationMs)throw new Error("Select a valid camera and source time.");
    return addCameraDecision(selectTimelinePoint(draft,{timestampMs:request.timestampMs,trackId:track.id,source:"timeline"},now),track.id,"manual","Reviewed local camera selection",now);
  }
  if(!Number.isFinite(request.amount))throw new Error("Enter a finite adjustment.");
  if(request.kind==="audio"&&track.kind==="microphone"&&asset.kind==="audio"&&request.amount>=0&&request.amount<=100)return updateTimelineTrackMix(draft,track.id,{noiseReduction:request.amount},now);
  if(request.kind==="video"&&(track.kind==="camera"||track.kind==="program")&&asset.kind!=="audio"&&request.amount>=-100&&request.amount<=100)return updateTimelineTrackMix(draft,track.id,{brightness:request.amount},now);
  throw new Error("This adjustment is not available for the selected track.");
}
