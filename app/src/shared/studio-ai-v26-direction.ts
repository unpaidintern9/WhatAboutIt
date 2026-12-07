/** Sprint 26 read-only diagnostics; policy descriptions do not certify media quality. */
import {record,rows,string,ticks} from "./studio-ai-production";
export const reviewedReactionRule = "Start on the speaker delivering the opening line and follow the confirmed microphone and camera pairs. Keep the speaker on screen unless a standout line or surprise draws a clear, visible response from the listener in synchronized footage. When both are verified, a brief cutaway of about half a second can show the expression before returning to the speaker. Otherwise hold the speaker.";
export type DirectionIntent={wide_preference?:"balanced"|"more"|"speaker-focus";switching?:"relaxed"|"natural"|"responsive";reactions?:"reviewed-only"|"off"};
export const directionOptions={wide_preference:["balanced","more","speaker-focus"],switching:["relaxed","natural","responsive"],reactions:["reviewed-only","off"]} as const;
export function directionSuffix(value:DirectionIntent){
 if(Object.keys(value).some(k=>!Object.hasOwn(directionOptions,k)))throw new Error("Unsupported camera preference.");
 for(const k of Object.keys(directionOptions) as (keyof DirectionIntent)[]){const v=value[k];if(v!==undefined&&!(directionOptions[k] as readonly string[]).includes(v))throw new Error("Unsupported camera preference.");}
 const parts:string[]=[];
 if(value.wide_preference)parts.push({balanced:"balance wide and speaker views",more:"show both speakers more often when the source supports it","speaker-focus":"favor the mapped active speaker"}[value.wide_preference]);
 if(value.switching)parts.push({relaxed:"make camera switching relaxed and less distracting",natural:"use natural camera switching",responsive:"use responsive source-supported switching"}[value.switching]);
 if(value.reactions)parts.push(value.reactions==="off"?"do not use reaction shots":reviewedReactionRule);
 return parts.length?" For this edit only, "+parts.join("; ")+". Preserve other settings and do not save a standing preference.":"";
}
export function cameraCapabilities(value:unknown){const v=record(value),d=record(v.camera_direction),r=record(v.representative_production);const supported=d.policy_revision==="conversation-v2"&&Array.isArray(d.wide_styles)&&directionOptions.wide_preference.every(x=>(d.wide_styles as unknown[]).includes(x));return {supported,maxSourceSeconds:supported&&ticks(r.normalized_finalization_max_source_seconds)&&r.normalized_finalization_max_source_seconds>0?Math.min(120,r.normalized_finalization_max_source_seconds):90};}
export function directionFacts(value:unknown){
 const d=record(record(value).direction),facts:string[]=[];
 if(["legacy-v1","conversation-v2"].includes(string(d.policy_revision)))facts.push("Policy: "+d.policy_revision);
 if((directionOptions.wide_preference as readonly string[]).includes(string(d.wide_preference)))facts.push("Composition: "+d.wide_preference);
 for(const [key,label,unit] of [["minimum_shot_seconds","Minimum shot","s"],["maximum_cuts_per_minute","Cut-rate limit","/min"],["overlap_sustain_seconds","Overlap sustain","s"],["maximum_wrong_speaker_hold_seconds","Wrong-speaker hold limit","s"],["reaction_max_seconds","Reaction limit","s"]]){const n=d[key];if(typeof n==="number"&&Number.isFinite(n)&&n>=0)facts.push(label+": "+n+" "+unit);}
 if(typeof d.semantic_context==="boolean")facts.push("Transcript context: "+(d.semantic_context?"enabled":"off"));
 if(typeof d.allow_reactions==="boolean")facts.push("Reactions: "+(d.allow_reactions?"reviewed cues required":"off"));
 return facts;
}
export type CaptionEditorialEvidence={status:"EDITORIAL_REVIEW_REQUIRED"|"NO_STRUCTURAL_CONCERNS_DETECTED";concerns:{kind:string;startTicks:number;endTicks:number}[];additionalConcerns:number};
export type RenderDirectionEvidence={captionEditorial?:CaptionEditorialEvidence;settings:string[];shots:{startTicks:number;endTicks:number;camera:string;reason:string;speaker:string;shotType:string}[];omittedShots:number;dialogue:{kind:string;startTicks:number;endTicks:number;quote:string;interpretation:string}[];captions?:{audits:number;accepted:number;excluded:number;valid:number;duplicateExact:number;invalid:number}};
const bounded=(x:unknown,max:number)=>typeof x==="string"&&x.length<=max?x:"";
export function parseCaptionEditorial(value:unknown):CaptionEditorialEvidence|undefined{
 const v=record(value);
 if(v.schema_version!==1||v.clock!=="output_ticks_90000"||v.listening_performed!==false||v.word_accuracy_verified!==false||v.source_quotations_modified!==false||v.automatic_word_removal!==false||(v.status!=="EDITORIAL_REVIEW_REQUIRED"&&v.status!=="NO_STRUCTURAL_CONCERNS_DETECTED")||!Array.isArray(v.concerns)||v.concerns.length>100||!ticks(v.additional_concerns))return undefined;
 const allowed=["source_word_ownership_review","repeated_word_requires_source_listening","possible_mixed_dialogue_fragment","caption_readability_review"];
 const concerns=rows(v.concerns).flatMap(c=>allowed.includes(string(c.kind))&&ticks(c.start_ticks)&&ticks(c.end_ticks)&&c.end_ticks>c.start_ticks&&c.automatic_correction===false?[{kind:string(c.kind),startTicks:c.start_ticks,endTicks:c.end_ticks}]:[]);
 if(concerns.length!==v.concerns.length||(v.status==="NO_STRUCTURAL_CONCERNS_DETECTED"&&(concerns.length||v.additional_concerns)))return undefined;
 return {status:v.status,concerns,additionalConcerns:v.additional_concerns};
}
export function renderDirectionEvidence(value:unknown):RenderDirectionEvidence{
 const v=record(value),configuration=record(record(v.effective_configuration).production??v.production),rawShots=rows(v.edited_camera_timeline);
 const shots=rawShots.slice(0,128).flatMap(s=>ticks(s.start_ticks)&&ticks(s.end_ticks)&&s.end_ticks>s.start_ticks&&bounded(s.camera_id,180)&&bounded(s.reason,500)?[{startTicks:s.start_ticks,endTicks:s.end_ticks,camera:string(s.camera_id),reason:string(s.reason),speaker:bounded(s.target_speaker,180),shotType:bounded(s.shot_type,80)}]:[]);
 const ctx=record(v.conversation_direction_context),dialogue=ctx.owner_approved===false?rows(ctx.cues).slice(0,8).flatMap(c=>["story","substantive-question","acknowledgment","payoff","possible-shared-reaction"].includes(string(c.kind))&&ticks(c.start_ticks)&&ticks(c.end_ticks)&&c.end_ticks>c.start_ticks&&bounded(c.exact_quote,12000)&&bounded(c.interpretation,2000)&&c.reaction_authorized===false?[{kind:string(c.kind),startTicks:c.start_ticks,endTicks:c.end_ticks,quote:string(c.exact_quote),interpretation:string(c.interpretation)}]:[]):[];
 const audits=rows(v.caption_quality),cues=rows(v.captions),valid=cues.filter(c=>ticks(c.start_ticks)&&ticks(c.end_ticks)&&c.end_ticks>c.start_ticks&&bounded(c.text,10000).trim()),keys=new Set<string>();
 let duplicateExact=0;for(const c of valid){const key=JSON.stringify([c.start_ticks,c.end_ticks,c.text]);if(keys.has(key))duplicateExact++;keys.add(key);}
 return {captionEditorial:parseCaptionEditorial(v.caption_editorial_review),settings:directionFacts(configuration),shots,omittedShots:rawShots.length-shots.length,dialogue,captions:audits.length||cues.length?{audits:audits.length,accepted:audits.reduce((n,x)=>n+rows(x.accepted_intervals).length,0),excluded:audits.reduce((n,x)=>n+rows(x.rejected_intervals).length,0),valid:valid.length,duplicateExact,invalid:cues.length-valid.length}:undefined};
}
