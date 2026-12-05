/** Canonical local registration/conversation transport. Incumbent native editor remains sole executor. */
import {createHash,randomUUID} from 'node:crypto';
import type {LocalContextOptions,LocalEpisodeAck,LocalRegistration} from '../shared/studio-ai-local-context';
import {stableJson} from '../shared/studio-ai-v26';
import {record,hexId,rows} from '../shared/studio-ai-production';
import type {LocalStudio26Session} from './studio-ai-local-v26';
type Json=Record<string,unknown>;
type Call=(path:string,body?:Json)=>Promise<Json>;
type Registration={ack:LocalEpisodeAck;body:LocalRegistration;expected:string;owner:string;conversation?:string;previous?:string};
export class StudioGatewayError extends Error{constructor(readonly status:number){super('AI gateway returned HTTP '+status+'. Refresh status before retrying.');}}
const sha=(v:unknown)=>createHash('sha256').update(stableJson(v)).digest('hex');
export function localContextId(owner:string,project:string,episode:string){return sha({owner,project,episode}).slice(0,32);}
export function verifyRegistrationAck(raw:unknown,body:LocalRegistration,id:string):LocalEpisodeAck{
 const r=record(raw),coverage=record(r.coverage);
 if(r.local_episode_id!==id||r.project_id!==body.project_id||r.source_revision!==body.draft.source_revision||r.draft_revision!==body.draft.draft_revision||!Number.isSafeInteger(r.context_revision)||Number(r.context_revision)<1||r.media_access!==false||r.execution_authorized!==false||coverage.duration_ticks!==body.draft.duration_ticks||!Number.isSafeInteger(coverage.covered_ticks)||Number(coverage.covered_ticks)<0||Number(coverage.covered_ticks)>body.draft.duration_ticks||typeof coverage.complete!=='boolean')throw Error('Local registration acknowledgement differs from the consented source.');
 return structuredClone(raw) as LocalEpisodeAck;
}
export class StudioLocalBridge{
 private registered?:Registration;
 private pending?:{registration:Registration;question:string;key:string;turn?:string;conversation?:string;expires:number};
 private answer?:string;
 private delivery?:{question:string;message:string;turn:string;conversation:string};
 constructor(private readonly call:Call,private readonly native:Pick<LocalStudio26Session,'registrationContext'|'assertRegistered'|'prepareCanonical'|'clear'>,private readonly owner:()=>Promise<string>,private readonly idle:()=>void){}
 snapshot(){return {localEpisode:this.registered?.ack,localAnswer:this.answer,localCanonicalPending:!!this.pending};}
 takeDelivery(){const d=this.delivery;this.delivery=undefined;return d;}
 resetDiscussion(){if(this.registered){this.registered.conversation=undefined;this.registered.previous=undefined;}this.delivery=undefined;}
 async startCurrent(question:string){const r=this.registered;if(!r)throw Error("No registered Review source.");return this.start(r.body.client_episode_id,r.expected,question);}
 clear(){this.delivery=undefined;this.registered=undefined;this.pending=undefined;this.answer=undefined;this.native.clear();}
 async register(episodeId:string,expected:string,project:string,options:LocalContextOptions){
  this.idle();if(this.pending)throw Error('Finish or discard the pending local conversation first.');
  const owner=await this.owner(),id=localContextId(owner,project,episodeId);
  let revision=0;
  try{const prior=await this.call('/v1/studio/local-episodes/'+id),ctx=record(prior.context);if(prior.project_id!==project||ctx.client_episode_id!==episodeId||!Number.isSafeInteger(prior.context_revision))throw Error('Existing registration belongs to another source.');revision=Number(prior.context_revision);}catch(e){if(!(e instanceof StudioGatewayError&&e.status===404))throw e;}
  const body=await this.native.registrationContext(episodeId,expected,project,options);body.expected_revision=revision;body.idempotency_key='studio-'+sha({...body,expected_revision:0,idempotency_key:undefined});
  this.idle();if(await this.owner()!==owner)throw Error('Owner changed before registration.');
  const response=await this.call('/v1/studio/local-episodes',body as unknown as Json),ack=verifyRegistrationAck(response,body,id);
  const old=this.registered;this.registered={ack,body,expected,owner,...(old?.owner===owner&&old.expected===expected&&old.ack.context_revision===ack.context_revision?{conversation:old.conversation,previous:old.previous}:{})};this.answer='Episode evidence registered. '+(ack.coverage.complete?'Supplied transcript covers the declared episode.':'Transcript coverage is partial; missing audio and visual evidence remain unknown.');return ack;
 }
 async validateCurrent(){this.idle();const r=this.registered;if(!r)return;if(await this.owner()!==r.owner)throw Error("Current owner changed.");const raw=await this.call('/v1/studio/local-episodes/'+r.ack.local_episode_id),ack=verifyRegistrationAck(raw,r.body,r.ack.local_episode_id);if(ack.context_revision!==r.ack.context_revision)throw Error("Shared context revision changed; review a fresh snapshot.");await this.native.assertRegistered(r.body.client_episode_id,r.expected,r.ack.source_revision);}
 async start(episodeId:string,expected:string,question:string){
  this.idle();if(this.pending)throw Error('Check the existing local request; a duplicate has not been sent.');
  const r=this.registered;if(!r||r.body.client_episode_id!==episodeId||r.expected!==expected)throw Error('Share a current snapshot of this saved Review episode first.');
  if(typeof question!=='string'||!question.trim()||question.length>4000)throw Error('Enter a bounded local episode question.');
  if(await this.owner()!==r.owner)throw Error('Current owner changed.');
  await this.native.assertRegistered(episodeId,expected,r.ack.source_revision);this.native.clear();this.answer=undefined;
  this.pending={registration:r,question:question.trim(),key:'studio-'+randomUUID(),expires:Date.now()+15*60*1000};await this.poll();
 }
 async poll(){
  this.idle();const p=this.pending;if(!p)throw Error('No pending registered-episode request.');if(p.expires<Date.now()){this.pending=undefined;throw Error('Local proposal expired; prepare a fresh request.');}
  const r=p.registration;if(await this.owner()!==r.owner)throw Error('Current owner changed.');
  if(!p.turn){const response=await this.call(r.conversation?'/v1/conversations/'+r.conversation+'/turns':'/v1/conversations',{message:p.question,idempotency_key:p.key,...(r.previous?{previous_turn_id:r.previous}:{}),context:{memory:{indexable:false},project:{local_episode_id:r.ack.local_episode_id,local_project_id:r.ack.project_id,local_context_revision:r.ack.context_revision}}});if(!hexId(response.id)||!hexId(response.conversation_id))throw Error('Local conversation identity unavailable. Retry status with the same request.');p.turn=response.id;p.conversation=response.conversation_id;}
  const turn=await this.call('/v1/conversations/'+p.conversation+'/turns/'+p.turn);this.idle();
  if(turn.status==='queued'||turn.status==='running')return;await this.validateCurrent();
  this.pending=undefined;if(turn.status!=='succeeded')throw Error('The local assistant request failed; nothing was applied.');
  if(rows(record(turn.plan).actions).length||rows(turn.artifacts).length||turn.execution_id||turn.execution_status==='awaiting_approval')throw Error('Unrelated cloud execution or result was rejected.');
  const source=record(turn.local_episode);if(source.local_episode_id!==r.ack.local_episode_id||source.context_revision!==r.ack.context_revision||source.source_revision!==r.ack.source_revision||source.draft_revision!==r.ack.draft_revision)throw Error('The response refers to stale or unrelated local evidence.');
  if(turn.local_editing_proposal)await this.native.prepareCanonical(r.body.client_episode_id,r.expected,turn.local_editing_proposal,{owner:r.owner,project_id:r.ack.project_id,local_episode_id:r.ack.local_episode_id,context_revision:r.ack.context_revision,source_revision:r.ack.source_revision});
  if(typeof turn.message!=='string'||!turn.message.trim()||turn.message.length>6000)throw Error('Local response unavailable.');
  this.answer=turn.message;r.conversation=p.conversation;r.previous=p.turn;this.delivery={question:p.question,message:turn.message,turn:p.turn!,conversation:p.conversation!};
 }
 discard(){this.pending=undefined;this.native.clear();}
 async remove(action:'delete'|'revoke'){
  this.idle();const r=this.registered;if(!r||await this.owner()!==r.owner)throw Error('No current owned registration.');
  const result=await this.call('/v1/studio/local-episodes/'+r.ack.local_episode_id+'/'+action,{});
  if(result.local_episode_id!==r.ack.local_episode_id||result.derived_context_invalidated!==true||result.originals_modified!==false)throw Error('Deletion acknowledgement unavailable; refresh before retrying.');
  this.clear();this.answer=action==='delete'?'Shared episode evidence and derived context deleted. Original local recordings are unchanged.':'Shared evidence revoked. Original local recordings are unchanged.';
 }
}
