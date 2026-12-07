import type {LocalContextOptions,LocalEpisodeAck,SharedCapability} from "./studio-ai-local-context";
/** Narrow desktop adapter for the existing WhatAboutIt AI gateway. Exact-plan approval only. */
import type { AiEpisode, AiEpisodeAnalysis, AiPlan, AiExecution, AiJob, AiPreference } from "./studio-ai-production";
import type { AiChatSummary, AiHistoryTurn, AiMemorySettings, AiResultReference } from "./studio-ai-history";
import type { EditorialEvidence, ProductionEvidence } from "./studio-ai-evidence";
import type { ProducerExtras, PlaybackGrant, KnowledgeSource, KnowledgeMatch } from "./studio-ai-producer";
import type {AiUploadState} from "./studio-ai-upload";
import type {CloudTranscriptState} from "./studio-ai-transcript";
import type {LocalPlanReview,LocalPlanAuthorization,LocalPlanReceipt,CheckpointPage} from "./studio-ai-v26-types";
import type {ReelRankChoice} from "./studio-ai-reel-ranking";
import type {ReelRequest,ReelPlan,ReelReceipt,ReelBatch} from "./studio-ai-reel-types";
import type {StudioPolicyState} from "./studio-ai-policy";
export type StudioAiMessage = { role: "user" | "assistant"; text: string; producer?: ProducerExtras; turnId?:string };
export type StudioAiSnapshot = {
  signedIn: boolean;
  localEpisode?:LocalEpisodeAck;localAnswer?:string;localCanonicalPending?:boolean;sharedCapabilities?:SharedCapability[];
  localModelPending?:boolean;
  available: boolean;
  mediaAvailable?:boolean;
  policyState?:StudioPolicyState;
  messages: StudioAiMessage[];
  conversationId?: string;
  recent: string[];
  pending: boolean;
  notice: string;
  plan?: AiPlan;
  accountScope?: string;
  episodes?: AiEpisode[];
  nextCursor?: string;
  analysis?: AiEpisodeAnalysis;
  execution?: AiExecution;
  job?: AiJob;
  preferences?: AiPreference[];
  approvalPending?: boolean;
  executionRef?: string;
  chats?: AiChatSummary[];
  chatsCursor?: string;
  history?: AiHistoryTurn[];
  historyCursor?: string;
  restoredEpisodeId?: string;
  memory?: AiMemorySettings;
  memorySources?: string[];
  resultRefs?: AiResultReference[];
  maxApprovalUsd?: number;
  error?: string;
  retryAfterMs?: number;
  editorial?: EditorialEvidence;
  quality?: ProductionEvidence;
  continuationReady?: boolean;
  playback?:PlaybackGrant;
  knowledge?:KnowledgeSource[];
  knowledgeMatches?:KnowledgeMatch[];
  knowledgeText?:{id:string;text:string;revision:number;hasIntervals:boolean};
  capabilities?:string[];
  selectedResult?:string;
  upload?:AiUploadState;
  transcript?:CloudTranscriptState;
  editingContractReady?:boolean;
  cameraDirectionAvailable?:boolean;
  maxSourceSeconds?:number;
  localReview?:LocalPlanReview;
  localAuthorization?:LocalPlanAuthorization;
  localReceipt?:LocalPlanReceipt;
  checkpoints?:CheckpointPage;
  reelPlan?:ReelPlan;
  reelBatch?:ReelBatch;
  reelRankPending?:boolean;
  reelRanking?:{episodeId:string;identity:string;goal?:string;targetMs?:number;selection?:{startMs:number;endMs:number};eligibleCount:number;sampledCount:number;choices:ReelRankChoice[]};
  reelReceipt?:ReelReceipt;
  reelReceipts?:ReelReceipt[];
  reelProgress?:{phase:"preparing"|"rendering"|"validating";progress:number};
};
export type StudioAiCommand =
  | {type:"local-episode-register";episodeId:string;expectedIdentity:string;options:LocalContextOptions}
  | {type:"local-episode-send";episodeId:string;expectedIdentity:string;question:string}
  | {type:"local-episode-remove";action:"delete"|"revoke"}
  | { type: "status" | "refresh" | "poll" | "new" | "logout" | "login" }
  | { type: "send"; message: string; episodeId?: string; indexable?:boolean; resultId?:string;uploadId?:string }
  | { type: "reopen"; conversationId: string }
  | { type: "episodes"; query: string; cursor?: string }
  | { type: "analyze"; episodeId: string }
  | { type: "approve"; hash: string; maxUsd: number }
  | { type: "execution"; executionId?: string }
  | { type: "control"; action: "cancel" | "resume" }
  | { type: "clip"; clipId: string; action: "cancel" | "retry" }
  | { type: "job"; jobId: string }
  | { type: "preview"; jobId: string; external?:boolean }
  | {type:"turn-details";turnId:string}
  | {type:"transcript-page";parentId:string;cursor?:number}
  | {type:"editing-contract"}
  | {type:"local-model-start";episodeId:string;expectedIdentity:string;question:string;range?:{startMs:number;endMs:number}}
  | {type:"local-model-poll"}
  | {type:"local-model-discard"}
  | {type:"local-plan-prepare";episodeId:string;expectedIdentity:string;operations:unknown;allowQuantization:boolean}
  | {type:"local-plan-approve";id:string;hash:string}
  | {type:"local-plan-confirm-save";hash:string}
  | {type:"local-plan-clear"}
  | {type:"checkpoints";jobId:string;cursor?:string}
  | {type:"reel-prepare";request:ReelRequest}
  | {type:"reel-render";id:string;hash:string}
  | {type:"reel-rank-start";episodeId:string;expectedIdentity:string;goal:string;targetMs:number;selection?:{startMs:number;endMs:number}}
  | {type:"reel-rank-poll"}
  | {type:"reel-rank-discard"}
  | {type:"reel-batch-prepare";requests:ReelRequest[]}
  | {type:"reel-batch-render";id:string;hash:string}
  | {type:"reel-cancel"}
  | {type:"reel-open";id:string}
  | {type:"reel-history";episodeId:string}
  | {type:"upload-choose"}
  | {type:"upload-begin";resumeId?:string}
  | {type:"upload-next"}
  | {type:"upload-abort"}
  | {type:"knowledge-list"}
  | {type:"remember-show-reel-style"}
  | {type:"knowledge-search";query:string}
  | {type:"knowledge-read";id:string}
  | {type:"knowledge-save";title:string;collection:string;text:string;id?:string;revision?:number}
  | {type:"knowledge-delete";id:string;revision:number}
  | { type: "preferences" }
  | { type: "chats"; query: string; archived: boolean; cursor?: string }
  | { type: "history-more" }
  | { type: "history-change"; id: string; action: "rename" | "archive" | "restore"; revision: number; title?: string }
  | { type: "memory" }
  | { type: "memory-change"; enabled: boolean; revision: number; retentionDays?: number }
  | { type: "prepared"; episodeId: string }
  | { type: "continuation" }
  | { type: "job-control"; jobId: string; action:"cancel"|"resume" };
