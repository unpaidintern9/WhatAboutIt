import type {LocalContextOptions,LocalRegistration} from "../shared/studio-ai-local-context";
import {validateLocalProposal} from "../shared/vendor/studio-sprint27/local-proposal-validation.mjs";
/** Read-only local attestation. No new file writer, export or capture implementation. */
import {createHash,randomUUID} from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {dialog,type WebContents,BrowserWindow} from "electron";
import {buildLocalModelContext,parseLocalModelSuggestion,type LocalModelContext} from "../shared/studio-ai-model-suggestions";
import {getEpisodesRoot} from "./config-service";
import {mediaWorkStatus} from "./media-work-scheduler";
import {withLocalProjectSave} from "./local-project-save";
import type {ReviewMediaInventory,ReviewMediaAsset} from "../shared/review-media";
import type {TimelineDraft} from "../shared/timeline";
import type {StudioAsset,StudioDraft,LocalPlanReview,LocalPlanAuthorization,LocalPlanReceipt} from "../shared/studio-ai-v26-types";
import {draftIdentity,stableJson,makeStudioPlan,applyStudioPlan,LOCAL26_CAPABILITIES,validateDraft,canonicalPlanJson,localUndoReference} from "../shared/studio-ai-v26";
import {validateStudioExecutorPlan,validateStudioExecutionReceipt} from "../shared/vendor/studio-sprint27/studio-editing-contract.mjs";
const sha=(s:string)=>createHash("sha256").update(s).digest("hex");
const safeId=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,180}$/.test(v);
const identity=(s:{size:number;mtimeMs:number;ctimeMs:number;ino:number;dev:number})=>[s.size,s.mtimeMs,s.ctimeMs,s.ino,s.dev].join(":");
export function idle(signal:AbortSignal){signal.throwIfAborted();const w=mediaWorkStatus();if(w.capturing>0||w.finalizing>0)throw new Error("Finish capture and recording finalization before verifying an edit.");}
export function child(root:string,file:string){const rel=path.relative(root,file);return !!rel&&rel!==".."&&!rel.startsWith(".."+path.sep)&&!path.isAbsolute(rel);}
export async function safeFile(root:string,file:string){
 if(!child(root,file))throw new Error("File is outside the authorized episode.");
 const rel=path.relative(root,file);let current=root;
 for(const part of rel.split(path.sep)){current=path.join(current,part);const info=await fs.lstat(current);if(info.isSymbolicLink())throw new Error("Linked files or directories are not eligible for AI local editing.");}
 const resolved=await fs.realpath(file);if(!child(root,resolved)||path.relative(file,resolved)!=="")throw new Error("Source path changed or escaped the episode.");
 const s=await fs.stat(resolved);if(!s.isFile())throw new Error("Expected a local regular file.");
 return resolved;
}
export async function episodeRoot(id:string){
 if(!safeId(id))throw new Error("Invalid episode ID.");
 const root=await fs.realpath(getEpisodesRoot()),folder=path.join(root,id),info=await fs.lstat(folder);
 if(!info.isDirectory()||info.isSymbolicLink()||path.relative(folder,await fs.realpath(folder))!=="")throw new Error("Episode folder is not an authorized local directory.");
 const meta=JSON.parse(await fs.readFile(await safeFile(folder,path.join(folder,"metadata.json")),"utf8")) as {id?:string};
 if(meta.id!==id)throw new Error("Episode metadata identity mismatch.");
 return folder;
}
export async function readSaved(root:string,episodeId:string,expected:string){
 return withLocalProjectSave(episodeId,async()=>{
  const f=await safeFile(root,path.join(root,"Session","draft-timeline.json"));
  const stat=await fs.stat(f);if(stat.size>32*1024*1024)throw new Error("Draft exceeds local review bound.");
  const draft=JSON.parse(await fs.readFile(f,"utf8")) as TimelineDraft;
  if(draft.episodeId!==episodeId||!draft.nonDestructive||!Number.isSafeInteger(draft.version)||draft.version<1||!Number.isSafeInteger(draft.durationMs)||draft.durationMs<=0||draftIdentity(draft)!==expected)throw new Error("Save the current Review draft and reopen this proposal. Saved content changed.");
  return draft;
 });
}
export async function hashAsset(folder:string,asset:ReviewMediaAsset,offset:number,signal:AbortSignal,inventoryFolder=folder):Promise<StudioAsset>{
 if(asset.status!=="ready"||!asset.filePath||!asset.sourceVersion||!safeId(asset.id)||asset.originalFilePath)throw new Error("Original local recording required; imported/transcoded or cloud-only sources need separate acceptance.");
 // The configured root may have a Windows short-name or junction alias.
 // Map ONLY the lexical relative path beneath the same canonical inventory root.
 if(path.relative(folder,await fs.realpath(inventoryFolder))!=="")throw new Error("Inventory root changed.");
 const lexicalRoot=path.resolve(inventoryFolder),lexicalFile=path.resolve(asset.filePath);
 if(!child(lexicalRoot,lexicalFile))throw new Error("File is outside the authorized episode.");
 const file=await safeFile(folder,path.join(folder,path.relative(lexicalRoot,lexicalFile)));
 const first=await fs.stat(file);
 if(!first.size||asset.sizeBytes!==first.size||asset.sourceVersion!==[first.size,first.mtimeMs,first.ctimeMs].join(":"))throw new Error("Local source changed; reload Review.");
 const handle=await fs.open(file,"r");
 try{
  const start=await handle.stat();if(identity(start)!==identity(first))throw new Error("Source changed while opening.");
  const hash=createHash("sha256"),buffer=Buffer.allocUnsafe(1024*1024);
  let read=0;
  while(read<start.size){idle(signal);const n=Math.min(buffer.length,start.size-read),r=await handle.read(buffer,0,n,read);if(r.bytesRead!==n)throw new Error("Source changed during hashing.");hash.update(buffer.subarray(0,n));read+=n;}
  idle(signal);
  if(identity(await handle.stat())!==identity(start)||identity(await fs.stat(await safeFile(folder,file)))!==identity(start))throw new Error("Source changed during hashing.");
  return {asset_id:asset.id,kind:asset.kind==="audio"?"audio":"video",sha256:hash.digest("hex"),bytes:start.size,source_revision:asset.sourceVersion,clock:{offset_ticks:offset*90,numerator:1,denominator:1},availability:"verified-local"};
 }finally{await handle.close();}
}
type Pending={review:LocalPlanReview;expected:string;allowQuantization:boolean};
function validateCanonical(plan:LocalPlanReview["plan"],draft:StudioDraft,timing:LocalPlanReview["timing"],allowQuantization:boolean){
 const check=validateStudioExecutorPlan(plan,draft,{profile:"studio-v26",quantization_reviewed:allowQuantization});
 if(check.execution_authorized!==false||stableJson(check.timing)!==stableJson(timing)||stableJson(check.effective_production)!==stableJson(plan.effective_production))throw Error("Local plan differs from the canonical executor profile.");
}
export class LocalStudio26Session {
 private associations?:{episodeId:string;mappings:StudioDraft["mappings"]};
 private pending?:Pending;
 private approved?:LocalPlanAuthorization;
 private receipt?:LocalPlanReceipt;
 constructor(private readonly contents:WebContents,private readonly inventory:()=>ReviewMediaInventory|undefined,private readonly signal:AbortSignal){}
 resetScope(){this.clear();this.associations=undefined;}
 clear(){this.pending=undefined;this.approved=undefined;this.receipt=undefined;}
 snapshot(){return {localReview:this.pending?.review,localAuthorization:this.approved,localReceipt:this.receipt};}
 private async attest(episodeId:string,expected:string){
  idle(this.signal);
  if(typeof expected!=="string"||expected.length>16*1024*1024)throw new Error("Invalid local draft identity.");
  const media=this.inventory();
  if(!media||media.episodeId!==episodeId||!media.hasPlayableProgram)throw new Error("Open this episode in Review to register its local sources.");
  const folder=await episodeRoot(episodeId);
  if(path.relative(folder,await fs.realpath(media.episodeFolder))!=="")throw new Error("Review inventory does not belong to the selected episode.");
  // An imported original can have a different timebase from its editor copy. Hold the entire
  // imported-source path until the original-to-editor mapping is independently verified.
  const imported=path.join(folder,"Session","imported-media.json");
  try{await fs.lstat(imported);throw new Error("Imported recording plans are held until original/editor clock equivalence is verified.");}catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e;}
  const before=await readSaved(folder,episodeId,expected),catalog=[media.program,...media.cameras,...media.audio];
  const used=before.tracks.filter(t=>t.includedInProgram&&t.kind!=="markers");
  if(!used.length||!used.some(t=>t.kind==="program")||new Set(used.map(t=>t.sourceAssetId)).size!==used.length)throw new Error("Current tracks cannot be uniquely bound to original recordings.");
  const assets:StudioAsset[]=[];
  for(const track of used){const asset=catalog.find(a=>a.id===track.sourceAssetId);if(!asset||!Number.isSafeInteger(track.syncOffsetMs)||!asset.durationMs||!Number.isSafeInteger(asset.durationMs))throw new Error("Every included recording must have a ready source and confirmed timing.");assets.push(await hashAsset(folder,asset,track.syncOffsetMs,this.signal,media.episodeFolder));}
  await readSaved(folder,episodeId,expected);
  idle(this.signal);if(this.inventory()!==media)throw new Error("The episode inventory changed while verifying.");
  const source_revision=sha(stableJson(assets));
  const draft:StudioDraft={schema_version:"whataboutit.studio-draft.v1",episode_id:episodeId,source_revision,draft_revision:String(before.version),timebase:{numerator:1,denominator:90000},duration_ticks:before.durationMs*90,assets,mappings:this.associations?.episodeId===episodeId?structuredClone(this.associations.mappings):{speaker_cameras:{},speaker_microphones:{},wide_camera:null,provenance:"No inferred speaker or wide-camera assignments; explicit track selections only."},available_capabilities:[...LOCAL26_CAPABILITIES],recording_state:"idle",resources:{free_bytes:0,memory_bytes:Math.max(0,Math.floor(os.freemem())),export_available:false}};
  validateDraft(draft);return {draft,before,media};
 }
 private checkCoverage(media:ReviewMediaInventory,plan:LocalPlanReview["plan"]){
  for(const op of plan.operations){if(op.kind!=="camera")continue;const a=media.cameras.find(x=>x.id===op.asset_id);if(!a?.durationMs||op.end_ticks>a.durationMs*90)throw new Error("Selected camera does not cover the full requested interval.");}
 }
 async modelContext(episodeId:string,expected:string,question:string,range?:{startMs:number;endMs:number}){
  const {draft,before}=await this.attest(episodeId,expected);
  const context=buildLocalModelContext(before,draft,question,randomUUID(),range);
  const win=BrowserWindow.fromWebContents(this.contents);
  if(!win||win.isDestroyed())throw Error("Studio window unavailable.");
  const answer=await dialog.showMessageBox(win,{type:"question",title:"Share selected context with Studio AI",message:"Send this exact text and track metadata to the shared AI?",detail:"The service saves the conversation. Historical recall is excluded by default. No source files, paths or hashes are sent. This does not approve any edit or render.\n\n"+context.prompt,buttons:["Cancel","Send for suggestion"],defaultId:0,cancelId:0,noLink:true});
  if(answer.response!==1)throw Error("Context sharing cancelled.");
  const fresh=await this.attest(episodeId,expected);
  if(fresh.draft.source_revision!==draft.source_revision)throw Error("Sources changed before sharing. Prepare again.");
  return {context,sourceRevision:draft.source_revision};
 }
 async registrationContext(episodeId:string,expected:string,projectId:string,options:LocalContextOptions):Promise<LocalRegistration>{
  this.clear();if(!options||typeof options.shareTranscript!=="boolean"||typeof options.reviewSelectionAsCut!=="boolean")throw Error("Explicit context-sharing choices required.");
  this.associations={episodeId,mappings:structuredClone(options.mappings)};
  const {draft,before}=await this.attest(episodeId,expected),folder=await episodeRoot(episodeId);
  const metadata=JSON.parse(await fs.readFile(await safeFile(folder,path.join(folder,"metadata.json")),"utf8")) as {id?:string;title?:string;createdAt?:string};
  if(metadata.id!==episodeId||typeof metadata.title!=="string"||!metadata.title.trim()||!metadata.createdAt||!Number.isFinite(Date.parse(metadata.createdAt)))throw Error("Recording title/date metadata is unavailable. No context shared.");
  const sections:LocalRegistration["sections"]=[];let characters=0;
  const selection=before.selection,range=selection?.endTimestampMs!==undefined&&selection.endTimestampMs>selection.timestampMs?{a:selection.timestampMs,b:selection.endTimestampMs}:undefined;
  if(options.shareTranscript)for(const c of [...before.captions].sort((a,b)=>a.startMs-b.startMs)){
   if(range&&(c.startMs<range.a||c.endMs>range.b))continue;
   if(!Number.isSafeInteger(c.startMs)||!Number.isSafeInteger(c.endMs)||c.startMs<0||c.endMs<=c.startMs||c.endMs>before.durationMs||!c.text.trim()||c.text.length>4000)throw Error("Saved caption timing/text needs review before sharing.");
   if(sections.length>=60||characters+c.text.length>16000)break;
   sections.push({id:"caption-"+(sections.length+1),start_ticks:c.startMs*90,end_ticks:c.endMs*90,text:c.text});characters+=c.text.length;
  }
  const gains:Record<string,number>={},brightness:Record<string,number>={};
  for(const t of before.tracks){if(!t.sourceAssetId||!draft.assets.some(a=>a.asset_id===t.sourceAssetId))continue;if(t.kind==="microphone"&&!t.muted&&!t.solo&&t.volume>=50&&t.volume<=200)gains[t.sourceAssetId]=t.volume/100;if(t.kind==="camera"&&Math.abs(t.brightness)<=10)brightness[t.sourceAssetId]=t.brightness/100;}
  const body:LocalRegistration={schema_version:"whataboutit.local-episode.v1",idempotency_key:"pending",project_id:projectId,client_episode_id:episodeId,title:metadata.title.slice(0,160),recorded_at:metadata.createdAt,expected_revision:0,consent:{metadata:true,transcript:options.shareTranscript},clock_id:"source-master",draft:{...draft,resources:{free_bytes:0,memory_bytes:0,export_available:false}},sections,reviewed_cut_ranges:options.reviewSelectionAsCut&&range?[{id:"owner-reviewed-selection",start_ticks:range.a*90,end_ticks:range.b*90}]:[],timeline_state:{microphone_gains:gains,camera_brightness:brightness}};
  if(options.reviewSelectionAsCut&&!range)throw Error("Select an exact source interval in Review before marking a reviewed cut.");
  const text=JSON.stringify(body);if(text.length>46000||/(?:\/Users\/|\/Volumes\/|file:\/\/|[A-Za-z]:\\|Bearer\s|-----BEGIN)/i.test(text))throw Error("Context contains private paths/credentials or exceeds its safe bound. Nothing shared.");
  const win=BrowserWindow.fromWebContents(this.contents);if(!win||win.isDestroyed())throw Error("Studio window unavailable.");
  const answer=await dialog.showMessageBox(win,{type:"question",title:"Share local episode evidence",message:"Share this bounded episode snapshot with the private AI?",detail:"Original recordings stay on this computer. Shared metadata includes title/date, source hashes, confirmed roles, draft revision and the exact captions below. The service stores/indexes consented evidence until revoked or deleted. This grants no edit, upload or render authority. Missing audio/visual observations stay unknown.\n\n"+JSON.stringify(body,null,2),buttons:["Cancel","Share this snapshot"],defaultId:0,cancelId:0,noLink:true});
  if(answer.response!==1)throw Error("Local context sharing cancelled.");
  await this.assertRegistered(episodeId,expected,draft.source_revision);return body;
 }
 async assertRegistered(episodeId:string,expected:string,sourceRevision:string){const {draft}=await this.attest(episodeId,expected);if(draft.source_revision!==sourceRevision)throw Error("Registered sources changed; share a fresh snapshot.");return draft;}
 async prepareCanonical(episodeId:string,expected:string,proposal:unknown,binding:{owner:string;project_id:string;local_episode_id:string;context_revision:number;source_revision:string}){
  this.clear();const {draft,before,media}=await this.attest(episodeId,expected);
  const verified=await validateLocalProposal(proposal,{...binding,draft});
  const result=makeStudioPlan(draft,verified.plan.operations,false);
  if(stableJson(result.plan)!==stableJson(verified.plan))throw Error("Canonical proposal does not match the exact native operation adapter.");
  validateCanonical(result.plan,draft,result.timing,false);this.checkCoverage(media,result.plan);applyStudioPlan(before,draft,result.plan,false);
  const review:LocalPlanReview={id:randomUUID(),plan_hash:sha(canonicalPlanJson(result.plan)),draft,plan:result.plan,timing:result.timing,execution_authorized:false,expires_at:Date.now()+15*60*1000,owner_scope:binding.owner};
  this.pending={review,expected,allowQuantization:false};return review;
 }
 async prepareModelResult(episodeId:string,expected:string,sourceRevision:string,context:LocalModelContext,response:string,owner:string){
  const ops=parseLocalModelSuggestion(response,context);
  await this.prepare(episodeId,expected,ops,false,owner);
  if(this.pending?.review.draft.source_revision!==sourceRevision){this.clear();throw Error("Local source changed while the assistant was reasoning.");}
 }
 async prepare(episodeId:string,expected:string,operations:unknown,allowQuantization:boolean,owner:string){
  this.clear();
  const {draft,before,media}=await this.attest(episodeId,expected);
  const result=makeStudioPlan(draft,operations,allowQuantization);
  validateCanonical(result.plan,draft,result.timing,allowQuantization);
  this.checkCoverage(media,result.plan);applyStudioPlan(before,draft,result.plan,allowQuantization);
  const review:LocalPlanReview={id:randomUUID(),plan_hash:sha(canonicalPlanJson(result.plan)),draft,plan:result.plan,timing:result.timing,execution_authorized:false,expires_at:Date.now()+15*60*1000,owner_scope:owner};
  this.pending={review,expected,allowQuantization};
 }
 async approve(id:string,hash:string,owner:string){
  const p=this.pending;
  if(!p||p.review.id!==id||p.review.plan_hash!==hash||p.review.owner_scope!==owner||p.review.expires_at<=Date.now())throw new Error("Plan is stale, changed or not owned by the current session. Prepare again.");
  idle(this.signal);
  const window=BrowserWindow.fromWebContents(this.contents);
  if(!window||window.isDestroyed())throw new Error("Owner Studio window unavailable.");
  const detail=p.review.plan.operations.map(op=>op.kind+" "+op.start_ticks+"–"+op.end_ticks+" ticks "+("asset_id" in op?" · "+op.asset_id:"")+("gain" in op?" · gain "+op.gain+"×":"")+("brightness" in op?" · brightness "+op.brightness:"")+("text" in op?" · caption: "+op.text:"")+("layout" in op?" · "+op.layout:"")+": "+op.reason).join("\n")+"\n"+p.review.timing.filter(t=>t.rounding_error_ticks).map(t=>t.source_ticks+" ticks → "+t.milliseconds+" ms ("+t.rounding_error_ticks+" ticks)").join("\n");
  const answer=await dialog.showMessageBox(window,{type:"question",title:"Approve local editing proposal",message:"Apply the exact reviewed draft changes?",detail:detail+"\n\nPlan SHA-256: "+hash+"\nOriginal files remain unchanged. Existing Save and Undo are used.",buttons:["Cancel","Approve draft changes"],defaultId:0,cancelId:0,noLink:true});
  if(answer.response!==1)throw new Error("Approval cancelled. Nothing changed.");
  const {draft,before,media}=await this.attest(p.review.draft.episode_id,p.expected);
  if(p.review.expires_at<=Date.now()||draft.source_revision!==p.review.draft.source_revision||draft.draft_revision!==p.review.draft.draft_revision||stableJson(draft.assets)!==stableJson(p.review.draft.assets))throw new Error("Original hashes or draft changed after review.");
  const normalized=makeStudioPlan(draft,p.review.plan.operations,p.allowQuantization);
  validateCanonical(normalized.plan,draft,normalized.timing,p.allowQuantization);
  if(sha(canonicalPlanJson(normalized.plan))!==hash)throw new Error("Normalized proposal no longer matches approved hash.");
  this.checkCoverage(media,normalized.plan);
  const at=new Date().toISOString(),next=applyStudioPlan(before,draft,normalized.plan,p.allowQuantization,at);
  const undo=next.history.at(-1)?.id;if(!undo)throw new Error("Undo receipt missing.");
  // This is a one-use handoff, NOT proof that the existing save queue has persisted a draft.
  this.approved={review:p.review,approved_at:at,expected_identity:p.expected,after_identity:draftIdentity(next),undo_reference:undo};
  this.pending=undefined;
 }
 async confirmSaved(hash:string,owner:string){
  const a=this.approved;
  if(!a||a.review.plan_hash!==hash||a.review.owner_scope!==owner)throw new Error("No matching approved local draft handoff.");
  idle(this.signal);
  const {draft:checked,before:saved}=await this.attest(a.review.draft.episode_id,a.after_identity);
  if(checked.source_revision!==a.review.draft.source_revision||stableJson(checked.assets)!==stableJson(a.review.draft.assets))throw Error("Original sources changed after approval; saved receipt withheld.");
  if(saved.version!==Number(a.review.draft.draft_revision)+1)throw new Error("Saved revision differs from the approved plan.");
  idle(this.signal);
  const receipt:LocalPlanReceipt={plan_hash:hash,episode_id:a.review.draft.episode_id,source_revision:a.review.draft.source_revision,before_revision:a.review.draft.draft_revision,after_revision:String(saved.version),applied_operations:a.review.plan.operations,asset_hash_checks:a.review.draft.assets.map(x=>({asset_id:x.asset_id,sha256:x.sha256,verified:true})),undo_reference:localUndoReference(a.undo_reference),timing:a.review.timing,quality_status:"EDITORIAL_REVIEW_REQUIRED",executor:"local-studio",owner_approved:false,save_status:"SAVED"};
  const canonical=await validateStudioExecutionReceipt(receipt,a.review);
  if(canonical.persistence_verified_by_client!==true||canonical.cloud_execution_authorized!==false)throw Error("Canonical saved receipt verification failed.");
  idle(this.signal);this.receipt=receipt;this.approved=undefined;
 }
}
