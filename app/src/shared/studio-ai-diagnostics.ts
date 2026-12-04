import type {TimelineDraft} from "./timeline";
import type {ReviewMediaInventory} from "./review-media";
/** Allowlisted support facts only: no paths, episode names, dialogue, credentials or raw errors. */
export function editingDiagnostics(input:{appVersion?:string;episodeId?:string;draft?:TimelineDraft;media?:ReviewMediaInventory;loading:boolean;disabled:boolean;saved?:boolean;saveFailed?:boolean;signedIn:boolean;mode:"quick"|"verified"|"reels";outcome:string}){
 const {draft,media}=input;
 const current=!!input.episodeId&&draft?.episodeId===input.episodeId&&media?.episodeId===input.episodeId;
 const assets=current&&media?[media.program,...media.cameras,...media.audio]:[];
 const count=(kind:string)=>assets.filter(a=>a.kind===kind&&a.status==="ready").length;
 const selection=current?draft?.selection:undefined;
 const outcomes=["idle","proposal-ready","no-proposal","applied","apply-failed","undo-applied"];
 return {schema:"studio-editing-diagnostics.v1",appVersion:typeof input.appVersion==="string"&&/^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]{1,32})?$/.test(input.appVersion)?input.appVersion:"unknown",mode:input.mode,episodeOpen:!!input.episodeId,currentContext:current,loading:input.loading,captureActive:input.disabled,signedIn:input.signedIn,saveStatus:input.saveFailed?"failed":input.saved&&!draft?.hasUnsavedChanges?"saved":"pending",draftRevision:current?draft?.version:undefined,readyProgram:count("program"),readyCameras:count("camera"),readyMicrophones:count("audio"),importedSources:assets.filter(a=>!!a.originalFilePath).length,missingSources:assets.filter(a=>a.status!=="ready").length,captionCount:current?draft?.captions.length:undefined,selectedRange:!!selection&&selection.endTimestampMs!==undefined&&selection.endTimestampMs>selection.timestampMs,lastOutcome:outcomes.includes(input.outcome)?input.outcome:"unknown"};
}