export const AI_GATEWAY = "https://whataboutit-ai-gateway.whataboutit-collab.workers.dev";
export const validAiReference = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
export const validStudioEpisode = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,180}$/.test(value);
export type StudioAiContext = {
  project?: {
    episode_id: null;
    studio_episode_id: string | null;
    audio_upload_ids: string[];
    job_ids: string[];
  };
  approved_preferences: Record<string, unknown>;
  memory?: { indexable: boolean };
};

export function aiContext(episodeId: string | undefined, inherited: boolean, _history: StudioAiMessage[], indexable=true, resultId?:string, uploadId?:string): StudioAiContext {
  // Current gateway resolves durable history itself. Never resend old chat text or replace inherited context with an empty object.
  return { ...(uploadId?{project:{episode_id:null,studio_episode_id:null,audio_upload_ids:[uploadId],job_ids:[]}}:resultId?{project:{episode_id:null,studio_episode_id:null,audio_upload_ids:[],job_ids:[resultId]}}:episodeId ? { project:{episode_id:null,studio_episode_id:episodeId,audio_upload_ids:[],job_ids:[]} } : inherited ? {} : {project:{episode_id:null,studio_episode_id:null,audio_upload_ids:[],job_ids:[]}}),approved_preferences:{},...(!indexable?{memory:{indexable:false}}:{}) };
}
