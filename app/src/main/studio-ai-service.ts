import { ipcMain, session, type Session, type WebContents } from "electron";
import { randomUUID } from "node:crypto";
import { AI_GATEWAY, aiContext, validAiReference, validStudioEpisode, type StudioAiCommand, type StudioAiMessage, type StudioAiSnapshot } from "../shared/studio-ai";
import { mediaWorkStatus } from "./media-work-scheduler";

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
const str = (value: unknown): string => typeof value === "string" ? value : "";
const ref = (value: unknown): string => { if (!validAiReference(value)) throw new Error("Invalid AI reference."); return value; };
const safeMessage = (error: unknown) => error instanceof Error ? error.message : "AI request unavailable.";
type Pending = { text: string; key: string; context: ReturnType<typeof aiContext>; conversation?: string; previous?: string; turn?: string };
class DesktopAi {
  private readonly transport: Session = session.fromPartition("wai-ai-" + randomUUID());
  private token = "";
  private expires = 0;
  private signedIn = false;
  private available = false;
  private conversation?: string;
  private previous?: string;
  private messages: StudioAiMessage[] = [];
  private recent: string[] = [];
  private pending?: Pending;
  private plan?: StudioAiSnapshot["plan"];
  private notice = "Sign in to your private AI workspace.";
  busy = false;
  private disposed = false;
  private readonly lifetime = new AbortController();
  snapshot(): StudioAiSnapshot {
    return { signedIn: this.signedIn, available: this.available, messages: [...this.messages], conversationId: this.conversation, recent: [...this.recent], pending: !!this.pending, notice: this.notice, plan: this.plan };
  }
  private async call(path: string, body?: Json, auth = true): Promise<Json> {
    if (this.disposed) throw new Error("Studio window closed.");
    const headers: Record<string,string> = { accept: "application/json" };
    if (body) headers["content-type"] = "application/json";
    if (auth && this.token) headers.authorization = "Bearer " + this.token;
    let response: Response;
    try {
      response = await this.transport.fetch(AI_GATEWAY + path, { method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined, credentials: "include", redirect: "error", cache: "no-store", signal: AbortSignal.any([AbortSignal.timeout(15000),this.lifetime.signal]) });
    } catch { throw new Error("AI connection unavailable. Existing Studio tools still work offline."); }
    if (this.disposed) throw new Error("Studio window closed.");
    if (response.status === 401) { this.token = ""; this.expires = 0; this.signedIn = false; this.available = false; throw new Error("AI sign-in expired or access was denied. Sign in again."); }
    if (!response.ok) throw new Error("AI gateway returned HTTP " + response.status + ". Check status before retrying.");
    if (Number(response.headers.get("content-length") ?? 0) > 2000000) throw new Error("AI response exceeded its size limit.");
    const raw = await response.text();
    if (raw.length > 2000000) throw new Error("AI response exceeded its size limit.");
    try { return obj(JSON.parse(raw)); } catch { throw new Error("The AI gateway returned an unreadable response."); }
  }
  private setToken(value: Json) {
    if (typeof value.access_token !== "string" || value.access_token.length > 4096 || !value.access_token || typeof value.token_expires_at !== "number" || value.token_expires_at * 1000 <= Date.now()) throw new Error("Invalid AI session response.");
    this.token = value.access_token;
    this.expires = value.token_expires_at * 1000;
  }
  private async request(path: string, body?: Json) {
    if (!this.signedIn) throw new Error("Sign in first.");
    if (this.expires - Date.now() < 60000) this.setToken(await this.call("/auth/refresh", {}, false));
    return this.call(path, body);
  }
  private resetConversation() { this.messages = []; this.conversation = undefined; this.previous = undefined; this.pending = undefined; this.plan = undefined; }
  private remember(id: string) { this.recent = [id,...this.recent.filter(x=>x!==id)].slice(0,30); }
  async dispose() {
    this.disposed = true; this.lifetime.abort(); this.token = ""; this.signedIn = false; this.available = false; this.resetConversation(); this.recent = [];
    await this.transport.clearStorageData({ storages: ["cookies"] }).catch(()=>undefined);
  }
  async run(command: StudioAiCommand): Promise<StudioAiSnapshot> {
    if (command.type === "status") return this.snapshot();
    if (this.busy) return this.snapshot();
    this.busy = true;
    try {
      if (command.type !== "logout") {
        const work = mediaWorkStatus();
        if (work.capturing > 0 || work.finalizing > 0) throw new Error("Finish recording and saving before using cloud AI.");
      }
      switch (command.type) {
        case "login": {
          if (typeof command.code !== "string" || !command.code.trim() || command.code.length > 256) throw new Error("Enter your private access code.");
          this.token = ""; this.expires = 0; this.signedIn = false; this.available = false; this.resetConversation(); this.recent = [];
          await this.transport.clearStorageData({ storages: ["cookies"] });
          this.setToken(await this.call("/auth/session", { access_code: command.code.trim() }, false));
          await this.call("/auth/me");
          this.signedIn = true;
          const caps = await this.request("/v1/capabilities");
          this.available = caps.processing_window_open === true;
          this.notice = this.available ? "Connected to WhatAboutIt AI." : "Signed in. AI processing is currently unavailable.";
          break;
        }
        case "refresh": {
          this.available = (await this.request("/v1/capabilities")).processing_window_open === true;
          this.notice = this.available ? "Connected to WhatAboutIt AI." : "AI processing is currently unavailable.";
          break;
        }
        case "new": {
          if (this.pending) throw new Error("Finish or check the current request before starting another conversation.");
          this.resetConversation(); this.notice = "New conversation."; break;
        }
        case "send": {
          if (this.pending) throw new Error("Check the pending request before sending another message.");
          if (typeof command.message !== "string" || !command.message.trim() || command.message.length > 4000) throw new Error("Enter a message of up to 4,000 characters.");
          this.available = (await this.request("/v1/capabilities")).processing_window_open === true;
          if (!this.available) throw new Error("AI processing is currently unavailable.");
          if (command.episodeId !== undefined) {
            if (!validStudioEpisode(command.episodeId)) throw new Error("Invalid Studio episode.");
            const manifest = await this.request("/v1/studio/episodes/" + encodeURIComponent(command.episodeId) + "/manifest");
            if (manifest.studio_episode_id !== command.episodeId || !Array.isArray(manifest.tracks)) throw new Error("The selected episode is not available in the authorized cloud library.");
          }
          const context = aiContext(command.episodeId, !!this.previous, this.messages);
          this.pending = { text: command.message.trim(), key: randomUUID(), context, conversation: this.conversation, previous: this.previous };
          this.messages.push({ role: "user", text: this.pending.text });
          this.plan = undefined;
          await this.advance(); break;
        }
        case "poll": { if (this.pending) await this.advance(); break; }
        case "reopen": {
          if (this.pending) throw new Error("Finish or check the current request before opening another conversation.");
          const id = ref(command.conversationId);
          const conversation = await this.request("/v1/conversations/" + id);
          if (conversation.id !== id || !Array.isArray(conversation.turns)) throw new Error("Invalid conversation response.");
          const rows: StudioAiMessage[] = [];
          let last: string | undefined;
          for (const entry of [...conversation.turns].reverse().slice(-20)) {
            const tid = ref(obj(entry).id);
            const turn = await this.request("/v1/conversations/" + id + "/turns/" + tid);
            if (turn.status === "succeeded" || turn.status === "failed") {
              if (str(turn.message)) rows.push({ role: "assistant", text: str(turn.message) });
              if (turn.status === "succeeded") last = tid;
            }
          }
          this.resetConversation(); this.conversation = id; this.previous = last; this.messages = rows; this.remember(id);
          this.notice = "Conversation restored. Older user prompts may not be returned by the gateway.";
          break;
        }
        case "logout": {
          try { if (this.signedIn) await this.call("/auth/logout", {}); }
          finally { this.token = ""; this.expires = 0; this.signedIn = false; this.available = false; this.resetConversation(); this.recent = []; await this.transport.clearStorageData({ storages: ["cookies"] }); }
          this.notice = "Signed out."; break;
        }
        default: throw new Error("Unsupported AI command.");
      }
    } catch (error) { this.notice = safeMessage(error); }
    finally { this.busy = false; }
    return this.snapshot();
  }
  private async advance() {
    const pending = this.pending;
    if (!pending) return;
    if (!pending.turn) {
      const path = pending.conversation ? "/v1/conversations/" + ref(pending.conversation) + "/turns" : "/v1/conversations";
      const result = await this.request(path,{ message: pending.text, context: pending.context, idempotency_key: pending.key, ...(pending.previous ? {previous_turn_id: ref(pending.previous)} : {}) });
      const cid = ref(result.conversation_id ?? pending.conversation);
      const tid = ref(result.id);
      this.conversation = cid; pending.conversation = cid; pending.turn = tid; this.remember(cid);
    }
    const turn = await this.request("/v1/conversations/" + ref(pending.conversation) + "/turns/" + ref(pending.turn));
    if (turn.status === "queued" || turn.status === "running") { this.notice = turn.status === "queued" ? "Waiting for the assistant…" : "Preparing your response…"; return; }
    if (turn.status === "succeeded") {
      this.previous = ref(turn.id ?? pending.turn);
      this.messages.push({role:"assistant",text:str(turn.message)||"Response received."});
      const plan = obj(turn.plan);
      if (Array.isArray(plan.actions) && plan.actions.length) this.plan = { steps: plan.actions.slice(0,20).map(x=>str(obj(x).purpose)||str(obj(x).tool_id)||"Proposed action"), estimatedUsd: typeof plan.estimated_usd === "number" && Number.isFinite(plan.estimated_usd) ? plan.estimated_usd : undefined };
      this.notice = this.plan ? "Proposal ready. No media operation has been executed." : "Response complete.";
      this.pending = undefined;
    } else if (["failed","cancelled","partial"].includes(str(turn.status))) {
      this.notice = "Assistant request " + str(turn.status) + ". No media operation was authorized here.";
      if (str(turn.message)) this.messages.push({role:"assistant",text:str(turn.message)});
      this.pending = undefined;
    } else { throw new Error("Unknown AI request status. Check the request again."); }
  }
}
const windows = new Map<number, DesktopAi>();
export function registerStudioAiWindow(contents: WebContents) {
  const id = contents.id;
  // Construct the client only when the assistant is first used.
  contents.once("destroyed", () => { const client = windows.get(id); windows.delete(id); if (client) void client.dispose(); trusted.delete(id); });
  trusted.add(id);
}
const trusted = new Set<number>();
export function installStudioAiIpc() {
  ipcMain.handle("studio-ai:command", async (event, command: StudioAiCommand) => {
    const url = event.senderFrame?.url ?? "";
    if (!trusted.has(event.sender.id) || event.senderFrame !== event.sender.mainFrame || !(url.startsWith("file:") && /\/renderer\/index\.html(?:[?#]|$)/.test(url) || /^http:\/\/127\.0\.0\.1:5173(?:\/|$)/.test(url))) throw new Error("AI is available only inside the Studio window.");
    if (!command || typeof command !== "object" || !["status","refresh","poll","new","logout","login","send","reopen"].includes(command.type)) throw new Error("Invalid AI command.");
    let client = windows.get(event.sender.id);
    if (!client) { client = new DesktopAi(); windows.set(event.sender.id,client); }
    return client.run(command);
  });
}
