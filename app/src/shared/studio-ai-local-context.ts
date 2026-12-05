/** Current local-only evidence. No media upload or execution authority. */
import type {StudioDraft,StudioEditingPlan} from './studio-ai-v26-types';
export type LocalContextOptions={shareTranscript:boolean;reviewSelectionAsCut:boolean;mappings:StudioDraft['mappings']};
export type LocalRegistration={schema_version:'whataboutit.local-episode.v1';idempotency_key:string;project_id:string;client_episode_id:string;title:string;recorded_at:string;expected_revision:number;consent:{metadata:true;transcript:boolean};clock_id:'source-master';draft:StudioDraft;sections:{id:string;start_ticks:number;end_ticks:number;text:string}[];reviewed_cut_ranges:{id:string;start_ticks:number;end_ticks:number}[];timeline_state:{microphone_gains:Record<string,number>;camera_brightness:Record<string,number>}};
export type LocalEpisodeAck={local_episode_id:string;project_id:string;context_revision:number;source_revision:string;draft_revision:string;title?:string;media_access:false;execution_authorized:false;coverage:{covered_ticks:number;duration_ticks:number;complete:boolean}};
export type LocalProposal={schema_version:'whataboutit.local-proposal.v1';owner:string;project_id:string;local_episode_id:string;context_revision:number;source_revision:string;expected_draft_revision:string;asset_identities:{asset_id:string;sha256:string;source_revision:string}[];plan_hash:string;proposal_hash:string;plan:StudioEditingPlan;execution_authorized:false;native_approval_required:true;cloud_media_access:false};
export type SharedCapability={id:string;label:string;available:boolean;enabled:boolean;status:string;execution:'cloud';limitation:string};
export function parseSharedCapabilities(input:unknown):SharedCapability[]{
 const object=(x:unknown):Record<string,unknown>=>x&&typeof x==='object'&&!Array.isArray(x)?x as Record<string,unknown>:{};
 const caps=object(input),registry=object(caps.tool_contract);if(!Array.isArray(registry.tools))return [];
 return registry.tools.slice(0,80).flatMap(x=>{const v=object(x);if(typeof v.tool_id!=='string'||typeof v.status!=='string')return [];return [{id:v.tool_id,label:typeof v.description==='string'?v.description.slice(0,180):v.tool_id,available:v.available===true,enabled:v.enabled===true,status:v.status,execution:'cloud' as const,limitation:'Cloud availability does not establish a native adapter or professional media acceptance.'}];});
}
