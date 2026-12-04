import type {StudioDraft,StudioEditingPlan,TimingReceipt} from "../../studio-ai-v26-types";
export declare function validateStudioExecutorPlan(plan:StudioEditingPlan,draft:StudioDraft,options?:{profile?:"studio-v26";quantization_reviewed?:boolean}):StudioEditingPlan & {execution_authorized:false;timing:TimingReceipt[]};
export declare function validateStudioExecutionReceipt(receipt:unknown,review:unknown):Promise<Record<string,unknown>>;
