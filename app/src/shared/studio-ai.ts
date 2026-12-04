/** Narrow desktop adapter for the existing WhatAboutIt AI gateway. No media execution authority. */
export type StudioAiMessage = { role: "user" | "assistant"; text: string };
export type StudioAiSnapshot = {
  signedIn: boolean;
  available: boolean;
  messages: StudioAiMessage[];
  conversationId?: string;
  recent: string[];
  pending: boolean;
  notice: string;
  plan?: { steps: string[]; estimatedUsd?: number };
};
export type StudioAiCommand =
  | { type: "status" | "refresh" | "poll" | "new" | "logout" }
  | { type: "login"; code: string }
  | { type: "send"; message: string; episodeId?: string }
  | { type: "reopen"; conversationId: string };
export const AI_GATEWAY = "https://whataboutit-ai-gateway.whataboutit-collab.workers.dev";
export const validAiReference = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
export const validStudioEpisode = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,180}$/.test(value);
export function aiContext(episodeId: string | undefined, inherited: boolean, history: StudioAiMessage[]) {
  const pairs: StudioAiMessage[] = [];
  for (let index = 0; index + 1 < history.length; index++) {
    if (history[index].role === "user" && history[index + 1].role === "assistant") { pairs.push(history[index], history[index + 1]); index++; }
  }
  return {
    project: episodeId ? { episode_id: null, studio_episode_id: episodeId, audio_upload_ids: [], job_ids: [] } : inherited ? {} : { episode_id: null, studio_episode_id: null, audio_upload_ids: [], job_ids: [] },
    approved_preferences: {},
    history: (pairs.length >= 6 ? pairs.slice(-6) : pairs.slice(0,-2)).map(row => ({ role: row.role, content: row.text.slice(0,2000) }))
  };
}
