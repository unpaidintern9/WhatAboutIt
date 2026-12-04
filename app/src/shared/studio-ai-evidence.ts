import { record, rows, string, ticks, jobId } from "./studio-ai-production";
import {renderDirectionEvidence,type RenderDirectionEvidence} from "./studio-ai-v26-direction";
export type EditorialEvidence={requested?:number;proposed?:number;eligible?:number;newRender?:number;reused?:number;shortfall?:number;reason:string;scope:string;clips:{title:string;excerpt:string;duration?:number;reusedJob?:string}[];rejections:{title:string;reason:string}[]};
export type ProductionEvidence={direction?:RenderDirectionEvidence;audio:string[];audioAccepted:boolean;pacing?:{proposed?:number;removed?:number;seconds?:number;unresolved:boolean;decisions:string[]};configuration:string[];findings:{title:string;evidence:string;correction:string}[]};
const count=(v:unknown):number|undefined=>ticks(v)?v:undefined;
const finite=(v:unknown):v is number=>typeof v==="number"&&Number.isFinite(v);
export function parseEditorialEvidence(value:unknown):EditorialEvidence|undefined {
 const r=record(value);if(!Object.keys(r).length)return undefined;
 const clips=rows(r.clips),scope=record(r.editorial_scope),comparison=record(r.comparison),boundary=record(r.boundary_refinement);
 const rejected=[...rows(r.editorial_rejections),...rows(comparison.rejections),...rows(boundary.rejections),...rows(r.global_rejections)];
 const rejections=rejected.flatMap(x=>{const reason=string(x.reason_full)||string(x.reason)||(Array.isArray(x.reasons)?x.reasons.filter((v):v is string=>typeof v==="string").join("; "):"");return reason?[{title:string(record(x.candidate).title)||"Excluded suggestion",reason}]:[];});
 const c=clips.flatMap(x=>{const a=record(x.candidate),reuse=record(x.reused_export);return typeof a.exact_excerpt==="string"&&a.exact_excerpt.trim()&&a.quality_status!=="QUALITY_REJECTED"?[{title:string(a.title)||"Highlight",excerpt:a.exact_excerpt.slice(0,4000),duration:finite(a.duration_seconds)?a.duration_seconds:undefined,reusedJob:jobId(reuse.job_id)?reuse.job_id:undefined}]:[];});
 return {requested:count(r.requested_clip_count??r.requested_count),proposed:Array.isArray(r.clips)?clips.length:count(r.returned_count),eligible:count(r.planned_clip_count??r.production_eligible_count),newRender:count(r.new_render_actions),reused:count(r.reused_clip_count),shortfall:count(r.shortfall),reason:string(r.shortfall_reason),scope:string(scope.kind),clips:c.slice(0,50),rejections:rejections.slice(0,50)};
}
export function parseProductionEvidence(value:unknown):ProductionEvidence {
 const v=record(value),a=record(v.audio_quality_acceptance),p=record(v.pacing_review),edit=record(v.editing),cfg=record(record(v.effective_configuration).production),review=record(record(v.model_review).disposition);
 const audio:string[]=[];
 if(a.status!=="NOT_REQUESTED"){
   if(finite(a.actual_integrated_lufs))audio.push(a.actual_integrated_lufs.toFixed(2)+" LUFS");
   if(finite(a.actual_true_peak_dbtp))audio.push(a.actual_true_peak_dbtp.toFixed(2)+" dBTP");
   if(ticks(a.clipped_samples))audio.push(a.clipped_samples+" clipped samples");
 }
 const pacing=Object.keys(p).length||Object.keys(edit).length?{proposed:Array.isArray(v.proposed_edits)?v.proposed_edits.length:undefined,removed:Array.isArray(edit.removed)?edit.removed.length:undefined,seconds:ticks(edit.removed_duration_ticks)?edit.removed_duration_ticks/90000:undefined,unresolved:p.status==="REVIEW_UNRESOLVED_RETAIN_ORIGINAL",decisions:rows(p.decisions).slice(0,12).map(x=>(x.remove===true?"Suggested removal: ":"Retained: ")+string(x.reason))}:undefined;
 return {direction:renderDirectionEvidence(v),audio,audioAccepted:a.status==="VERIFIED_LIVE",pacing,configuration:[string(cfg.preset??cfg.profile),ticks(cfg.width)&&ticks(cfg.height)?cfg.width+" × "+cfg.height:"",finite(cfg.fps)?cfg.fps+" FPS":""].filter(Boolean),findings:rows(review.actionable).slice(0,30).map(x=>({title:string(x.category)||"Review finding",evidence:string(x.evidence),correction:string(x.correction)}))};
}
