import type {StudioDraft,StudioEditingPlan} from '../../studio-ai-v26-types';
export declare function validateLocalProposal(proposal:unknown,binding:{owner:string;project_id:string;local_episode_id:string;context_revision:number;draft:StudioDraft}):Promise<{plan:StudioEditingPlan;timing:{source_ticks:number;milliseconds:number;rounding_error_ticks:number}[];execution_authorized:false}>;
