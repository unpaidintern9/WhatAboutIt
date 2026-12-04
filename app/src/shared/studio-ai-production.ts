/** Source-inspected adapters for the existing AI gateway. No recording or storage changes. */
export type Json = Record<string, unknown>;
export const record = (v: unknown): Json => v && typeof v === "object" && !Array.isArray(v) ? v as Json : {};
export const rows = (v: unknown): Json[] => Array.isArray(v) ? v.map(record) : [];
export const string = (v: unknown): string => typeof v === "string" ? v : "";
export const hexId = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{32}$/.test(v);
export const digest = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
export const jobId = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
export const ticks = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
export const money = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
export const studioId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,180}$/.test(v);
export type AiEpisode = { id: string; title: string };
export type AiHighlight = { title: string; excerpt: string; startTicks: number; endTicks: number; reason: string; concerns: string[] };
import {transcriptParents,type CloudTranscriptParent} from "./studio-ai-transcript";
export type AiEpisodeAnalysis = {
  id: string; title: string; revision: string; durationTicks: number;
  transcriptTicks: number; editorialTicks: number; verifiedOriginals: number;
  tracks: { id: string; label: string; kind: string; present: boolean; revision: string; sha256: string; bytes: number }[];
  highlights: AiHighlight[]; previousJobs: string[];
  chapters: {startTicks:number;title:string}[];
  topics: {startTicks:number;title:string;summary:string}[];
  cameraEvidence: boolean;
  transcriptParents:CloudTranscriptParent[];
  completeTranscript: boolean;
  globalAnalysis: boolean;
  shortfallReason?: string;
};
import {directionFacts} from "./studio-ai-v26-direction";
export type AiPlan = { direction?:string[];hash: string; steps: string[]; estimatedUsd?: number; missing: string[]; canApprove: boolean; summary:string; limitations:string[] };
export type AiExecution = { id: string; status: string; completed: number; total: number; clips: { id: string; status: string }[]; jobs: string[]; message: string };
export type AiJob = { id: string; operation: string; status: string; text: string; intervals: { startTicks: number; endTicks: number; text: string; speaker: string }[]; mediaVerified: boolean; mediaKind?: "audio" | "video" };
export type AiPreference = { category: string; summary: string };
export function approvalLimit(_account: unknown, policy: unknown, now = Date.now()) {
  const g=record(record(policy).owner_trial), limits=record(g.limits);
  if ((g.budget_relationship!==undefined&&g.budget_relationship!=="own_grant")||g.assistant_execution_available===false||g.state!=="approved" || !(Date.parse(string(g.expires_at))>now) || !money(limits.aggregate_usd) || !money(limits.per_job_usd) || !money(g.spent_estimate_usd) || !money(g.reserved_estimate_usd)) return 0;
  return Math.max(0,Math.min(limits.per_job_usd,limits.aggregate_usd-g.spent_estimate_usd-g.reserved_estimate_usd));
}
export function parsePlan(turn: unknown, available: boolean, limit: number): AiPlan | undefined {
  const t = record(turn), p = record(t.plan), actions = rows(p.actions);
  if (!actions.length) return undefined;
  const intent=record(t.producer_intent).intent;
  if((t.producer_intent!=null&&intent!=="production"&&intent!=="revision")||(t.execution_status!==undefined&&t.execution_status!=="awaiting_approval")||["discussion_only_never_execution","no_processing_proposed","read_only_studio_discovery"].includes(string(p.authorization))||actions.some(a=>typeof a.tool_id!=="string"||!a.tool_id))return undefined;
  const hash = digest(t.plan_hash) ? t.plan_hash : "";
  const estimatedUsd = money(p.estimated_usd) ? p.estimated_usd : undefined;
  const missing = Array.isArray(p.missing_inputs) ? p.missing_inputs.map(x => typeof x === "string" ? x : "Required input") : [];
  const limitations=Array.isArray(p.limitations)?p.limitations.filter((v):v is string=>typeof v==="string").slice(0,30):[];
  return { direction:directionFacts(record(p.effective_configuration).production??p.effective_production??p.production??record(t.effective_configuration).production),hash, summary:string(p.summary),limitations,steps: actions.slice(0,100).map(a=>string(a.purpose)||string(a.tool_id)||"Proposed action"), estimatedUsd, missing, canApprove: available && limit > 0 && !!hash && estimatedUsd !== undefined && estimatedUsd <= limit && missing.length === 0 && actions.length <= 100 };
}
export function coveredTicks(value: unknown, total: number) {
  const intervals = rows(value).flatMap(x=>ticks(x.start_ticks)&&ticks(x.end_ticks)&&x.end_ticks>x.start_ticks ? [[Math.min(total,x.start_ticks),Math.min(total,x.end_ticks)]] : []).sort((a,b)=>a[0]-b[0]);
  let end=0, covered=0;
  for(const [a,b] of intervals){ if(b>end){ covered+=Math.max(0,b-Math.max(end,a));end=b; } }
  return covered;
}
export function parseEpisodeList(value: unknown): AiEpisode[] {
  return rows(record(value).episodes).flatMap(x=>studioId(x.studio_episode_id)?[{id:x.studio_episode_id,title:string(x.title)||"Untitled episode"}]:[]).slice(0,50);
}
export function parseEpisodeAnalysis(id: string, manifest: unknown, analysis: unknown, highlights: unknown): AiEpisodeAnalysis {
  const m=record(manifest), a=record(analysis), h=record(highlights);
  const revision=string(m.published_revision);
  if(!studioId(id)||m.studio_episode_id!==id||!revision||a.studio_episode_id!==id||a.published_revision!==revision||!ticks(a.duration_ticks)||a.duration_ticks<=0)throw new Error("Episode analysis does not match the current published recording revision.");
  const duration=a.duration_ticks;
  const tracks=rows(m.tracks).flatMap(t=>typeof t.asset_id==="string"&&t.asset_id.length<=300&&["audio","video","program","review"].includes(string(t.kind))?[{id:t.asset_id,label:string(t.relative_path).split("/").pop()||"Recording",kind:string(t.kind),present:t.present===true,revision:string(t.revision),sha256:digest(t.sha256)?t.sha256:"",bytes:ticks(t.bytes)?t.bytes:0}]:[]);
  const originals=rows(a.originals).filter(x=>x.integrity==="sha256_readback_verified"&&hexId(x.id)&&typeof x.revision==="string");
  const candidates=rows(h.published_revision===revision&&h.studio_episode_id===id?h.candidates:a.highlight_candidates);
  const picks=candidates.flatMap(x=>x.quality_status!=="QUALITY_REJECTED"&&ticks(x.source_start_ticks)&&ticks(x.source_end_ticks)&&x.source_end_ticks>x.source_start_ticks&&x.source_end_ticks<=duration&&typeof x.exact_excerpt==="string"&&x.exact_excerpt.trim()?[{title:string(x.title)||"Highlight",excerpt:x.exact_excerpt.slice(0,4000),startTicks:x.source_start_ticks,endTicks:x.source_end_ticks,reason:string(x.editorial_rationale),concerns:Array.isArray(x.quality_concerns)?x.quality_concerns.filter((v):v is string=>typeof v==="string"):[]}]:[]).slice(0,32);
  const global=record(a.global_analysis??(h.published_revision===revision&&h.studio_episode_id===id?h.global_analysis:undefined));
  const chapters=rows(global.chapters).flatMap(x=>ticks(x.start_ticks)&&x.start_ticks<duration&&typeof x.title==="string"?[{startTicks:x.start_ticks,title:x.title}]:[]).slice(0,64);
  const topics=rows(global.topics).flatMap(x=>ticks(x.start_ticks)&&x.start_ticks<duration&&typeof x.label==="string"?[{startTicks:x.start_ticks,title:x.label,summary:string(x.summary)}]:[]).slice(0,64);
  return {id,chapters,topics,transcriptParents:transcriptParents(a),title:string(m.title)||"Studio episode",revision,durationTicks:duration,transcriptTicks:coveredTicks(a.transcript_coverage,duration),editorialTicks:coveredTicks(a.editorial_coverage,duration),verifiedOriginals:originals.length,tracks:tracks.slice(0,100),highlights:picks,previousJobs:rows(a.generated_clips).map(x=>x.job_id).filter(jobId).slice(0,50),cameraEvidence:!!a.camera_microphone_mapping,completeTranscript:a.complete_transcript===true&&coveredTicks(a.transcript_coverage,duration)===duration,globalAnalysis:record(a.global_analysis??(h.published_revision===revision&&h.studio_episode_id===id?h.global_analysis:undefined)).complete===true,shortfallReason:string(a.shortfall_reason)||undefined};
}
export function parseExecution(id:string,value:unknown):AiExecution {
  const v=record(value), p=record(v.progress);
  if(!hexId(id)||v.id!==id||!string(v.status))throw new Error("Execution receipt did not match the requested run.");
  return {id,status:string(v.status),completed:ticks(p.completed_actions)?p.completed_actions:0,total:ticks(p.total_actions)?p.total_actions:0,clips:rows(v.clips).flatMap(c=>/^[1-5]$/.test(String(c.clip_id))?[{id:String(c.clip_id),status:string(c.status)||"unknown"}]:[]),jobs:[...new Set(rows(v.actions).filter(a=>a.status==="succeeded"&&a.child_kind==="job").map(a=>a.child_id).filter(jobId))],message:string(v.message)};
}
export function parseJob(id:string,job:unknown,result:unknown):AiJob {
  const j=record(job), r=record(result), v=record(r.result??r), m=record(r.media??v.media);
  if(!jobId(id)||j.id!==id)throw new Error("Job receipt did not match the requested job.");
  const operation=string(j.operation), status=string(j.status);
  const mediaKind=operation==="audio-enhancement"?"audio": ["reel-render","production-export","cold-open","video-enhancement"].includes(operation)?"video":undefined;
  const intervals=rows(v.intervals).flatMap(x=>x.id!=="utterance"&&ticks(x.start_ticks)&&ticks(x.end_ticks)&&x.end_ticks>x.start_ticks&&typeof x.text==="string"&&x.text.trim()?[{startTicks:x.start_ticks,endTicks:x.end_ticks,text:x.text,speaker:string(x.speaker)}]:[]).slice(0,500);
  return {id,operation,status,text:string(v.text)||string(v.transcript)||string(v.summary),intervals,mediaVerified:status==="succeeded"&&m.readback_verified===true&&!!mediaKind,mediaKind};
}
export function parsePreferences(value:unknown):AiPreference[] {
  const v=record(value), active=new Set(rows(v.active).map(x=>x.id));
  return rows(v.memories).filter(x=>active.has(x.id)&&x.approved===true).slice(0,30).map(x=>({category:string(x.category),summary:Object.entries(record(x.value)).map(([k,v])=>{if(k==="direction"){const d=record(v);const fields=[["wide_preference",["balanced","more","speaker-focus"]],["switching",["relaxed","natural","responsive"]],["reactions",["reviewed-only","off"]]] as const;return "direction: "+fields.flatMap(([key,allowed])=>(allowed as readonly string[]).includes(string(d[key]))?[key+"="+d[key]]:[]).join(", ");}return k+": "+(typeof v==="string"||typeof v==="number"||typeof v==="boolean"?String(v):"structured preference");}).join(" · ").slice(0,500)}));
}
export const terminalExecution=(status:string)=>["succeeded","partial","failed","cancelled","paused"].includes(status);
export function validPlaybackTicket(value:unknown,origin:string) {
  const v=record(value); let url:URL;
  try{url=new URL(string(v.url));}catch{return undefined;}
  return url.origin===origin&&url.pathname==="/gateway/playback"&&!!url.searchParams.get("ticket")&&!url.username&&!url.password&&!url.hash&&v.range_supported===true?url.href:undefined;
}
