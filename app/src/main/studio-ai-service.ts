import { ipcMain, session, shell, type Session, type WebContents } from "electron";
import { randomUUID } from "node:crypto";
import { AI_GATEWAY, aiContext, validAiReference, validStudioEpisode, type StudioAiCommand, type StudioAiMessage, type StudioAiSnapshot } from "../shared/studio-ai";
import { mediaWorkStatus } from "./media-work-scheduler";
import { approvalLimit, digest, hexId, jobId, money, parseEpisodeAnalysis, parseEpisodeList, parseExecution, parseJob, parsePlan, parsePreferences, studioId, terminalExecution, validPlaybackTicket, type AiEpisode, type AiEpisodeAnalysis, type AiExecution, type AiJob, type AiPreference } from "../shared/studio-ai-production";

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
const str = (value: unknown): string => typeof value === "string" ? value : "";
const ref = (value: unknown): string => { if (!validAiReference(value)) throw new Error("Invalid AI reference."); return value; };
const safeMessage = (error: unknown) => error instanceof Error ? error.message : "AI request unavailable.";
type Pending = { text: string; key: string; context: ReturnType<typeof aiContext>; conversation?: string; previous?: string; turn?: string; source?: { id: string; revision: string } };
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
  private account: Json = {};
  private limit = 0;
  private episodes?: AiEpisode[];
  private nextCursor?: string;
  private analysis?: AiEpisodeAnalysis;
  private execution?: AiExecution;
  private job?: AiJob;
  private preferences?: AiPreference[];
  private approval?: { hash: string; key: string; id?: string; cost: number; source?: { id: string; revision: string } };
  private planSource?: { id: string; revision: string };
  private notice = "Sign in to your private AI workspace.";
  busy = false;
  private disposed = false;
  private readonly lifetime = new AbortController();
  snapshot(): StudioAiSnapshot {
    return { signedIn: this.signedIn, available: this.available, messages: [...this.messages], conversationId: this.conversation, recent: [...this.recent], pending: !!this.pending, notice: this.notice, plan: this.plan, accountScope: hexId(this.account.project_id) ? this.account.project_id : undefined, episodes: this.episodes, nextCursor: this.nextCursor, analysis: this.analysis, execution: this.execution, job: this.job, preferences: this.preferences, approvalPending: !!this.approval && !this.execution, executionRef: this.approval?.id };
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
    if (response.status === 401) { this.token = ""; this.expires = 0; this.signedIn = false; this.available = false; this.resetConversation(); this.clearAccount(); this.recent = []; throw new Error("AI sign-in expired or access was denied. Sign in again."); }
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
  private resetConversation() { this.messages = []; this.conversation = undefined; this.previous = undefined; this.pending = undefined; this.plan = undefined; this.planSource = undefined; this.approval = undefined; this.execution = undefined; this.job = undefined; }
  private clearAccount() { this.account = {}; this.limit = 0; this.episodes = undefined; this.nextCursor = undefined; this.analysis = undefined; this.preferences = undefined; }
  private assertIdle() { if (this.pending || (this.execution && !terminalExecution(this.execution.status)) || (this.approval && !this.execution)) throw new Error("Check the pending request or production run before continuing."); }
  private async refreshPolicy() {
    this.available = (await this.request("/v1/capabilities")).processing_window_open === true;
    this.limit = approvalLimit(this.account, await this.request("/v1/operating-policy"));
  }
  private async manifest(id: string) {
    if (!validStudioEpisode(id)) throw new Error("Invalid Studio episode.");
    const m = await this.request("/v1/studio/episodes/" + encodeURIComponent(id) + "/manifest");
    if (m.studio_episode_id !== id || !Array.isArray(m.tracks) || typeof m.published_revision !== "string" || !m.published_revision) throw new Error("The selected episode is not available in the authorized cloud library.");
    return m;
  }
  private async readExecution(id: string) {
    this.execution = parseExecution(id, await this.request("/v1/executions/" + ref(id)));
    this.notice = this.execution.message || ("Production: " + this.execution.status);
  }
  private async readJob(id: string) {
    if (!jobId(id)) throw new Error("Invalid job reference.");
    const job = await this.request("/v1/jobs/" + id);
    const result = job.status === "succeeded" ? await this.request("/v1/jobs/" + id + "/artifacts/result") : {};
    this.job = parseJob(id,job,result);
  }
  private remember(id: string) { this.recent = [id,...this.recent.filter(x=>x!==id)].slice(0,30); }
  async dispose() {
    this.disposed = true; this.lifetime.abort(); this.token = ""; this.signedIn = false; this.available = false; this.resetConversation(); this.clearAccount(); this.recent = [];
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
          this.token = ""; this.expires = 0; this.signedIn = false; this.available = false; this.resetConversation(); this.clearAccount(); this.recent = [];
          await this.transport.clearStorageData({ storages: ["cookies"] });
          this.setToken(await this.call("/auth/session", { access_code: command.code.trim() }, false));
          this.account = await this.call("/auth/me");
          this.signedIn = true;
          await this.refreshPolicy();
          this.notice = this.available ? "Connected to WhatAboutIt AI." : "Signed in. AI processing is currently unavailable.";
          break;
        }
        case "refresh": {
          await this.refreshPolicy();
          this.notice = this.available ? "Connected to WhatAboutIt AI." : "AI processing is currently unavailable.";
          break;
        }
        case "new": {
          this.assertIdle();
          this.resetConversation(); this.notice = "New conversation."; break;
        }
        case "send": {
          this.assertIdle();
          if (typeof command.message !== "string" || !command.message.trim() || command.message.length > 4000) throw new Error("Enter a message of up to 4,000 characters.");
          this.available = (await this.request("/v1/capabilities")).processing_window_open === true;
          if (!this.available) throw new Error("AI processing is currently unavailable.");
          let pin: Pending["source"];
          if (command.episodeId !== undefined) {
            const m = await this.manifest(command.episodeId);
            pin = {id:command.episodeId,revision: String(m.published_revision)};
            if(this.planSource && this.previous && (this.planSource.id!==pin.id || this.planSource.revision!==pin.revision)) throw new Error("Start a new conversation after switching episodes or recording revisions.");
          } else if(this.planSource && this.previous) {
            const m=await this.manifest(this.planSource.id);
            if(m.published_revision!==this.planSource.revision) throw new Error("Episode revision changed. Start a new conversation.");
            pin=this.planSource;
          }
          const context = aiContext(command.episodeId, !!this.previous, this.messages);
          this.pending = { text: command.message.trim(), key: randomUUID(), context, conversation: this.conversation, previous: this.previous, source:pin };
          this.messages.push({ role: "user", text: this.pending.text });
          this.plan = undefined; this.approval=undefined; this.execution=undefined; this.job=undefined;
          await this.advance(); break;
        }
        case "poll": { if (this.pending) await this.advance(); break; }
        case "reopen": {
          this.assertIdle();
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
        case "episodes": {
          if (typeof command.query!=="string" || command.query.length>200 || (command.cursor!==undefined&&!studioId(command.cursor))) throw new Error("Invalid episode search.");
          const p=new URLSearchParams({limit:"20",q:command.query.trim()});
          if(command.cursor) p.set("cursor",command.cursor);
          const data=await this.request("/v1/studio/episodes?"+p);
          const found=parseEpisodeList(data);
          this.episodes=command.cursor?[...new Map([...(this.episodes??[]),...found].map(x=>[x.id,x])).values()].slice(0,100):found;
          this.nextCursor=studioId(data.next_cursor)?data.next_cursor:undefined;
          this.notice="Authorized cloud episodes loaded.";break;
        }
        case "analyze": {
          const m=await this.manifest(command.episodeId);
          const path="/v1/studio/episodes/"+encodeURIComponent(command.episodeId);
          const a=await this.request(path+"/analysis");
          let h:Json={};
          try { h=await this.request(path+"/highlights"); } catch(error) { if(!this.signedIn)throw error; }
          const fresh=await this.manifest(command.episodeId);
          if(fresh.published_revision!==m.published_revision) throw new Error("Recording revision changed while loading. Refresh the episode.");
          this.analysis=parseEpisodeAnalysis(command.episodeId,m,a,h);
          this.notice="Existing episode evidence loaded. No new processing started.";break;
        }
        case "preferences": {
          this.preferences=parsePreferences(await this.request("/v1/memories"));
          this.notice="Approved backend preferences loaded.";break;
        }
        case "approve": {
          if(this.pending||!this.plan||!this.conversation||!this.previous||!digest(command.hash)||command.hash!==this.plan.hash||!money(command.maxUsd)||command.maxUsd!==this.plan.estimatedUsd)throw new Error("Review the exact current plan and estimate first.");
          if(!this.planSource)throw new Error("Select an authorized Studio episode and request a new production plan before starting processing.");
          if(this.execution && this.execution.status!=="approved")throw new Error("This plan already has a production receipt. Open its status.");
          if(this.approval && (this.approval.hash!==command.hash || this.approval.cost!==command.maxUsd))throw new Error("An earlier approval needs reconciliation.");
          if(this.planSource){const m=await this.manifest(this.planSource.id);if(m.published_revision!==this.planSource.revision)throw new Error("Recording changed since planning. Request a new plan.");}
          const path="/v1/conversations/"+ref(this.conversation)+"/turns/"+ref(this.previous);
          if(!this.approval?.id){
            await this.refreshPolicy();
            const current=await this.request(path);
            const p=parsePlan(current,this.available,this.limit);
            if(!p?.canApprove||p.hash!==command.hash||p.estimatedUsd!==command.maxUsd)throw new Error("Plan, operating policy or budget changed. Review a new plan.");
            // Retain the same idempotency key across an ambiguous response. Never issue a second approval key.
            this.approval??={hash:command.hash,key:randomUUID(),cost:command.maxUsd,source:this.planSource};
            const a=await this.request(path+"/approve",{plan_hash:command.hash,max_usd:command.maxUsd,idempotency_key:this.approval.key});
            this.approval.id=ref(a.id);
          }
          const id=this.approval?.id;
          if(!id)throw new Error("No approval receipt. Check before retrying.");
          await this.readExecution(id);
          if(this.execution?.status==="approved"){
            const work=mediaWorkStatus();
            if(work.capturing>0||work.finalizing>0)throw new Error("Finish recording before starting approved processing.");
            if(this.approval?.source){const m=await this.manifest(this.approval.source.id);if(m.published_revision!==this.approval.source.revision)throw new Error("Recording revision changed before execution.");}
            if((await this.request("/v1/capabilities")).processing_window_open!==true)throw new Error("Processing admission is closed. Your approval reference is retained.");
            await this.request(path+"/execute",{execution_id:id});
            await this.readExecution(id);
          }
          break;
        }
        case "execution": {
          const id=command.executionId??this.approval?.id??this.execution?.id;
          if(!id)throw new Error("No production run selected.");
          if(command.executionId && this.execution&&!terminalExecution(this.execution.status)&&command.executionId!==this.execution.id)throw new Error("Check the active run before switching.");
          await this.readExecution(id); break;
        }
        case "control": {
          if(!this.execution||!["cancel","resume"].includes(command.action))throw new Error("Select an authorized run.");
          if(command.action==="resume"){await this.refreshPolicy();if(!this.available)throw new Error("Processing admission is closed.");}
          const id=ref(this.execution.id);
          await this.request("/v1/executions/"+id+"/"+command.action,{});
          await this.readExecution(id);break;
        }
        case "clip": {
          if(!this.execution||!["cancel","retry"].includes(command.action)||!this.execution.clips.some(x=>x.id===command.clipId)||!/^[1-5]$/.test(command.clipId))throw new Error("Select a valid reel.");
          if(command.action==="retry"){await this.refreshPolicy();if(!this.available)throw new Error("Processing admission is closed.");}
          const id=ref(this.execution.id);
          await this.request("/v1/executions/"+id+"/clips/"+command.clipId+"/"+command.action,{});
          await this.readExecution(id);break;
        }
        case "job": {await this.readJob(command.jobId);this.notice="Job details loaded.";break;}
        case "preview": {
          await this.readJob(command.jobId);
          if(!this.job?.mediaVerified)throw new Error("Verified media readback is required for playback.");
          const ticket=await this.request("/gateway/playback-ticket",{path:"/v1/jobs/"+this.job.id+"/artifacts/media"});
          const url=validPlaybackTicket(ticket,AI_GATEWAY);
          if(!url)throw new Error("Invalid playback ticket.");
          await shell.openExternal(url);this.notice="Opened authorized media preview.";break;
        }
        case "logout": {
          try { if (this.signedIn) await this.call("/auth/logout", {}); }
          finally { this.token = ""; this.expires = 0; this.signedIn = false; this.available = false; this.resetConversation(); this.clearAccount(); this.recent = []; await this.transport.clearStorageData({ storages: ["cookies"] }); }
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
      this.planSource=pending.source;
      const proposed=parsePlan(turn,this.available,this.limit);
      this.plan=proposed?{...proposed,canApprove:!!pending.source&&proposed.canApprove}:undefined;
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
    if (!command || typeof command !== "object" || !["status","refresh","poll","new","logout","login","send","reopen","episodes","analyze","preferences","approve","execution","control","clip","job","preview"].includes(command.type)) throw new Error("Invalid AI command.");
    let client = windows.get(event.sender.id);
    if (!client) { client = new DesktopAi(); windows.set(event.sender.id,client); }
    return client.run(command);
  });
}
