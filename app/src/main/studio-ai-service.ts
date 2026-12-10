import { StudioAiSignIn, StudioSessionExpired } from "./studio-ai-sign-in";
import {StudioLocalBridge,StudioGatewayError} from "./studio-ai-local-bridge";
import {parseSharedCapabilities,type SharedCapability} from "../shared/studio-ai-local-context";
import { ipcMain, session, shell, type Session, type WebContents } from "electron";
import {rememberShowReelStyle} from "./show-reel-memory";
import { randomUUID } from "node:crypto";
import { AI_GATEWAY, aiContext, validAiReference, validStudioEpisode, type StudioAiCommand, type StudioAiMessage, type StudioAiSnapshot } from "../shared/studio-ai";
import { mediaWorkStatus,onCapturePriorityChange } from "./media-work-scheduler";
import {StudioAiUpload} from "./studio-ai-upload";
import {LocalStudio26Session} from "./studio-ai-local-v26";
import type {LocalModelContext} from "../shared/studio-ai-model-suggestions";
import {parseReelRanking,type ReelRankContext} from "../shared/studio-ai-reel-ranking";
import {StudioReelSession} from "./studio-ai-reel-service";
import {validEditingDescriptor,parseCheckpointPage} from "../shared/studio-ai-v26";
import {cameraCapabilities} from "../shared/studio-ai-v26-direction";
import type {ReviewMediaInventory} from "../shared/review-media";
import type {CheckpointPage} from "../shared/studio-ai-v26-types";
import {mapVerifiedPage,mergeVerifiedTranscript,type CloudTranscriptState} from "../shared/studio-ai-transcript";
import type {UploadPin} from "../shared/studio-ai-upload";
import {parseProducerExtras,safePlaybackGrant,knowledgeList,knowledgeMatches,type PlaybackGrant,type KnowledgeSource,type KnowledgeMatch} from "../shared/studio-ai-producer";
import { parseEditorialEvidence,parseProductionEvidence,type EditorialEvidence,type ProductionEvidence } from "../shared/studio-ai-evidence";
import { historyCursor, mergeHistory, parseChatList, parseHistoryPage, parseMemorySettings, validRetention, type AiChatSummary, type AiHistoryTurn, type AiMemorySettings, type AiResultReference } from "../shared/studio-ai-history";
import { approvalLimit, digest, hexId, jobId, money, parseEpisodeAnalysis, parseEpisodeList, parseExecution, parseJob, parsePlan, parsePreferences, rows, studioId, ticks, terminalExecution, type AiEpisode, type AiEpisodeAnalysis, type AiExecution, type AiJob, type AiPreference } from "../shared/studio-ai-production";

