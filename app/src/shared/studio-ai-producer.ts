/** Sprint 24 additive response contract. Source: cumulative package 5a1d9349. */
import { record, rows, string, ticks, digest, jobId, studioId, hexId, money } from "./studio-ai-production";
const intents=["conversation","brainstorm","planning-advice","production-advice","episode-question","editorial-advice","artifact-retrieval","editorial-search","revision","production","preference","clarification"] as const;
export type ProducerIntent=typeof intents[number];
export type GroundedSpan={startId:string;endId:string;startTicks:number;endTicks:number;quote:string};
export type ProducerFinding=GroundedSpan&{kind:string;title:string;reasoning:string;uncertainty:string;setup?:GroundedSpan;payoff?:GroundedSpan;componentErrors:number};
export type ResolvedArtifact={jobId:string;path:string;sha256:string;bytes:number;duration?:number;contentType:string};
export type EpisodeRelationship={kind:string;a:GroundedSpan;b:GroundedSpan;reasoning:string;uncertainty:string;note:string;dependency?:{reference:string;context:string}};
export type ProducerExtras={relationships?:EpisodeRelationship[];excludedRelationships?:number;discussion?:{turnId:string;ordinal:number;text:string};preferenceOutcome?:string;intent?:ProducerIntent;findings:ProducerFinding[];rejected:{title:string;reason:string}[];sourceRevision?:string;sourceSha256?:string;semanticQuality?:string;reusedTranscript:boolean;artifacts:ResolvedArtifact[];invalidArtifacts:number;modelUsage:{label:string;count:number}[];source?:{episodeId:string;studioEpisodeId?:string;duration?:number;directExport:boolean}};
const bounded=(x:unknown,max:number)=>typeof x==="string"&&x.length<=max?x:"";
export function groundedSpan(value:unknown):GroundedSpan|undefined {
 const s=record(value),startId=bounded(s.start_id,256),endId=bounded(s.end_id,256),quote=bounded(s.exact_quote,20000);
 if(!startId||!endId||!quote.trim()||!ticks(s.start_ticks)||!ticks(s.end_ticks)||s.end_ticks<=s.start_ticks||s.end_ticks-s.start_ticks>180*90000)return;
 return {startId,endId,startTicks:s.start_ticks,endTicks:s.end_ticks,quote};
}
export function resolvedArtifacts(value:unknown):ResolvedArtifact[] {
 const out:ResolvedArtifact[]=[],seen=new Set<string>();
 for(const r of rows(value).slice(0,12)){
  const a=record(r.artifact),id=r.job_id;
  if(!jobId(id)||seen.has(id)||a.url!=="/v1/jobs/"+id+"/artifacts/media"||a.key!=="jobs/"+id+"/media"||!ticks(a.bytes)||a.bytes<=0||!digest(a.sha256)||!/^video\/(mp4|webm|quicktime|x-matroska)$/.test(string(a.content_type))||r.owner_approved!==false||r.quality_status!=="EDITORIAL_REVIEW_REQUIRED")continue;
  seen.add(id);out.push({jobId:id,path:a.url,sha256:a.sha256,bytes:a.bytes,duration:money(r.duration_seconds)&&r.duration_seconds>0?r.duration_seconds:undefined,contentType:string(a.content_type)});
 }
 return out;
}
export function parseRelationships(value:unknown):EpisodeRelationship[]{
 const e=record(value);
 if(!bounded(e.source_revision,256)||!digest(e.source_artifact_sha256))return [];
 const norm=(s:string)=>s.toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
 return rows(e.relationships).slice(0,2).flatMap(x=>{
  const a=groundedSpan(x.a),b=groundedSpan(x.b);
  if(!a||!b||a.startTicks<b.endTicks&&b.startTicks<a.endTicks||!["thematic-link","context-dependency","contrast","possible-callback","story-continuation","supporting-evidence"].includes(string(x.kind))||x.owner_approved!==false||x.reaction_cue_authorized!==false||x.status!=="EDITORIAL_REVIEW_REQUIRED"||!bounded(x.reasoning,1600)||typeof x.uncertainty!=="string"||x.uncertainty.length>1000)return [];
  const dep=record(x.dependency_evidence),reference=bounded(dep.dependent_reference,1000),context=bounded(dep.required_context,1000),ref=norm(reference),ctx=norm(context),anchored=ref.length>=4&&ctx.length>=4&&(norm(a.quote).includes(ref)&&norm(b.quote).includes(ctx)||norm(b.quote).includes(ref)&&norm(a.quote).includes(ctx));
  const downgraded=x.kind==="context-dependency"&&!anchored;
  return [{kind:downgraded?"thematic-link":string(x.kind),a,b,reasoning:string(x.reasoning),uncertainty:x.uncertainty,note:downgraded?"Exact dependency anchors could not be validated; shared theme only.":bounded(x.classification_notes,1000),dependency:anchored?{reference,context}:undefined}];
 });
}
export function parseProducerExtras(value:unknown):ProducerExtras|undefined{
 const v=record(value),p=record(v.producer_intent),e=record(v.episode_evidence),u=record(v.answer_model_usage),source=record(v.selected_source);
 const intent=intents.find(i=>i===p.intent),rev=bounded(e.source_revision,256),sha=digest(e.source_artifact_sha256)?e.source_artifact_sha256:undefined;
 const findings:ProducerFinding[]=rev&&sha?rows(e.findings).slice(0,3).flatMap(f=>{
  const span=groundedSpan(f),kind=string(f.kind),title=bounded(f.title,180),reasoning=bounded(f.reasoning,2000);
  return span&&["story","fact","interpretation","editorial-recommendation"].includes(kind)&&title&&reasoning&&f.owner_approved===false&&f.quality_status==="EDITORIAL_REVIEW_REQUIRED"?[{...span,kind,title,reasoning,uncertainty:bounded(f.uncertainty,2000),setup:groundedSpan(f.setup),payoff:groundedSpan(f.payoff),componentErrors:rows(f.component_validation_errors).length}]:[];
 }):[];
 const relationships=parseRelationships(e),selection=record(v.discussion_selection),memory=record(v.memory_update);
 const discussion=hexId(selection.source_turn_id)&&ticks(selection.ordinal)&&selection.ordinal>=1&&selection.ordinal<=100&&bounded(selection.text,4000).trim()?{turnId:selection.source_turn_id,ordinal:selection.ordinal,text:string(selection.text)}:undefined;
 const preferenceOutcome=memory.kind==="preference_not_saved"&&memory.approved===false?bounded(memory.message,2000)||"Saved preferences were not changed.":undefined;
 const artifacts=resolvedArtifacts(v.resolved_artifacts);
 const invalidArtifacts=Array.isArray(v.resolved_artifacts)?Math.max(0,v.resolved_artifacts.length-artifacts.length):0;
 const modelUsage=[["prompt_tokens","Input tokens"],["completion_tokens","Output tokens"],["total_tokens","Total tokens"]].flatMap(([key,label])=>ticks(u[key])?[{label,count:u[key]}]:[]);
 if(!intent&&!Object.keys(e).length&&!artifacts.length&&!invalidArtifacts&&!modelUsage.length&&!hexId(source.episode_id)&&!discussion&&!preferenceOutcome)return;
 return {intent,findings,relationships,excludedRelationships:Math.max(0,rows(e.relationships).length-relationships.length)+rows(e.rejected_relationships).length,discussion,preferenceOutcome,rejected:rows(e.rejected_findings).slice(0,12).map(r=>({title:bounded(r.title,180)||"Excluded finding",reason:bounded(r.reason,500)||"Source validation did not pass."})),sourceRevision:rev||undefined,sourceSha256:sha,semanticQuality:bounded(e.semantic_quality,100)||undefined,reusedTranscript:e.original_transcript_reused===true&&e.new_whisper_calls===0&&e.media_jobs_executed===0,artifacts,invalidArtifacts,modelUsage,source:hexId(source.episode_id)?{episodeId:source.episode_id,studioEpisodeId:studioId(source.studio_episode_id)?source.studio_episode_id:undefined,duration:money(source.duration_seconds)?source.duration_seconds:undefined,directExport:source.direct_export===true}:undefined};
}
export type PlaybackGrant={jobId:string;url:string;expiresAt:number;kind:"audio"|"video"};
export function safePlaybackGrant(jobIdValue:string,value:unknown,origin:string,kind:"audio"|"video",now=Date.now()):PlaybackGrant{
 const v=record(value);let u:URL;try{u=new URL(string(v.url));}catch{throw new Error("Invalid playback ticket.");}
 const expires=typeof v.expires_at==="number"?v.expires_at*1000:0;
 if(!jobId(jobIdValue)||u.origin!==origin||u.pathname!=="/gateway/playback"||!u.searchParams.get("ticket")||u.username||u.password||u.hash||v.range_supported!==true||expires<=now||expires>now+125000)throw new Error("Invalid or expired playback ticket.");
 return {jobId:jobIdValue,url:u.href,expiresAt:expires,kind};
}
export type KnowledgeSource={id:string;title:string;collection:string;revision:number;project?:string};
export function knowledgeList(value:unknown):KnowledgeSource[]{
 const v=record(value);if(!Array.isArray(v.sources))throw new Error("Knowledge list unavailable.");
 return rows(v.sources).flatMap(x=>hexId(x.id)&&ticks(x.revision)&&x.revision>=1?[{id:x.id,title:bounded(x.title,160)||"Untitled",collection:string(x.collection),revision:x.revision,project:hexId(x.project)?x.project:undefined}]:[]).slice(0,100);
}
export type KnowledgeMatch={id:string;title:string;content:string;revision:number;citation:string};
export function knowledgeMatches(value:unknown):KnowledgeMatch[]{
 return rows(record(value).evidence).flatMap(x=>hexId(x.source_id)&&ticks(x.revision)&&typeof x.content==="string"?[{id:x.source_id,title:bounded(x.title,160)||"Source",content:x.content.slice(0,4000),revision:x.revision,citation:bounded(x.citation,500)}]:[]).slice(0,4);
}
