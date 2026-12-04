import { hexId, jobId, record, rows, string, studioId, ticks } from "./studio-ai-production";

export type AiChatSummary = { id: string; title: string; revision: number };
export type AiResultReference = { type: "execution" | "job" | "episode"; id: string; status: string };
export type AiHistoryTurn = {
  id: string; status: string; user?: string; assistant?: string;
  studioEpisodeId?: string; resultRefs: AiResultReference[]; memorySources: string[];
};
export type AiMemorySettings = { enabled: boolean; revision: number; retentionDays: number | null; indexed?: number; eligible?: number; partial?:number;optedOut?:number;chunks?:number;capacity?:number };
export function historyCursor(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= 300 ? value : undefined;
}
export function parseChatSummary(value: unknown): AiChatSummary | undefined {
  const v = record(value);
  return hexId(v.id) && typeof v.title === "string" && ticks(v.revision)
    ? { id: v.id, title: v.title.slice(0,160) || "Untitled conversation", revision: v.revision } : undefined;
}
export function parseChatList(value: unknown) {
  const v = record(value);
  if (!Array.isArray(v.conversations)) throw new Error("Saved conversation list unavailable.");
  return { chats: v.conversations.map(parseChatSummary).filter((x): x is AiChatSummary => !!x).slice(0,50), cursor: historyCursor(v.next_cursor) };
}
export function parseHistoryPage(id: string, value: unknown) {
  const v = record(value), conversation = parseChatSummary(v.conversation);
  if (!conversation || conversation.id !== id || v.ordering !== "oldest_first" || !Array.isArray(v.turns)) throw new Error("Unexpected conversation history response.");
  const turns: AiHistoryTurn[] = [];
  for (const t of rows(v.turns).slice(0,50)) {
    if (!hexId(t.turn_id)) continue;
    const u = record(t.user), a = record(t.assistant);
    if ((t.user && (u.role !== "user" || typeof u.content !== "string")) || (t.assistant && (a.role !== "assistant" || typeof a.content !== "string"))) continue;
    const refs: AiResultReference[] = [];
    for (const e of rows(t.executions)) if (hexId(e.id)) refs.push({type:"execution",id:e.id,status:string(e.status)});
    for (const r of rows(t.artifacts)) {
      if (r.child_kind === "job" && jobId(r.child_id)) refs.push({type:"job",id:r.child_id,status:string(r.status)});
      if (r.child_kind === "episode" && hexId(r.child_id)) refs.push({type:"episode",id:r.child_id,status:string(r.status)});
    }
    const p = record(record(t.context).project);
    turns.push({ id:t.turn_id,status:string(t.status),user:typeof u.content==="string"?u.content.slice(0,16000):undefined,assistant:typeof a.content==="string"?a.content.slice(0,40000):undefined,
      studioEpisodeId:studioId(p.studio_episode_id)?p.studio_episode_id:undefined,
      resultRefs:[...new Map(refs.map(r=>[r.type+":"+r.id,r])).values()].slice(0,50),
      memorySources:[...new Set(rows(t.memory_sources).filter(x=>hexId(x.turn_id)).map(x=>x.conversation_id).filter(hexId))].slice(0,4) });
  }
  return { conversation, turns, cursor:historyCursor(v.next_cursor) };
}
export function parseMemorySettings(value: unknown,index: unknown={}): AiMemorySettings {
  const v=record(value), i=record(index);
  if (!ticks(v.revision) || ![true,false,0,1].includes(v.historical_enabled as boolean|number) || (v.retention_days!==null && v.retention_days!==undefined && (!ticks(v.retention_days)||v.retention_days<1||v.retention_days>3650))) throw new Error("Invalid memory settings response.");
  return {enabled:v.historical_enabled===true||v.historical_enabled===1,revision:v.revision,retentionDays:ticks(v.retention_days)?v.retention_days:null,indexed:ticks(i.indexed_turns)?i.indexed_turns:undefined,eligible:ticks(i.eligible_turns)?i.eligible_turns:undefined,partial:ticks(i.partial_turns)?i.partial_turns:undefined,optedOut:ticks(i.opted_out_turns)?i.opted_out_turns:undefined,chunks:ticks(i.chunks)?i.chunks:undefined,capacity:ticks(i.capacity_all_collections)?i.capacity_all_collections:undefined};
}
export function validRetention(value: unknown): value is number {
  return ticks(value)&&value>=1&&value<=3650;
}
export function mergeHistory(previous: AiHistoryTurn[], incoming: AiHistoryTurn[]) {
  return [...new Map([...previous,...incoming].map(t=>[t.id,t])).values()];
}