import {deriveStudioPolicy,retryDeadline,retryDelay,type StudioPolicyState} from "../shared/studio-ai-policy";

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
const str = (value: unknown): string => typeof value === "string" ? value : "";
const ref = (value: unknown): string => { if (!validAiReference(value)) throw new Error("Invalid AI reference."); return value; };
const safeMessage = (error: unknown) => error instanceof Error ? error.message : "AI request unavailable.";
type Pending = { text: string; key: string; context: ReturnType<typeof aiContext>; conversation?: string; previous?: string; turn?: string; source?: { id: string; revision: string };upload?:UploadPin;result?:UploadPin };
type LocalModelPending={episodeId:string;expected:string;owner:string;sourceRevision:string;context:LocalModelContext;key:string;expiresAt:number;conversation?:string;turn?:string};
class DesktopAi {
  private localBridge:StudioLocalBridge;
  private sharedCapabilities:SharedCapability[]=[];
  private priorityAbort=new AbortController();
  private unwatchPriority:()=>void;
  private localModel?:LocalModelPending;
  private rank?:{episodeId:string;identity:string;goal:string;targetMs:number;selection?:{startMs:number;endMs:number};owner:string;context:ReelRankContext;key:string;expiresAt:number;job?:string};
  private ranked?:StudioAiSnapshot["reelRanking"];
  private readonly transport: Session = session.fromPartition("wai-ai-" + randomUUID());
  private readonly signIn: StudioAiSignIn;
  private restored?: Promise<void>;
  private token = "";
  private expires = 0;
  private signedIn = false;
  private available = false;
  private mediaAvailable = false;
  private policyState?:StudioPolicyState;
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
  private error?: string;
  private retryNotBefore=0;
  private chats?: AiChatSummary[];
  private chatsCursor?: string;
  private chatQuery = "";
  private chatArchived = false;
  private history: AiHistoryTurn[] = [];
  private historyCursor?: string;
  private restoredEpisodeId?: string;
  private memory?: AiMemorySettings;
  private memorySources: string[] = [];
  private resultRefs: AiResultReference[] = [];
  private editorial?: EditorialEvidence;
  private quality?: ProductionEvidence;
  private continuation?: {id:string;cid:string};
  private followedContinuations=new Set<string>();
  private playback?:PlaybackGrant;
  private knowledge?:KnowledgeSource[];
  private matches?:KnowledgeMatch[];
  private knowledgeText?:StudioAiSnapshot["knowledgeText"];
  private selectedResult?:string;
  private capabilities:string[]=[];
  busy = false;
  private disposed = false;
  private readonly lifetime = new AbortController();
  private uploadClient=new StudioAiUpload((path,body)=>this.request(path,body),(url,init)=>this.transport.fetch(url,init),this.lifetime.signal);
  private planUpload?:UploadPin;
  private planResult?:UploadPin;
  private jobPin?:UploadPin;
  private analysisSource?:Json;
  private transcript?:CloudTranscriptState;
  private editingContractReady=false;
  private cameraDirectionAvailable=false;
  private maxSourceSeconds=90;
  private checkpoints?:CheckpointPage;
  private checkpointCursors=new Set<string>();
  private local26:LocalStudio26Session;
  private reel:StudioReelSession;
  constructor(contents:WebContents){this.signIn=new StudioAiSignIn(contents);this.local26=new LocalStudio26Session(contents,()=>reviewInventories.get(contents.id),this.lifetime.signal);this.reel=new StudioReelSession(contents,()=>reviewInventories.get(contents.id),this.lifetime.signal);this.localBridge=new StudioLocalBridge((p,b)=>this.request(p,b),this.local26,()=>this.localOwner(),()=>{const w=mediaWorkStatus();if(w.capturing||w.finalizing)throw Error("Finish recording and finalization first.");});this.unwatchPriority=onCapturePriorityChange(active=>{if(active){this.priorityAbort.abort();this.local26.clear();}else this.priorityAbort=new AbortController();}); }
  private async localOwner(){const account=await this.request("/auth/me");if(!studioId(account.project_id)||account.project_id!==this.account.project_id||typeof account.owner_scope!=="string"||!/^web_[a-f0-9]{64}$/.test(account.owner_scope))throw new Error("Current authenticated owner project changed or the owner contract is unavailable.");this.account.owner_scope=account.owner_scope;return account.owner_scope;}
  snapshot(): StudioAiSnapshot {
    return { signedIn: this.signedIn, available: this.available, mediaAvailable:this.mediaAvailable, policyState:this.policyState, messages: [...this.messages], conversationId: this.conversation, recent: [...this.recent], pending: !!this.pending||!!this.localBridge.snapshot().localCanonicalPending, notice: this.notice, plan: this.plan, accountScope: typeof this.account.owner_scope==="string" ? this.account.owner_scope : undefined, episodes: this.episodes, nextCursor: this.nextCursor, analysis: this.analysis, execution: this.execution, job: this.job, preferences: this.preferences, approvalPending: !!this.approval && !this.execution, executionRef: this.approval?.id, chats:this.chats,chatsCursor:this.chatsCursor,history:this.history,historyCursor:this.historyCursor,restoredEpisodeId:this.restoredEpisodeId,memory:this.memory,memorySources:this.memorySources,resultRefs:this.resultRefs,maxApprovalUsd:this.limit,error:this.error,retryAfterMs:retryDelay(this.retryNotBefore),editorial:this.editorial,quality:this.quality,continuationReady:!!this.continuation,playback:this.playback&&this.playback.expiresAt>Date.now()?this.playback:undefined,knowledge:this.knowledge,knowledgeMatches:this.matches,knowledgeText:this.knowledgeText,capabilities:this.capabilities,selectedResult:this.selectedResult,upload:this.uploadClient.snapshot(),transcript:this.transcript,editingContractReady:this.editingContractReady,cameraDirectionAvailable:this.cameraDirectionAvailable,maxSourceSeconds:this.maxSourceSeconds,checkpoints:this.checkpoints,localModelPending:!!this.localModel||!!this.localBridge.snapshot().localCanonicalPending,sharedCapabilities:this.sharedCapabilities,...this.localBridge.snapshot(),reelRankPending:!!this.rank,reelRanking:this.ranked,...this.local26.snapshot(),...this.reel.snapshot() };
  }
  private async call(path: string, body?: Json, auth = true, idempotencyKey?: string): Promise<Json> {
    if (this.disposed) throw new Error("Studio window closed.");
    const headers: Record<string,string> = { accept: "application/json" };
    if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
    if (body) headers["content-type"] = "application/json";
    if (auth && this.token) headers.authorization = "Bearer " + this.token;
    let response: Response;
    try {
      response = await this.transport.fetch(AI_GATEWAY + path, { method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined, credentials: "omit", redirect: "error", cache: "no-store", signal: AbortSignal.any([AbortSignal.timeout(15000),this.lifetime.signal,this.priorityAbort.signal]) });
    } catch { throw new Error("AI connection unavailable. Existing Studio tools still work offline."); }
    if (this.disposed) throw new Error("Studio window closed.");
    const signInStep = {
      "/auth/session": "Passcode submission",
      "/auth/me": "Account verification",
      "/auth/refresh": "Session renewal",
      "/v1/capabilities": "AI permissions",
      "/v1/operating-policy": "AI workspace policy"
    }[path];
    if (response.status === 403 && signInStep) {
      const data = await response.json().catch(() => undefined);
      const code = str(obj(obj(data).error).code);
      const knownCodes = ["FORBIDDEN", "INVALID_ACCESS", "ACCESS_DENIED", "ORIGIN_DENIED", "ORIGIN_NOT_ALLOWED", "FORBIDDEN_ORIGIN", "INVALID_ORIGIN"];
      const detail = knownCodes.includes(code) ? " (" + code + ")" : "";
      throw new Error(signInStep + " was denied by the AI gateway. HTTP 403" + detail + ".");
    }
    if (response.status === 401) { this.token = ""; this.expires = 0; this.signedIn = false; this.available = false; this.resetConversation(); this.clearAccount(); this.recent = []; throw new Error(path === "/auth/session" ? "The AI gateway rejected the private access code (HTTP 401)." : "AI sign-in expired or access was denied. Sign in again."); }
    if (!response.ok) {
      if(response.status===429||response.status===503){
        this.retryNotBefore=Math.max(this.retryNotBefore,retryDeadline(response.headers.get("retry-after")));
      }
      if(response.status===404&&path.startsWith("/v1/studio/episodes/"))throw new Error("This episode is not in the cloud library. Use Studio's local reel tool in Review for a local recording.");
      throw new StudioGatewayError(response.status);
    }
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
  private async request(path: string, body?: Json, idempotencyKey?: string) {
    if(retryDelay(this.retryNotBefore)!==undefined)throw new Error("AI service requested a retry wait. The current request is retained.");
    if (!this.signedIn) throw new Error("Sign in first.");
    if (this.expires - Date.now() < 60000) {
      try {
        this.setToken(await this.signIn.exchange("refresh"));
      } catch (error) {
        if (error instanceof StudioSessionExpired) {
          this.token = ""; this.expires = 0; this.signedIn = false; this.available = false;
          this.resetConversation(); this.clearAccount(); this.recent = [];
        }
        throw error;
      }
    }
    return this.call(path, body, true, idempotencyKey);
  }
  private resetConversation() { this.messages = []; this.conversation = undefined; this.previous = undefined; this.pending = undefined; this.plan = undefined; this.planSource = undefined; this.approval = undefined; this.execution = undefined; this.job = undefined; this.history=[];this.historyCursor=undefined;this.restoredEpisodeId=undefined;this.memorySources=[];this.resultRefs=[];this.editorial=undefined;this.quality=undefined;this.continuation=undefined;this.playback=undefined;this.followedContinuations.clear();this.selectedResult=undefined;this.planUpload=undefined;this.planResult=undefined;this.jobPin=undefined; }
  private clearAccount() { this.localBridge.clear();this.local26.resetScope();this.sharedCapabilities=[];this.account = {}; this.limit = 0; this.mediaAvailable=false;this.policyState=undefined; this.episodes = undefined; this.nextCursor = undefined; this.analysis = undefined; this.preferences = undefined; this.chats=undefined;this.chatsCursor=undefined;this.chatQuery="";this.chatArchived=false;this.memory=undefined;this.knowledge=undefined;this.matches=undefined;this.knowledgeText=undefined;this.capabilities=[];this.uploadClient.clear();this.analysisSource=undefined;this.transcript=undefined;this.localModel=undefined;this.rank=undefined;this.ranked=undefined;this.local26.clear();this.reel.clear();this.editingContractReady=false;this.cameraDirectionAvailable=false;this.maxSourceSeconds=90;this.checkpoints=undefined;this.checkpointCursors.clear(); }
  private assertIdle() { if (this.pending || (this.execution && !terminalExecution(this.execution.status)) || (this.approval && !this.execution)) throw new Error("Check the pending request or production run before continuing."); }
  private async readChats(query:string,archived:boolean,cursor?:string) {
    const page=parseChatList(await this.request("/v1/conversations?"+new URLSearchParams({q:query,cursor:cursor??"",archived:String(archived),limit:"20"})));
    this.chats=cursor?[...new Map([...(this.chats??[]),...page.chats].map(c=>[c.id,c])).values()].slice(0,500):page.chats;
    this.chatsCursor=page.cursor===cursor?undefined:page.cursor;
    this.chatQuery=query;this.chatArchived=archived;
  }
  private async readHistory(id:string,cursor?:string) {
    const page=parseHistoryPage(id,await this.request("/v1/conversations/"+ref(id)+"/history?"+new URLSearchParams({cursor:cursor??"",limit:"20"})));
    if(!cursor){this.resetConversation();this.conversation=id;}
    this.history=mergeHistory(this.history,page.turns);
    this.historyCursor=page.cursor===cursor?undefined:page.cursor;
    this.messages=this.history.flatMap((t):StudioAiMessage[]=>[...(t.user!==undefined?[{role:"user" as const,text:t.user,turnId:t.id}]:[]),...(t.assistant!==undefined?[{role:"assistant" as const,text:t.assistant,turnId:t.id}]:[])]);
    this.resultRefs=[...new Map(this.history.flatMap(t=>t.resultRefs).map(r=>[r.type+":"+r.id,r])).values()];
    const last=[...this.history].reverse().find(t=>t.status==="succeeded");
    this.previous=last?.id;
    this.restoredEpisodeId=last?.studioEpisodeId;
    this.memorySources=last?.memorySources??[];
    this.remember(id);
    this.notice=this.historyCursor?"Load remaining messages before continuing.":"Conversation restored.";
    if(!this.historyCursor){
      const activeRuns=this.resultRefs.filter(r=>r.type==="execution"&&["approved","queued","running"].includes(r.status));
      if(activeRuns.length===1){try{await this.readExecution(activeRuns[0].id);}catch(error){if(!this.signedIn)throw error;this.notice="Saved run retained; reopen it from Results.";}}
      const tail=this.history.at(-1);
      if(tail && ["queued","running"].includes(tail.status)){
        // Reattach to a known server turn only. Never submit a new turn during recovery.
        this.pending={text:tail.user??"",key:randomUUID(),context:aiContext(undefined,true,[]),conversation:id,turn:tail.id};
        this.notice="Previous request is still processing.";
      }
    }
  }
  private async readMemory() {
    const settings=await this.request("/v1/conversations/memory-settings");
    const index=await this.request("/v1/conversations/index-status");
    this.memory=parseMemorySettings(settings,index);
  }
  private async refreshPolicy() {
    this.available=false;this.mediaAvailable=false;this.limit=0;this.policyState=undefined;
    const caps=await this.request("/v1/capabilities");this.sharedCapabilities=parseSharedCapabilities(caps);
    const policy=await this.request("/v1/operating-policy");
    this.policyState=deriveStudioPolicy(caps,policy);
    this.available=this.policyState.conversationAvailable;this.mediaAvailable=this.policyState.mediaAvailable;
    const direction=cameraCapabilities(caps);this.cameraDirectionAvailable=direction.supported;this.maxSourceSeconds=direction.maxSourceSeconds;
    this.capabilities=Object.entries(obj(caps.production_presets)).filter(([,v])=>typeof obj(v).label==="string").map(([,v])=>str(obj(v).label)).slice(0,20);
    this.limit = this.mediaAvailable?approvalLimit(this.account,policy):0;
  }
  private syncLocalDelivery(){const d=this.localBridge.takeDelivery();if(!d)return;this.messages.push({role:"user",text:d.question,turnId:d.turn},{role:"assistant",text:d.message,turnId:d.turn});this.conversation=d.conversation;this.previous=d.turn;this.remember(d.conversation);this.plan=undefined;this.planSource=undefined;this.planResult=undefined;this.planUpload=undefined;this.job=undefined;this.approval=undefined;this.execution=undefined;}
  private async manifest(id: string) {
    if (!validStudioEpisode(id)) throw new Error("Invalid Studio episode.");
    const m = await this.request("/v1/studio/episodes/" + encodeURIComponent(id) + "/manifest");
    if (m.studio_episode_id !== id || !Array.isArray(m.tracks) || typeof m.published_revision !== "string" || !m.published_revision) throw new Error("The selected episode is not available in the authorized cloud library.");
    return m;
  }
  private async readExecution(id: string) {
    const value=await this.request("/v1/executions/" + ref(id));
    this.execution = parseExecution(id,value);
    const next=obj(value.continuation);
    this.continuation=terminalExecution(this.execution.status)&&hexId(next.id)&&hexId(value.conversation_id)&&value.conversation_id===this.conversation&&typeof next.http==="number"&&next.http>=200&&next.http<300&&!this.followedContinuations.has(next.id)?{id:next.id,cid:value.conversation_id}:undefined;
    this.notice = this.execution.message || ("Production: " + this.execution.status);
    this.resultRefs=[...new Map([...this.resultRefs,{type:"execution" as const,id,status:this.execution.status},...this.execution.jobs.map(id=>({type:"job" as const,id,status:"succeeded"}))].map(r=>[r.type+":"+r.id,r])).values()];
  }
  private async verifyPlanInputs(){
    if(this.planUpload){const v=await this.uploadClient.verify(this.planUpload.id);if(v.sha256!==this.planUpload.sha256||v.bytes!==this.planUpload.bytes)throw new Error("Uploaded source changed.");}
    if(this.planResult){const pin=this.planResult;await this.readJob(pin.id);if(this.jobPin?.sha256!==pin.sha256||this.jobPin?.bytes!==pin.bytes)throw new Error("Completed source receipt changed or is incomplete.");}
  }
  private async readJob(id: string) {
    if (!jobId(id)) throw new Error("Invalid job reference.");
    const job = await this.request("/v1/jobs/" + id);
    const result = job.status === "succeeded" ? await this.request("/v1/jobs/" + id + "/artifacts/result") : {};
    this.job = parseJob(id,job,result);
    if(this.checkpoints?.id!==id){this.checkpoints=undefined;this.checkpointCursors.clear();}
    const media=obj(result.media??obj(result.result).media);
    this.jobPin=this.job.mediaVerified&&digest(media.sha256)&&ticks(media.bytes)&&media.bytes>0?{id,sha256:media.sha256,bytes:media.bytes}:undefined;
    this.quality=parseProductionEvidence(obj(result.result??result));
    this.resultRefs=[...new Map([...this.resultRefs,{type:"job" as const,id,status:this.job.status}].map(r=>[r.type+":"+r.id,r])).values()];
  }
  private remember(id: string) { this.recent = [id,...this.recent.filter(x=>x!==id)].slice(0,30); }
  async dispose() {
    this.disposed = true;this.unwatchPriority(); this.lifetime.abort(); this.token = ""; this.signedIn = false; this.available = false; this.resetConversation(); this.clearAccount(); this.recent = [];
    this.signIn.close();
  }
  private async connectAccount() {
    this.setToken(await this.signIn.exchange("refresh"));
    this.account = await this.call("/auth/me");
    this.signedIn = true;
    await this.refreshPolicy();
    try { await this.readChats("", false); } catch (error) { if (!this.signedIn) throw error; }
    this.notice = this.available ? "Connected to WhatAboutIt AI." : "Signed in. AI processing is currently unavailable.";
  }

  private async restoreSignIn() {
    try {
      if (await this.signIn.hasSession()) await this.connectAccount();
    } catch (error) {
      this.error = safeMessage(error);
    }
  }

  async run(command: StudioAiCommand): Promise<StudioAiSnapshot> {
    this.restored ??= this.restoreSignIn();
    await this.restored;
    if (command.type === "status") return this.snapshot();
    if(command.type==="reel-cancel"){this.reel.cancel();return this.snapshot();}
    if (this.busy) return {...this.snapshot(),error:"Studio AI is handling another request. Retry after it completes; nothing new was started."};
    this.busy = true;
    this.error=undefined;
    try {
      if (command.type !== "logout") {
        const work = mediaWorkStatus();
        if (work.capturing > 0 || work.finalizing > 0) throw new Error("Finish recording and saving before using cloud AI.");
      }
      if(["reel-prepare","reel-render","reel-batch-prepare","reel-batch-render"].includes(command.type)){await this.refreshPolicy();if(this.policyState?.mediaPaused!==false||!this.mediaAvailable)throw Error("AI media processing is paused or unavailable. Existing recording, manual editing and non-AI exports remain independent.");}
      switch (command.type) {
        case "login": {
          await this.signIn.signIn();
          this.token = ""; this.expires = 0; this.signedIn = false; this.available = false;
          this.resetConversation(); this.clearAccount(); this.recent = [];
          await this.connectAccount();
          break;
        }
        case "refresh": {
          await this.refreshPolicy();
          this.notice = this.available ? "Connected to WhatAboutIt AI." : "AI processing is currently unavailable.";
          break;
        }
        case "new": {
          this.assertIdle();
          this.localBridge.resetDiscussion();this.resetConversation(); this.notice = "New conversation."; break;
        }
        case "send": {
          this.assertIdle();
          if(this.historyCursor)throw new Error("Load remaining saved messages first.");
          if (typeof command.message !== "string" || !command.message.trim() || command.message.length > 4000) throw new Error("Enter a message of up to 4,000 characters.");
          await this.refreshPolicy();
          if (!this.available) throw new Error("AI processing is currently unavailable.");
          if(command.indexable!==undefined&&typeof command.indexable!=="boolean")throw new Error("Invalid memory selection.");
          if(this.localBridge.snapshot().localEpisode&&command.episodeId===undefined&&command.uploadId===undefined&&command.resultId===undefined){await this.localBridge.startCurrent(command.message);this.syncLocalDelivery();this.notice=this.localBridge.snapshot().localAnswer??"Registered local episode request pending.";break;}
          let uploadPin:UploadPin|undefined,resultPin:UploadPin|undefined;
          if(command.uploadId!==undefined){if(command.resultId!==undefined||command.episodeId!==undefined||!jobId(command.uploadId))throw new Error("Select one source.");uploadPin=await this.uploadClient.verify(command.uploadId);}
          if(command.resultId!==undefined){if(!jobId(command.resultId)||command.episodeId!==undefined)throw new Error("Select one source.");await this.readJob(command.resultId);if(this.job?.status!=="succeeded"||(!this.job.mediaVerified&&!this.messages.some(m=>m.producer?.artifacts.some(a=>a.jobId===command.resultId))))throw new Error("The selected completed result is not verified.");resultPin=this.jobPin;}
          let pin: Pending["source"];
          if (command.episodeId !== undefined) {
            const m = await this.manifest(command.episodeId);
            pin = {id:command.episodeId,revision: String(m.published_revision)};
            if(this.previous&&this.restoredEpisodeId&&this.restoredEpisodeId!==pin.id)throw new Error("Start a new chat before switching episodes.");
            if(this.planSource && this.previous && (this.planSource.id!==pin.id || this.planSource.revision!==pin.revision)) throw new Error("Start a new conversation after switching episodes or recording revisions.");
          } else if(!command.resultId&&!command.uploadId&&this.planSource && this.previous) {
            const m=await this.manifest(this.planSource.id);
            if(m.published_revision!==this.planSource.revision) throw new Error("Episode revision changed. Start a new conversation.");
            pin=this.planSource;
          } else if(!command.resultId&&!command.uploadId&&this.restoredEpisodeId&&this.previous){
            const m=await this.manifest(this.restoredEpisodeId);
            pin={id:this.restoredEpisodeId,revision:String(m.published_revision)};
          }
          const context = aiContext(command.episodeId, !!this.previous, [], command.indexable!==false, command.resultId,command.uploadId);
          this.selectedResult=command.resultId;
          this.pending = { text: command.message.trim(), key: randomUUID(), context, conversation: this.conversation, previous: this.previous, source:pin,upload:uploadPin,result:resultPin };
          this.messages.push({ role: "user", text: this.pending.text });
          this.plan = undefined; this.approval=undefined; this.execution=undefined; this.job=undefined;this.memorySources=[];this.editorial=undefined;this.quality=undefined;this.continuation=undefined;
          await this.advance(); break;
        }
        case "poll": {if(this.localBridge.snapshot().localCanonicalPending){await this.localBridge.poll();this.syncLocalDelivery();this.notice=this.localBridge.snapshot().localAnswer??"Local request pending.";}else if (this.pending) await this.advance(); break; }
        case "reopen": {
          this.assertIdle();
          await this.readHistory(ref(command.conversationId));break;
        }
        case "chats": {
          if(typeof command.query!=="string"||command.query.length>160||typeof command.archived!=="boolean"||(command.cursor!==undefined&&(!historyCursor(command.cursor)||command.cursor!==this.chatsCursor||command.query.trim()!==this.chatQuery||command.archived!==this.chatArchived)))throw new Error("Invalid saved chat search.");
          await this.readChats(command.query.trim(),command.archived,command.cursor);
          this.notice="Saved chats loaded.";break;
        }
        case "history-more": {
          if(!this.conversation||!this.historyCursor||this.pending)throw new Error("No further saved messages.");
          await this.readHistory(this.conversation,this.historyCursor);break;
        }
        case "history-change": {
          this.assertIdle();
          const id=ref(command.id), row=this.chats?.find(c=>c.id===id);
          if(!row||!ticks(command.revision)||row.revision!==command.revision||!["rename","archive","restore"].includes(command.action))throw new Error("Refresh the saved chat list first.");
          if(command.action==="rename"&&(typeof command.title!=="string"||!command.title.trim()||command.title.length>160))throw new Error("Enter a chat title of up to 160 characters.");
          await this.request("/v1/conversations/"+id+"/"+command.action,{expected_revision:command.revision,...(command.action==="rename"?{title:command.title?.trim()}:{})});
          if(command.action==="archive"&&this.conversation===id)this.resetConversation();
          await this.readChats(this.chatQuery,this.chatArchived);
          this.notice="Saved conversation updated.";break;
        }
        case "memory": {
          await this.readMemory();this.notice="Memory settings loaded.";break;
        }
        case "memory-change": {
          if(!this.memory||!ticks(command.revision)||command.revision!==this.memory.revision||typeof command.enabled!=="boolean"||(command.retentionDays!==undefined&&!validRetention(command.retentionDays)))throw new Error("Refresh memory settings before changing them.");
          await this.request("/v1/conversations/memory-settings",{historical_enabled:command.enabled,expected_revision:command.revision,...(command.retentionDays===undefined?{}:{retention_days:command.retentionDays})});
          await this.readMemory();this.notice="Memory settings saved.";break;
        }
        case "prepared": {
          const id=ref(command.episodeId);
          const job=await this.request("/v1/episodes/"+id);
          const manifest=await this.request("/v1/episodes/"+id+"/manifest");
          if(job.id!==id)throw new Error("Prepared episode receipt did not match.");
          this.notice="Prepared episode: "+(str(job.status)||"Unknown status")+(manifest.output_video?" · export reported":"");
          this.resultRefs=[...new Map([...this.resultRefs,{type:"episode" as const,id,status:str(job.status)}].map(r=>[r.type+":"+r.id,r])).values()];break;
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
          this.analysis=parseEpisodeAnalysis(command.episodeId,m,a,h);this.analysisSource=a;this.transcript=undefined;
          this.notice="Existing episode evidence loaded. No new processing started.";break;
        }
        case "transcript-page": {
          const a=this.analysis,source=this.analysisSource;
          if(!a||!source||!hexId(command.parentId)||!a.transcriptParents.some(p=>p.id===command.parentId))throw new Error("Select a verified transcript source window first.");
          const cursor=command.cursor??0;
          if(!ticks(cursor)||(cursor!==0&&(this.transcript?.parentId!==command.parentId||this.transcript.nextCursor!==cursor)))throw new Error("Invalid transcript page cursor.");
          const m=await this.manifest(a.id);
          if(m.published_revision!==a.revision)throw new Error("Episode revision changed. Reload analysis.");
          const page=await this.request("/v1/episodes/"+command.parentId+"/transcript?cursor="+cursor+"&limit=4");
          if(page.episode_id!==command.parentId||!Array.isArray(page.pages))throw new Error("Transcript source mismatch.");
          const incoming:CloudTranscriptState["rows"]=[];
          let rejected=0,reused=0;
          for(const value of page.pages){const mapped=mapVerifiedPage(source,command.parentId,value);if(!mapped){rejected++;continue;}incoming.push(...mapped.rows);if(mapped.reused)reused++;}
          const fresh=await this.manifest(a.id);if(fresh.published_revision!==a.revision)throw new Error("Source revision changed while reading transcript.");
          const prior=cursor>0?this.transcript:undefined;
          const merged=mergeVerifiedTranscript(prior?.rows??[],incoming);
          if(merged.length>100000)throw new Error("Transcript exceeds this client's retained page limit.");
          this.transcript={episodeId:a.id,revision:a.revision,parentId:command.parentId,rows:merged,nextCursor:ticks(page.next_cursor)&&page.next_cursor>cursor?page.next_cursor:undefined,rejectedPages:(prior?.rejectedPages??0)+rejected,reusedPages:(prior?.reusedPages??0)+reused};
          this.notice="Verified transcript page loaded; no new transcription requested.";break;
        }
        case "remember-show-reel-style": {
          const verified = await rememberShowReelStyle((path,body)=>this.request(path,body));
          this.preferences=parsePreferences(verified);
          this.notice="What About It reel style saved and active in private AI memory.";
          break;
        }
        case "preferences": {
          this.preferences=parsePreferences(await this.request("/v1/memories"));
          this.notice="Approved backend preferences loaded.";break;
        }
        case "approve": {
          if(this.pending||!this.plan||!this.conversation||!this.previous||!digest(command.hash)||command.hash!==this.plan.hash||!money(command.maxUsd)||command.maxUsd!==this.plan.estimatedUsd)throw new Error("Review the exact current plan and estimate first.");
          if(!this.planSource&&!this.planUpload&&!this.planResult)throw new Error("Select an authorized recording or verified result and request a new production plan.");
          await this.verifyPlanInputs();
          if(this.execution && this.execution.status!=="approved")throw new Error("This plan already has a production receipt. Open its status.");
          if(this.approval && (this.approval.hash!==command.hash || this.approval.cost!==command.maxUsd))throw new Error("An earlier approval needs reconciliation.");
          if(this.planSource){const m=await this.manifest(this.planSource.id);if(m.published_revision!==this.planSource.revision)throw new Error("Recording changed since planning. Request a new plan.");}
          const path="/v1/conversations/"+ref(this.conversation)+"/turns/"+ref(this.previous);
          if(!this.approval?.id){
            await this.refreshPolicy();
            const current=await this.request(path);
            const p=parsePlan(current,this.mediaAvailable,this.limit);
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
            await this.refreshPolicy();if(!this.mediaAvailable)throw new Error("Cloud media admission is closed. Your approval reference is retained.");
            await this.verifyPlanInputs();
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
          if(command.action==="resume"){await this.refreshPolicy();if(!this.mediaAvailable)throw new Error("Cloud media admission is closed.");}
          const id=ref(this.execution.id);
          await this.request("/v1/executions/"+id+"/"+command.action,{});
          await this.readExecution(id);break;
        }
        case "clip": {
          if(!this.execution||!["cancel","retry"].includes(command.action)||!this.execution.clips.some(x=>x.id===command.clipId)||!/^[1-5]$/.test(command.clipId))throw new Error("Select a valid reel.");
          if(command.action==="retry"){await this.refreshPolicy();if(!this.mediaAvailable)throw new Error("Cloud media admission is closed.");}
          const id=ref(this.execution.id);
          await this.request("/v1/executions/"+id+"/clips/"+command.clipId+"/"+command.action,{});
          await this.readExecution(id);break;
        }
        case "continuation": {
          if(!this.continuation||this.pending||this.continuation.cid!==this.conversation)throw new Error("No follow-up plan is available.");
          const next=this.continuation;
          this.followedContinuations.add(next.id);
          this.pending={text:"",key:randomUUID(),context:aiContext(undefined,true,[]),conversation:next.cid,turn:next.id,source:this.planSource,upload:this.planUpload,result:this.planResult};
          this.plan=undefined;this.approval=undefined;this.execution=undefined;this.continuation=undefined;
          await this.advance();break;
        }
        case "job-control": {
          if(!jobId(command.jobId)||this.job?.id!==command.jobId||!["cancel","resume"].includes(command.action))throw new Error("Select an authorized result.");
          if(command.action==="cancel"&&!["queued","running"].includes(this.job.status))throw new Error("This job cannot be cancelled.");
          if(command.action==="resume"){if(!["failed","paused","cancelled"].includes(this.job.status)||!["production-export","reel-render","highlight-selection","quality-review","cold-open"].includes(this.job.operation))throw new Error("This job does not support resume.");await this.refreshPolicy();if(!this.mediaAvailable)throw new Error("Cloud media admission is closed.");}
          await this.request("/v1/jobs/"+command.jobId+"/"+command.action,{});await this.readJob(command.jobId);break;
        }
        case "job": {await this.readJob(command.jobId);this.notice="Job details loaded.";break;}
        case "editing-contract": {
          this.editingContractReady=validEditingDescriptor(await this.request("/v1/studio/editing-contract"));
          if(!this.editingContractReady)throw new Error("Shared editing contract unavailable or incompatible.");
          this.notice="Shared editing contract loaded. Local operations require independent approval.";break;
        }
        case "local-episode-register": {
          if(!validStudioEpisode(command.episodeId)||!studioId(this.account.project_id))throw Error("Current local project unavailable.");
          await this.refreshPolicy();if(!this.available)throw Error("Shared conversation admission is closed.");
          this.assertIdle();await this.localBridge.register(command.episodeId,command.expectedIdentity,this.account.project_id,command.options);this.resetConversation();
          this.notice="Local episode evidence registered; original recordings remain on-device.";break;
        }
        case "local-episode-send": {
          if(this.localModel)throw Error("Finish the older selected-text suggestion first.");
          await this.refreshPolicy();if(!this.available)throw Error("Shared conversation admission is closed.");
          await this.localBridge.start(command.episodeId,command.expectedIdentity,command.question);this.syncLocalDelivery();
          this.notice=this.localBridge.snapshot().localAnswer??"Local episode request pending. Check its status without resubmitting.";break;
        }
        case "local-episode-remove": {if(command.action!=="delete"&&command.action!=="revoke")throw Error("Invalid local context action.");await this.localBridge.remove(command.action);this.notice=this.localBridge.snapshot().localAnswer??"Local evidence removed.";break;}
        case "local-model-start": {
          if(this.localModel)throw Error("Check or discard the previous local suggestion first.");
          if(!validStudioEpisode(command.episodeId)||typeof command.expectedIdentity!=="string"||typeof command.question!=="string")throw Error("Invalid local AI request.");
          const owner=await this.localOwner();
          await this.refreshPolicy();if(!this.available)throw Error("Shared AI conversation admission is closed.");
          this.editingContractReady=validEditingDescriptor(await this.request("/v1/studio/editing-contract"));if(!this.editingContractReady)throw Error("Shared editing contract unavailable.");
          const prepared=await this.local26.modelContext(command.episodeId,command.expectedIdentity,command.question,command.range);
          if(await this.localOwner()!==owner)throw Error("Owner changed before context sharing.");
          await this.refreshPolicy();if(!this.available)throw Error("Shared AI conversation admission changed.");
          this.local26.clear();
          this.localModel={episodeId:command.episodeId,expected:command.expectedIdentity,owner,sourceRevision:prepared.sourceRevision,context:prepared.context,key:randomUUID(),expiresAt:Date.now()+15*60*1000};
          await this.advanceLocalModel();break;
        }
        case "local-model-poll": {if(this.localBridge.snapshot().localCanonicalPending){await this.localBridge.poll();this.syncLocalDelivery();this.notice=this.localBridge.snapshot().localAnswer??"Local request still processing.";}else await this.advanceLocalModel();break;}
        case "local-model-discard": {this.localBridge.discard();this.localModel=undefined;this.local26.clear();this.notice="Local suggestion discarded. A previously submitted conversation may remain saved on the server.";break;}
        case "local-plan-prepare": {
          if(this.localModel)throw Error("Finish or discard the pending shared AI suggestion first.");
          if(typeof command.allowQuantization!=="boolean"||!validStudioEpisode(command.episodeId))throw new Error("Invalid local editing request.");
          const owner=await this.localOwner();
          this.editingContractReady=validEditingDescriptor(await this.request("/v1/studio/editing-contract"));
          if(!this.editingContractReady)throw new Error("Shared editing contract unavailable.");
          await this.local26.prepare(command.episodeId,command.expectedIdentity,command.operations,command.allowQuantization,owner);
          this.notice="Exact local proposal ready. No changes made.";break;
        }
        case "local-plan-approve": {
          const owner=await this.localOwner();
          if(!digest(command.hash)||!jobId(command.id))throw new Error("Invalid plan approval reference.");
          await this.localBridge.validateCurrent();await this.local26.approve(command.id,command.hash,owner);
          // Reconfirm owner session before returning a local apply handoff.
          if(await this.localOwner()!==owner){this.local26.clear();throw new Error("Owner session changed.");}
          this.notice="Local proposal reverified. The editor must still compare its live draft and use the existing save queue.";break;
        }
        case "local-plan-confirm-save": {
          const owner=await this.localOwner();if(!digest(command.hash))throw new Error("Invalid local receipt reference.");await this.local26.confirmSaved(command.hash,owner);this.notice="Exact approved draft verified in existing local save. Creative and media acceptance remain separate.";break;
        }
        case "local-plan-clear": {this.local26.clear();break;}
        case "reel-prepare": {const owner=await this.localOwner();await this.reel.prepare(command.request,owner);this.notice="Review the exact source-bound portrait reel plan. No video rendered.";break;}
        case "reel-render": {const owner=await this.localOwner();if(!jobId(command.id)||!digest(command.hash))throw Error("Invalid reel approval.");await this.reel.render(command.id,command.hash,owner);this.notice="Portrait reel rendered and technically verified. Review speaker framing and lip sync before sharing.";break;}
        case "reel-rank-start": {
          if(this.rank)throw Error("Check or discard the pending ranking first.");
          if(!validStudioEpisode(command.episodeId)||typeof command.expectedIdentity!=="string"||typeof command.goal!=="string")throw Error("Invalid local ranking request.");
          const owner=await this.localOwner();await this.refreshPolicy();if(!this.available)throw Error("Shared AI admission is closed.");
          const context=await this.reel.rankingContext(command.episodeId,command.expectedIdentity,command.goal,command.targetMs,command.selection);
          if(await this.localOwner()!==owner)throw Error("Owner changed before sharing.");
          await this.refreshPolicy();if(!this.available)throw Error("Shared AI admission changed.");
          this.ranked=undefined;this.rank={episodeId:command.episodeId,identity:command.expectedIdentity,goal:command.goal.trim(),targetMs:command.targetMs,selection:command.selection,owner,context,key:randomUUID(),expiresAt:Date.now()+15*60*1000};
          await this.advanceRanking();break;
        }
        case "reel-rank-poll": {await this.advanceRanking();break;}
        case "reel-rank-discard": {this.rank=undefined;this.ranked=undefined;this.notice="Ranking discarded locally. Submitted conversation may remain saved.";break;}
        case "reel-batch-prepare": {const owner=await this.localOwner();await this.reel.prepareBatch(command.requests,owner);this.notice="Review the exact batch. No videos rendered.";break;}
        case "reel-batch-render": {const owner=await this.localOwner();if(!jobId(command.id)||!digest(command.hash))throw Error("Invalid batch approval.");await this.reel.renderBatch(command.id,command.hash,owner);this.notice="Batch processing finished. Check individual reel receipts and retry any held items with fresh approval.";break;}
        case "reel-history": {const owner=await this.localOwner();if(!validStudioEpisode(command.episodeId))throw Error("Invalid episode.");const result=await this.reel.restore(command.episodeId,owner);this.notice=result.restored+" saved reels recovered; "+result.held+" recent entries held (legacy or unverifiable).";break;}
        case "reel-open": {const owner=await this.localOwner();if(!jobId(command.id))throw Error("Invalid reel reference.");await this.reel.open(command.id,owner);break;}
        case "checkpoints": {
          if(!jobId(command.jobId)||this.job?.id!==command.jobId)throw new Error("Select an authorized job.");
          const cursor=command.cursor;
          if(cursor!==undefined&&(typeof cursor!=="string"||!cursor||cursor.length>2048||this.checkpoints?.id!==command.jobId||this.checkpoints.next_cursor!==cursor||this.checkpointCursors.has(cursor)))throw new Error("Invalid checkpoint continuation.");
          const q=new URLSearchParams({limit:"16",...(cursor?{cursor}:{})});
          const page=parseCheckpointPage(command.jobId,await this.request("/v1/jobs/"+command.jobId+"/checkpoints?"+q));
          if(!cursor){this.checkpointCursors.clear();this.checkpoints=undefined;}
          if(cursor)this.checkpointCursors.add(cursor);
          if(page.next_cursor&&this.checkpointCursors.has(page.next_cursor))throw new Error("Checkpoint cursor repeated; coverage is incomplete.");
          const all=[...(this.checkpoints?.checkpoints??[]),...page.checkpoints];
          if(all.length>2048)throw new Error("Checkpoint display bound reached; coverage is incomplete.");
          this.checkpoints={...page,checkpoints:[...new Map(all.map(c=>[c.stage+":"+c.sha256,c])).values()]};
          this.notice=page.next_cursor?"Checkpoint page loaded; more pages remain.":"Reached final checkpoint page.";break;
        }
        case "preview": {
          if(!jobId(command.jobId))throw new Error("Invalid media reference.");
          const retained=this.messages.flatMap(m=>m.producer?.artifacts??[]).find(a=>a.jobId===command.jobId);
          await this.readJob(command.jobId);
          if(this.job?.status!=="succeeded"||(!retained&&!this.job.mediaVerified))throw new Error("Verified media readback is required for playback.");
          const kind=retained?"video":this.job.mediaKind;if(!kind)throw new Error("No supported media result.");
          const ticket=await this.request("/gateway/playback-ticket",{path:"/v1/jobs/"+command.jobId+"/artifacts/media"});
          const grant=safePlaybackGrant(command.jobId,ticket,AI_GATEWAY,kind);
          if(command.external){await shell.openExternal(grant.url);this.notice="Opened authorized media in browser.";}else{this.playback=grant;this.notice="Authorized preview ready.";}break;
        }
        case "turn-details": {
          if(!this.conversation||!hexId(command.turnId)||!this.history.some(t=>t.id===command.turnId))throw new Error("Select an owned saved turn.");
          const turn=await this.request("/v1/conversations/"+ref(this.conversation)+"/turns/"+ref(command.turnId));
          if(turn.id!==command.turnId)throw new Error("Saved turn identity mismatch.");
          const producer=parseProducerExtras(turn);
          this.messages=this.messages.map(m=>m.role==="assistant"&&m.turnId===command.turnId?{...m,producer}:m);
          this.notice="Saved response evidence loaded. Historical plans remain read-only.";break;
        }
        case "upload-choose": {this.assertIdle();await this.uploadClient.select();this.notice="Selected file hashed locally; nothing uploaded.";break;}
        case "upload-begin": {this.assertIdle();await this.refreshPolicy();if(!this.mediaAvailable)throw new Error("Upload admission is closed.");await this.uploadClient.begin(command.resumeId);this.notice="Upload ready; continue transferring committed parts.";break;}
        case "upload-next": {this.assertIdle();await this.uploadClient.next();this.notice=this.uploadClient.snapshot()?.status==="complete"?"Original upload verified.":"Upload part committed.";break;}
        case "upload-abort": {await this.uploadClient.abort();this.notice="Upload aborted. Original file untouched.";break;}
        case "knowledge-list": {this.knowledge=knowledgeList(await this.request("/v1/knowledge/sources"));this.notice="Knowledge library loaded.";break;}
        case "knowledge-search": {
          if(typeof command.query!=="string"||!command.query.trim()||command.query.length>400||new TextEncoder().encode(command.query).length>480)throw new Error("Enter a shorter search.");
          this.matches=knowledgeMatches(await this.request("/v1/knowledge/query",{query:command.query.trim(),mode:"lexical",limit:4,idempotency_key:randomUUID()}));this.notice="Knowledge search complete.";break;
        }
        case "knowledge-read": {
          const id=ref(command.id),result=obj((await this.request("/v1/knowledge/sources/"+id)).source);
          if(result.id!==id||!ticks(result.revision)||typeof result.text!=="string")throw new Error("Source receipt is incomplete.");
          this.knowledgeText={id,text:result.text.slice(0,16000),revision:result.revision,hasIntervals:Array.isArray(result.intervals)&&result.intervals.length>0};break;
        }
        case "knowledge-save": {
          if(typeof command.title!=="string"||!command.title.trim()||command.title.length>160||typeof command.text!=="string"||!command.text.trim()||command.text.length>16000||!["podcast","brand","creative","research","performance","production","personal"].includes(command.collection))throw new Error("Invalid knowledge source.");
          let prior:KnowledgeSource|undefined;
          if(command.id){prior=this.knowledge?.find(x=>x.id===command.id&&x.revision===command.revision);if(!prior||this.knowledgeText?.id!==prior.id||this.knowledgeText.revision!==prior.revision||this.knowledgeText.hasIntervals)throw new Error("Refresh the exact untimestamped source revision first.");}
          await this.refreshPolicy();if(!this.available||this.limit<=0)throw new Error("Knowledge indexing admission is closed.");
          await this.request("/v1/knowledge/sources",{realm:"application",collection:command.collection,title:command.title.trim(),text:command.text,project:prior?.project??null,...(prior?{id:prior.id,expected_revision:prior.revision}:{}),idempotency_key:randomUUID()});
          this.knowledge=knowledgeList(await this.request("/v1/knowledge/sources"));this.knowledgeText=undefined;this.notice="Knowledge source indexed.";break;
        }
        case "knowledge-delete": {
          const id=ref(command.id);if(!this.knowledge?.some(x=>x.id===id&&x.revision===command.revision))throw new Error("Refresh source revision first.");
          await this.request("/v1/knowledge/sources/"+id+"/delete",{expected_revision:command.revision});
          this.knowledge=knowledgeList(await this.request("/v1/knowledge/sources"));this.matches=[];this.knowledgeText=undefined;this.notice="Knowledge source removed from retrieval.";break;
        }
        case "logout": {
          try { if (await this.signIn.hasSession()) await this.signIn.exchange("logout"); }
          finally { this.token = ""; this.expires = 0; this.signedIn = false; this.available = false; this.resetConversation(); this.clearAccount(); this.recent = []; await this.signIn.forget(); this.signIn.close(); }
          this.notice = "Signed out."; break;
        }
        default: throw new Error("Unsupported AI command.");
      }
    } catch (error) { this.error=safeMessage(error);this.notice=this.error; }
    finally { this.busy = false; }
    return this.snapshot();
  }
  private async advanceRanking(){
    const p=this.rank;if(!p)throw Error("No pending ranking.");
    if(p.expiresAt<=Date.now()){this.rank=undefined;throw Error("Ranking expired.");}
    if(await this.localOwner()!==p.owner){this.rank=undefined;throw Error("Owner changed.");}
    if(!p.job){
      // Text-only editorial inference. Conversation turns also perform artifact selection.
      const job=await this.request("/v1/chat",{prompt:p.context.prompt},p.key);
      if(!jobId(job.id))throw Error("The studio did not return a ranking job.");
      p.job=job.id;
    }
    const job=await this.request("/v1/jobs/"+p.job);
    if(job.status==="queued"||job.status==="running"){this.notice="Reading the selected excerpts...";return;}
    if(job.status!=="succeeded"){this.rank=undefined;throw Error("The studio could not complete this text ranking. You can still choose a passage in the transcript.");}
    const artifact=await this.request("/v1/jobs/"+p.job+"/artifacts/result");
    this.rank=undefined;
    if(artifact.job_id!==p.job||p.expiresAt<=Date.now())throw Error("This ranking does not belong to the current request.");
    const result=obj(artifact.result),first=rows(result.choices)[0];
    const choices=parseReelRanking(str(result.response)||str(result.text)||str(obj(first?.message).content),p.context);
    await this.reel.confirmRankingDraft(p.episodeId,p.identity);
    this.ranked={episodeId:p.episodeId,identity:p.identity,goal:p.goal,targetMs:p.targetMs,selection:p.selection,eligibleCount:p.context.eligibleCount,sampledCount:p.context.candidates.length,choices};
    this.notice=choices.length+" candidate clips selected from "+p.context.candidates.length+" shared excerpts. Review before adding to a batch.";
  }
  private async advanceLocalModel(){
    const p=this.localModel;if(!p)throw Error("No pending local suggestion.");
    if(p.expiresAt<=Date.now()){this.localModel=undefined;throw Error("Local suggestion expired; prepare a fresh request.");}
    if(await this.localOwner()!==p.owner){this.localModel=undefined;throw Error("Current owner changed.");}
    if(!p.turn){
      // Existing conversation transport only. Separate context, no cloud episode/upload/job selection or media approval.
      const response=await this.request("/v1/conversations",{message:p.context.prompt,context:aiContext(undefined,false,[],false),idempotency_key:p.key});
      p.conversation=ref(response.conversation_id);p.turn=ref(response.id);this.remember(p.conversation);
    }
    const turn=await this.request("/v1/conversations/"+ref(p.conversation)+"/turns/"+ref(p.turn));
    if(p.expiresAt<=Date.now()){this.localModel=undefined;throw Error("Local suggestion expired while processing.");}
    if(turn.status==="queued"||turn.status==="running"){this.notice="Shared AI is preparing a local edit suggestion. Check suggestion status.";return;}
    this.localModel=undefined;
    if(turn.status!=="succeeded")throw Error("Shared AI did not return a completed suggestion. No edit was made.");
    const plan=obj(turn.plan);
    if(rows(plan.actions).length||turn.execution_status==="awaiting_approval"||turn.execution_id||rows(turn.artifacts).length)throw Error("The response proposed cloud processing, not a local edit. Nothing was approved.");
    await this.local26.prepareModelResult(p.episodeId,p.expected,p.sourceRevision,p.context,str(turn.message),p.owner);
    this.notice="Shared AI suggestion validated against the current local sources. Review exact operations before approving.";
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
      this.editorial=parseEditorialEvidence(turn.editorial_review);
      this.memorySources=[...new Set(rows(turn.memory_sources).filter(x=>hexId(x.turn_id)).map(x=>x.conversation_id).filter(hexId))].slice(0,4);
      const producer=parseProducerExtras(turn);
      let message = str(turn.message) || "Response received.";
      if (producer?.intent === "preference" && /\b(?:what|which|list|show me|remind me|recall)\b/i.test(pending.text)) {
        const project = pending.source?.id;
        const preferences = await this.request("/v1/memories"+(project?"?project="+encodeURIComponent(project):""))
          .then(parsePreferences).catch(() => undefined);
        if (preferences) {
          this.preferences = preferences;
          const items = preferences.map(item => item.summary.replace(/^(?:tone|note): /,"").replace(" · note: ",". "));
          message += items.length ? "\n\nCurrent saved preferences\n\n" + items.join("\n\n") : "\n\nStudio found no active preferences for this context.";
        } else {
          message += "\n\nStudio couldn’t load the current preferences.";
        }
      }
      this.messages.push({role:"assistant",text:message,producer,turnId:this.previous});
      if(producer?.artifacts.length)this.resultRefs=[...new Map([...this.resultRefs,...producer.artifacts.map(a=>({type:"job" as const,id:a.jobId,status:"succeeded"}))].map(r=>[r.type+":"+r.id,r])).values()];
      this.planSource=pending.source;this.planUpload=pending.upload;this.planResult=pending.result;
      this.restoredEpisodeId=pending.source?.id??this.restoredEpisodeId;
      const proposed=parsePlan(turn,this.mediaAvailable,this.limit);
      this.plan=proposed?{...proposed,canApprove:!!(pending.source||pending.upload||pending.result)&&proposed.canApprove}:undefined;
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
const reviewInventories=new Map<number,ReviewMediaInventory>();
export function rememberStudioAiReview(contents:WebContents,inventory:ReviewMediaInventory){if(trusted.has(contents.id)&&!contents.isDestroyed())reviewInventories.set(contents.id,inventory);}
export function registerStudioAiWindow(contents: WebContents) {
  const id = contents.id;
  // Construct the client only when the assistant is first used.
  contents.once("destroyed", () => { const client = windows.get(id); windows.delete(id); reviewInventories.delete(id); if (client) void client.dispose(); trusted.delete(id); });
  trusted.add(id);
}
const trusted = new Set<number>();
export function installStudioAiIpc() {
  ipcMain.handle("studio-ai:command", async (event, command: StudioAiCommand) => {
    const url = event.senderFrame?.url ?? "";
    if (!trusted.has(event.sender.id) || event.senderFrame !== event.sender.mainFrame || !(url.startsWith("file:") && /\/renderer\/index\.html(?:[?#]|$)/.test(url) || /^http:\/\/127\.0\.0\.1:5173(?:\/|$)/.test(url))) throw new Error("AI is available only inside the Studio window.");
    if (!command || typeof command !== "object" || !["status","refresh","poll","new","logout","login","send","reopen","episodes","analyze","preferences","remember-show-reel-style","approve","execution","control","clip","job","preview","chats","history-more","history-change","memory","memory-change","prepared","continuation","job-control","turn-details","knowledge-list","knowledge-search","knowledge-read","knowledge-save","knowledge-delete","upload-choose","upload-begin","upload-next","upload-abort","transcript-page","editing-contract","local-episode-register","local-episode-send","local-episode-remove","local-model-start","local-model-poll","local-model-discard","local-plan-prepare","local-plan-approve","local-plan-confirm-save","local-plan-clear","checkpoints","reel-prepare","reel-render","reel-batch-prepare","reel-batch-render","reel-rank-start","reel-rank-poll","reel-rank-discard","reel-cancel","reel-open","reel-history"].includes(command.type)) throw new Error("Invalid AI command.");
    let client = windows.get(event.sender.id);
    if (!client) { client = new DesktopAi(event.sender); windows.set(event.sender.id,client); }
    return client.run(command);
  });
}
