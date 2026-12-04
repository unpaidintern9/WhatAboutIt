/** Narrow desktop adapter for the existing WhatAboutIt AI gateway. Exact-plan approval only. */
import type { AiEpisode, AiEpisodeAnalysis, AiPlan, AiExecution, AiJob, AiPreference } from "./studio-ai-production";
import type { AiChatSummary, AiHistoryTurn, AiMemorySettings, AiResultReference } from "./studio-ai-history";
import type { EditorialEvidence, ProductionEvidence } from "./studio-ai-evidence";
export type StudioAiMessage = { role: "user" | "assistant"; text: string };
export type StudioAiSnapshot = {
  signedIn: boolean;
  available: boolean;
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
};
export type StudioAiCommand =
  | { type: "status" | "refresh" | "poll" | "new" | "logout" }
  | { type: "login"; code: string }
  | { type: "send"; message: string; episodeId?: string }
  | { type: "reopen"; conversationId: string }
  | { type: "episodes"; query: string; cursor?: string }
  | { type: "analyze"; episodeId: string }
  | { type: "approve"; hash: string; maxUsd: number }
  | { type: "execution"; executionId?: string }
  | { type: "control"; action: "cancel" | "resume" }
  | { type: "clip"; clipId: string; action: "cancel" | "retry" }
  | { type: "job"; jobId: string }
  | { type: "preview"; jobId: string }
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
export function aiContext(episodeId: string | undefined, inherited: boolean, _history: StudioAiMessage[]) {
  // Current gateway resolves durable history itself. Never resend old chat text or replace inherited context with an empty object.
  return { ...(episodeId ? { project:{episode_id:null,studio_episode_id:episodeId,audio_upload_ids:[],job_ids:[]} } : inherited ? {} : {project:{episode_id:null,studio_episode_id:null,audio_upload_ids:[],job_ids:[]}}),approved_preferences:{} };
}
