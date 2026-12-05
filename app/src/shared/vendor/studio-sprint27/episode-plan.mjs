import {productionProfile} from './production-profile.mjs';
import {clockModel} from './timeline.mjs';
import {piecewiseClock} from './clock-evidence.mjs';
import {enhancementPolicy} from './enhancement-policy.mjs';
// Production episode planning primitives. No media fetching or model execution.
export const TICKS_PER_SECOND=90000;
const safe=(n,label)=>{if(!Number.isSafeInteger(n))throw Error('Invalid integer '+label);return n;};
function canonical(value){if(Array.isArray(value))return value.map(canonical);if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));return value;}
export async function digest(value){const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(canonical(value))));return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');}
export async function planEpisode(spec){
 if(!spec||!Array.isArray(spec.tracks)||!spec.tracks.length||spec.tracks.length>64)throw Error('Expected 1–64 track references');
 const durationTicks=safe(spec.duration_ticks,'duration');if(durationTicks<=0)throw Error('Positive duration required');
 const segmentTicks=safe(spec.segment_ticks??60*TICKS_PER_SECOND,'segment');const overlapTicks=safe(spec.overlap_ticks??2*TICKS_PER_SECOND,'overlap');if(segmentTicks<=0||overlapTicks<0||overlapTicks>=segmentTicks)throw Error('Invalid segment policy');
 const ids=new Set();const tracks=spec.tracks.map(t=>{if(!/^[a-zA-Z0-9_-]{1,64}$/.test(t.id)||ids.has(t.id)||!['audio','video'].includes(t.kind))throw Error('Invalid/duplicate track');ids.add(t.id);if(!['staging','outputs','studio'].includes(t.source?.binding)||typeof t.source?.key!=='string'||t.source.key.startsWith('/')||t.source.key.split('/').includes('..')||!t.source.revision)throw Error('Versioned R2 reference required');clockModel(t);if(t.clock_mode&&!['linear','piecewise'].includes(t.clock_mode))throw Error('UNSUPPORTED_CLOCK_MODE');if(t.clock_mode==='piecewise'){const c=piecewiseClock(t.clock_anchors);if(c.pieces.some(p=>p.source_start_ticks<0||p.numerator/p.denominator<.95||p.numerator/p.denominator>1.05))throw Error('CLOCK_RESOURCE_PROFILE');}return {...t,offset_ticks:safe(t.offset_ticks??0,'offset')};}).sort((a,b)=>a.id.localeCompare(b.id));
 const advanced=spec.advanced_video??{enabled:false};if(advanced.enabled&&(!advanced.benchmark_receipt||!advanced.cost_budget_usd||!advanced.profile))throw Error('Advanced video requires benchmark and cost profile');
 const plan={schema_version:1,timebase:{numerator:1,denominator:TICKS_PER_SECOND},duration_ticks:durationTicks,segment_ticks:segmentTicks,overlap_ticks:overlapTicks,segment_count:Math.ceil(durationTicks/segmentTicks),tracks,model_revisions:spec.model_revisions??{},advanced_video:advanced,assembly:{audio:'sample_exact_overlap_save',video:'source_pts_preserved',output:'resumable_r2_multipart'}};
 if(spec.production_admission_id){if(!/^[A-Za-z0-9_-]{1,80}$/.test(spec.production_admission_id))throw Error('PRODUCTION_ADMISSION_ID');plan.production_admission_id=spec.production_admission_id;}
 if(spec.production)plan.production=productionProfile(spec.production);
 if(spec.enhancements)plan.enhancements=enhancementPolicy(spec.enhancements);
 if(plan.production?.natural_hd&&plan.enhancements?.selected?.some(op=>['video-upscale','frame-interpolation','subject-segmentation'].includes(op)))throw Error('NATURAL_HD_ADVANCED_STAGE_CONFLICT');
 if(spec.editing){if(!['preserve','transcript'].includes(spec.editing.mode))throw Error('Invalid editing mode');plan.editing={mode:spec.editing.mode};}
 if(spec.analysis_only){if(spec.analysis_only!==true||tracks.some(t=>t.kind!=='audio')||spec.editing?.mode!=='preserve')throw Error('AUDIO_ANALYSIS_PROFILE');plan.analysis_only=true;if(spec.transcript_only===true)plan.transcript_only=true;}
 if(spec.original_media){plan.original_media=true;plan.render_profile=spec.render_profile||{width:320,height:240,fps:10,max_video_bitrate:700000,audio_sample_rate:48000};const r=plan.render_profile;if(!Number.isInteger(r.width)||r.width%2||r.width<64||r.width>(plan.production?1920:1280)||!Number.isInteger(r.height)||r.height%2||r.height<64||r.height>(plan.production?1080:720)||![4,8,10,15,20,24,25,30,48,50,60].includes(r.fps)||!Number.isInteger(r.max_video_bitrate)||r.max_video_bitrate<64000||r.max_video_bitrate>5000000)throw Error('Invalid bounded render resource profile');const frameTicks=90000/r.fps;if(plan.segment_ticks%frameTicks){plan.requested_segment_ticks=plan.segment_ticks;plan.segment_ticks=Math.ceil(plan.segment_ticks/frameTicks)*frameTicks;plan.segment_count=Math.ceil(durationTicks/plan.segment_ticks);}if(plan.production&&(plan.editing?.mode!=='preserve'||r.fps!==plan.production.fps))throw Error('Directed production currently requires preserve mode and matching source/output cadence');plan.auto_continue=spec.auto_continue!==false;plan.processing_budget=spec.processing_budget||{max_segment_executions:plan.segment_count};}
 return {...plan,plan_id:await digest(plan)};
}
export function segmentAt(plan,trackId,index){
 safe(index,'segment index');if(index<0||index>=plan.segment_count)throw Error('Segment out of range');const track=plan.tracks.find(t=>t.id===trackId);if(!track)throw Error('Unknown track');
 const start=index*plan.segment_ticks,end=Math.min(plan.duration_ticks,start+plan.segment_ticks);return {index,track_id:trackId,output_start_ticks:start,output_end_ticks:end,read_start_ticks:Math.max(0,start-plan.overlap_ticks-track.offset_ticks),read_end_ticks:Math.max(0,end+plan.overlap_ticks-track.offset_ticks),timeline_offset_ticks:track.offset_ticks,trim_before_ticks:index===0?0:plan.overlap_ticks,source:track.source};
}
export function sampleAt(ticks,sampleRate){safe(ticks,'ticks');safe(sampleRate,'sample rate');return Number(BigInt(ticks)*BigInt(sampleRate)/BigInt(TICKS_PER_SECOND));}
export class CheckpointStore {
 constructor(bucket,plan){this.bucket=bucket;this.plan=plan;}
 key(stage,track,index){if(!/^[a-z0-9_-]+$/.test(stage)||!this.plan.tracks.some(t=>t.id===track))throw Error('Invalid checkpoint scope');segmentAt(this.plan,track,index);return `episodes/${this.plan.plan_id}/checkpoints/${stage}/${track}/${index}.json`;}
 async read(stage,track,index){const object=await this.bucket.get(this.key(stage,track,index));if(!object)return null;const envelope=await object.json();if(envelope.record.plan_id!==this.plan.plan_id||await digest(envelope.record)!==envelope.sha256)throw Error('Corrupt/incompatible checkpoint');return envelope.record;}
 async commit(stage,track,index,output,continuity={}){
  if(typeof output.key!=='string'||!/^[a-f0-9]{64}$/.test(output.sha256)||!Number.isSafeInteger(output.bytes)||output.bytes<0)throw Error('Verified output receipt required');
  const record={plan_id:this.plan.plan_id,stage,track,index,output,continuity,span:segmentAt(this.plan,track,index)};const envelope={record,sha256:await digest(record)};
  const prior=await this.read(stage,track,index);if(prior){if(await digest(prior)!==envelope.sha256)throw Error('Checkpoint conflict');return prior;}
  const written=await this.bucket.put(this.key(stage,track,index),JSON.stringify(envelope),{onlyIf:{etagDoesNotMatch:'*'}});if(!written){const winner=await this.read(stage,track,index);if(!winner||await digest(winner)!==envelope.sha256)throw Error('Checkpoint conflict');return winner;}return record;
 }
 async nextMissing(stage,track,cursor=0,maxLookahead=16){for(let i=cursor;i<Math.min(this.plan.segment_count,cursor+maxLookahead);i++)if(!await this.read(stage,track,i))return {index:i,complete:false};const next=Math.min(this.plan.segment_count,cursor+maxLookahead);return {index:next,complete:next===this.plan.segment_count};}
}
