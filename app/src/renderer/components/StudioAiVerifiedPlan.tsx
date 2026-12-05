import type {LocalEpisodeAck,SharedCapability} from "../../shared/studio-ai-local-context";
import type {StudioDraft} from "../../shared/studio-ai-v26-types";
import {useEffect,useRef,useState} from "react";
import type {StudioAiCommand,StudioAiSnapshot} from "../../shared/studio-ai";
import type {LocalPlanReceipt,LocalPlanReview} from "../../shared/studio-ai-v26-types";
import {draftIdentity} from "../../shared/studio-ai-v26";
import {parseVerifiedLocalRequest} from "../../shared/studio-ai-v26-request";
import type {LocalToolsProps} from "./StudioAiLocalTools";
type Invoke=(command:StudioAiCommand)=>Promise<StudioAiSnapshot|undefined>;
const clock=(ticks:number)=>{const s=ticks/90000;return Math.floor(s/60)+":"+String((s%60).toFixed(3)).padStart(6,"0");};
export function StudioAiVerifiedPlan({tools,invoke,signedIn,initialRequest=""}:{tools:LocalToolsProps;invoke?:Invoke;signedIn:boolean;initialRequest?:string}){
 const [request,setRequest]=useState(initialRequest),[advanced,setAdvanced]=useState(""),[quantize,setQuantize]=useState(false),[review,setReview]=useState<LocalPlanReview>(),[receipt,setReceipt]=useState<LocalPlanReceipt>(),[busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[modelPending,setModelPending]=useState(false);
 const [localEpisode,setLocalEpisode]=useState<LocalEpisodeAck>(),[answer,setAnswer]=useState(""),[shareTranscript,setShareTranscript]=useState(false),[reviewCut,setReviewCut]=useState(false),[roles,setRoles]=useState<Record<string,string>>({}),[capabilities,setCapabilities]=useState<SharedCapability[]>([]);
 const epoch=useRef(0),running=useRef(false),expected=useRef<string|undefined>(undefined);
 const draft=tools.draft,media=tools.media;
 const ready=!!invoke&&signedIn&&!!tools.onApplyVerified&&!!draft?.episodeId&&draft.episodeId===tools.episode?.id&&media?.episodeId===draft.episodeId&&!tools.loading&&!tools.disabled&&tools.saved===true&&!draft.hasUnsavedChanges;
 const stale=!!review&&(!ready||String(draft?.version)!==review.draft.draft_revision||review.expires_at<=Date.now()||!draft||draftIdentity(draft)!==expected.current);
 useEffect(()=>{epoch.current++;setRequest(initialRequest);setAdvanced("");setQuantize(false);setReview(undefined);setReceipt(undefined);setNotice("");setBusy(false);setLocalEpisode(undefined);setAnswer("");setRoles({});setShareTranscript(false);setReviewCut(false);expected.current=undefined;},[tools.episode?.id]);
 useEffect(()=>()=>{epoch.current++;},[]);
 useEffect(()=>{if(!signedIn||!invoke){setModelPending(false);return;}const g=epoch.current;void invoke({type:"status"}).then(s=>{if(g===epoch.current){setModelPending(!!s?.localModelPending);setCapabilities(s?.sharedCapabilities??[]);if(s?.localEpisode?.draft_revision===String(draft?.version)){setLocalEpisode(s.localEpisode);setAnswer(s.localAnswer??"");if(s.localReview){setReview(s.localReview);expected.current=draft?draftIdentity(draft):undefined;}}}}).catch(()=>undefined);},[signedIn,tools.episode?.id]);
 async function run(action:(g:number)=>Promise<void>){if(running.current||!invoke)return;running.current=true;setBusy(true);setNotice("");const g=epoch.current;try{await action(g);}catch(e){if(g===epoch.current)setNotice(e instanceof Error?e.message:"Verified local operation unavailable.");}finally{running.current=false;if(g===epoch.current)setBusy(false);}}
 function register(){if(!ready||!draft||!invoke)return;void run(async g=>{
  const maps:StudioDraft["mappings"]={speaker_cameras:{},speaker_microphones:{},wide_camera:roles.wide||null,provenance:"Explicitly reviewed associations in the post-recording AI panel; no inference from camera numbers."};
  for(const speaker of ["Morgan","Guest"]){if(roles[speaker+"-camera"])maps.speaker_cameras[speaker]=roles[speaker+"-camera"];if(roles[speaker+"-mic"])maps.speaker_microphones[speaker]=roles[speaker+"-mic"];}
  const identity=draftIdentity(draft);setReview(undefined);expected.current=identity;
  const result=await invoke({type:"local-episode-register",episodeId:draft.episodeId!,expectedIdentity:identity,options:{shareTranscript,reviewSelectionAsCut:reviewCut,mappings:maps}});
  if(g!==epoch.current)return;if(!result||result.error||!result.localEpisode)throw Error(result?.error??"Registration acknowledgement unavailable.");setLocalEpisode(result.localEpisode);setAnswer(result.localAnswer??"");setCapabilities(result.sharedCapabilities??[]);setNotice(result.notice);
 });}
 function removeContext(action:"delete"|"revoke"){if(!invoke||!localEpisode||!window.confirm((action==="delete"?"Delete":"Revoke")+" shared episode evidence and derived AI context? Local recordings and drafts remain unchanged. This registration cannot be revived."))return;void run(async g=>{const r=await invoke({type:"local-episode-remove",action});if(g!==epoch.current)return;if(r?.error)throw Error(r.error);setLocalEpisode(undefined);setReview(undefined);setAnswer(r?.localAnswer??"");setNotice(r?.notice??"");});}
 function prepare(){
  if(!ready||!draft||!media||!invoke||modelPending)return;
  void run(async g=>{
   const ops=advanced.trim()?JSON.parse(advanced):parseVerifiedLocalRequest(request,draft,media);
   if(!Array.isArray(ops))throw new Error("Advanced input must be an array of exact operations for this local episode.");
   const identity=draftIdentity(draft);setReview(undefined);setReceipt(undefined);expected.current=identity;
   setNotice("Checking saved draft and hashing local originals. No media is uploaded.");
   const result=await invoke({type:"local-plan-prepare",episodeId:draft.episodeId!,expectedIdentity:identity,operations:ops,allowQuantization:quantize});
   if(g!==epoch.current)return;
   if(!result||result.error||!result.localReview||result.localReview.draft.episode_id!==draft.episodeId||result.localReview.draft.draft_revision!==String(draft.version))throw new Error(result?.error??"Exact local proposal not returned.");
   setReview(result.localReview);setNotice("Review the exact operation values and source timing. No changes made.");
  });
 }
 function model(action:"start"|"poll"|"discard"){
  if(!invoke||!signedIn)return;
  if(action==="start"&&(!ready||!draft||!request.trim()||modelPending))return;
  void run(async g=>{
   const identity=draft?draftIdentity(draft):undefined;
   if(action==="start"){setReview(undefined);setReceipt(undefined);setAnswer("");expected.current=identity;setNotice("Verifying originals and preparing the exact context-sharing review.");}
   const sel=draft?.selection;
   const result=action==="start"&&draft&&identity?localEpisode?await invoke({type:"local-episode-send",episodeId:draft.episodeId!,expectedIdentity:identity,question:request.trim()}):await invoke({type:"local-model-start",episodeId:draft.episodeId!,expectedIdentity:identity,question:request.trim(),...(sel?.endTimestampMs!==undefined&&sel.endTimestampMs>sel.timestampMs?{range:{startMs:sel.timestampMs,endMs:sel.endTimestampMs}}:{})}):await invoke({type:action==="discard"?"local-model-discard":"local-model-poll"});
   if(g!==epoch.current)return;
   if(!result)throw Error("No assistant status returned. Check the pending suggestion.");
   setModelPending(!!result.localModelPending);
   if(result.error)throw Error(result.error);
   if(action==="discard"){setReview(undefined);expected.current=undefined;setNotice(result.notice);return;}
   if(result.localModelPending){setNotice(result.notice);return;}
   const plan=result.localReview;
   if(!plan&&result.localAnswer){setAnswer(result.localAnswer);setNotice(result.notice);return;}
   if(!plan||!draft||plan.draft.episode_id!==draft.episodeId||plan.draft.draft_revision!==String(draft.version))throw Error("Suggestion does not match this open draft.");
   // Native approval independently reattests the expected draft and exact original hashes.
   expected.current=identity;setReview(plan);setAnswer(result.localAnswer??"");setNotice(result.notice);
  });
 }
 function approve(){if(!review||stale||!invoke||!tools.onApplyVerified)return;const plan=review;
  void run(async g=>{
   setNotice("Waiting for explicit approval and independent source recheck.");
   const result=await invoke({type:"local-plan-approve",id:plan.id,hash:plan.plan_hash});
   if(g!==epoch.current)return;
   const a=result?.localAuthorization;
   if(!result||result.error||!a||a.review.id!==plan.id||a.review.plan_hash!==plan.plan_hash)throw new Error(result?.error??"No verified apply authorization returned.");
   const applied=tools.onApplyVerified!(a);setReceipt(applied);setReview(undefined);setNotice("Applied to the editable draft through the existing save queue. Review or Undo before export.");
  });
 }
 function confirmSaved(){if(!receipt||!invoke||!tools.saved||String(draft?.version)!==receipt.after_revision)return;const hash=receipt.plan_hash;void run(async g=>{const result=await invoke({type:"local-plan-confirm-save",hash});if(g!==epoch.current)return;if(!result||result.error||result.localReceipt?.plan_hash!==hash||result.localReceipt.save_status!=="SAVED")throw new Error(result?.error??"Exact saved receipt not returned.");setReceipt(result.localReceipt);setNotice("Existing local draft readback matches the exact approved revision.");});}
 function discard(){setReview(undefined);expected.current=undefined;void run(async()=>{await invoke?.({type:"local-plan-clear"});});}
 return <section className="studio-ai-local-chat" aria-label="Verified local editing">
 <p className="studio-ai-subtle">Verified draft editing · no cloud media upload. Explicit source times or a unique quoted saved caption; combine reviewed edits. Recording and export settings are unchanged.</p>
 {!signedIn&&<p>Connect to the private AI workspace before reviewing a shared plan. Existing offline editing remains available.</p>}
 {!ready&&signedIn&&<p role="status">{tools.disabled?"Finish recording first.":tools.loading?"Loading current local sources.":tools.saveFailed?"The draft save failed. Use Save in Review before verifying edits.":!tools.saved||draft?.hasUnsavedChanges?"Save the current draft in Review before verifying edits.":"Open the completed local episode in Review. Cloud-only and imported originals are held."}</p>}
 {signedIn&&tools.onSaveDraft&&!tools.disabled&&!tools.loading&&draft?.episodeId===tools.episode?.id&&<button type="button" disabled={busy} onClick={()=>void run(async()=>{await tools.onSaveDraft!();setNotice("Draft save completed; prepare your edits again.");})}>Save current draft</button>}
 <details><summary>Shared understanding of this Review episode</summary>
 <p>Share only reviewed metadata and optional saved captions. Original recordings stay on this computer. The native confirmation shows the exact snapshot.</p>
 <label className="studio-ai-checkbox"><input type="checkbox" checked={shareTranscript} disabled={busy||modelPending} onChange={e=>setShareTranscript(e.target.checked)}/>Share saved captions (selected complete cues when a range is selected; at most 60 cues / 16,000 characters)</label>
 <label className="studio-ai-checkbox"><input type="checkbox" checked={reviewCut} disabled={busy||modelPending} onChange={e=>setReviewCut(e.target.checked)}/>Allow proposals for the exact selected source range as a reviewed cut; applying still requires approval</label>
 <details><summary>Confirm who is on each camera and microphone</summary><p>Leave unknown roles unassigned. The AI cannot establish speaking or reactions from camera numbers.</p>
 {(["Morgan","Guest"] as const).flatMap(speaker=>(["camera","mic"] as const).map(kind=><label key={speaker+kind}>{speaker} {kind==="mic"?"microphone":"camera"}<select value={roles[speaker+"-"+kind]??""} disabled={busy||modelPending} onChange={e=>setRoles(v=>({...v,[speaker+"-"+kind]:e.target.value}))}><option value="">Unassigned</option>{draft?.tracks.filter(t=>t.includedInProgram&&t.kind===(kind==="mic"?"microphone":"camera")&&t.sourceAssetId).map(t=><option key={t.id} value={t.sourceAssetId}>{t.label}</option>)}</select></label>))}
 <label>Two-person wide camera<select value={roles.wide??""} disabled={busy||modelPending} onChange={e=>setRoles(v=>({...v,wide:e.target.value}))}><option value="">Unassigned</option>{draft?.tracks.filter(t=>t.includedInProgram&&t.kind==="camera"&&t.sourceAssetId).map(t=><option key={t.id} value={t.sourceAssetId}>{t.label}</option>)}</select></label></details>
 <button type="button" disabled={!ready||busy||modelPending} onClick={register}>{localEpisode?"Review and update shared snapshot":"Review and share episode context"}</button>
 {localEpisode&&<><p>Shared transcript coverage: {(localEpisode.coverage.covered_ticks/90000).toFixed(1)} of {(localEpisode.coverage.duration_ticks/90000).toFixed(1)} seconds. {localEpisode.draft_revision!==String(draft?.version)?"The draft changed. Share a new snapshot before asking for edits.":"Questions and proposals use this episode."}</p><button type="button" disabled={busy||modelPending} onClick={()=>removeContext("revoke")}>Revoke shared context</button><button type="button" disabled={busy||modelPending} onClick={()=>removeContext("delete")}>Delete shared context</button></>}
 </details>
 <details><summary>Available editing capabilities</summary><p>Verified native proposals support reviewed cuts, camera intervals, caption text, microphone gain and brightness. Existing local manual styles and audio controls remain available in Review. Natural HD, color matching and advanced audio models have no automatic native adapter here. Face and voice alteration are prohibited by the shared profiles. Neural upscaling, stabilization, automatic reactions and professional stacking remain unaccepted or experimental.</p><p>Media execution is paused. No AI render or new media analysis is started by this panel.</p>{capabilities.length>0?<ul>{capabilities.map(c=><li key={c.id}>{c.id.replace("whataboutit.","")} · cloud · {c.available?"currently available":c.enabled?"currently held":"disabled"} · {c.status}</li>)}</ul>:<p>Connect and share or refresh to read current server capabilities.</p>}</details>
 <form className="studio-ai-memory-form" onSubmit={e=>{e.preventDefault();prepare();}}>
 <label>Local edit request<textarea rows={2} maxLength={1000} value={request} disabled={busy} onChange={e=>{setRequest(e.target.value);setReview(undefined);}} placeholder="Cut 01:20 to 01:23"/></label>
 <small>Try “remove “exact words”” or “set guest mic gain to 1.2 and set camera two brightness to 0.05”. Separate edits with a semicolon or and.</small>
 <details><summary>Advanced source operations</summary><p>Only enter reviewed operation arrays for this local source. A cloud plan is not automatically mapped to these files.</p><textarea aria-label="Exact local operations JSON" rows={4} maxLength={32000} value={advanced} disabled={busy} onChange={e=>{setAdvanced(e.target.value);setReview(undefined);}} placeholder='[{"kind":"cut","start_ticks":90000,"end_ticks":180000,"reason":"Reviewed pause","evidence_reference":"reviewed"}]'/><label className="studio-ai-checkbox"><input type="checkbox" checked={quantize} disabled={busy} onChange={e=>{setQuantize(e.target.checked);setReview(undefined);}}/>Allow explicitly reviewed nearest-millisecond rounding</label></details>
 <button className="studio-ai-primary" disabled={busy||!ready||modelPending||!request.trim()&&!advanced.trim()}>Verify exact instructions</button>
 <button type="button" disabled={busy||!ready||modelPending||!request.trim()||request.length>800} onClick={()=>model("start")}>{localEpisode?"Ask about this episode or propose edits":"Ask shared AI from selected text"}</button>
 <small>For broader requests, the shared AI can suggest supported changes from the selected caption range or named track metadata. Review the exact shared text first; no recording upload or automatic edit.</small>
 {modelPending&&<div role="status"><p>Shared AI suggestion pending. You may check status without submitting another request.</p><button type="button" disabled={busy} onClick={()=>model("poll")}>Check suggestion status</button><button type="button" disabled={busy} onClick={()=>model("discard")}>Discard suggestion</button></div>}
 </form>
 {answer&&<p className="studio-ai-card" role="status">{answer}</p>}
 {review&&<section className="studio-ai-card"><strong>Exact local proposal</strong><small>{review.draft.assets.length} originals hashed · revision {review.draft.draft_revision}</small>
 {review.plan.operations.map((op,i)=><article key={i} className="studio-ai-highlight"><strong>{op.kind} · {clock(op.start_ticks)}–{clock(op.end_ticks)}</strong><p>{op.reason}</p>{"asset_id" in op&&<small>Track: {op.asset_id}</small>}{"gain" in op&&<p>Gain {op.gain}× (volume {op.gain*100}%)</p>}{"brightness" in op&&<p>Brightness {op.brightness} ({Math.round(op.brightness*100)} editor units)</p>}{"layout" in op&&<small>{op.layout}</small>}{"text" in op&&<p>Caption: {op.text}</p>}</article>)}
 {review.timing.some(t=>t.rounding_error_ticks!==0)&&<details open><summary>Timing conversion requires review</summary>{review.timing.filter(t=>t.rounding_error_ticks!==0).map((t,i)=><p key={i}>{t.source_ticks} ticks → {t.milliseconds} ms ({t.rounding_error_ticks} ticks)</p>)}</details>}
 <details><summary>Exact plan hash and source receipts</summary><code>{review.plan_hash}</code>{review.draft.assets.map(a=><p key={a.asset_id}>{a.asset_id} · {a.bytes.toLocaleString()} bytes · <code>{a.sha256}</code></p>)}<p>Fixed normalized shared metadata; only listed local operations are applied. Existing export profile is not altered.</p></details>
 {stale&&<p>Draft changed or approval expired. Verify a fresh plan.</p>}
 <div className="studio-ai-inline"><button type="button" className="studio-ai-primary" disabled={busy||stale} onClick={approve}>Approve exact edits</button><button type="button" disabled={busy} onClick={discard}>Discard</button></div></section>}
 {receipt&&<section className="studio-ai-card"><strong>Local edit receipt</strong><small>Draft {receipt.before_revision} → {receipt.after_revision}</small><p>Save queue: {receipt.save_status==="SAVED"?"Exact saved draft verified":tools.saved&&String(draft?.version)===receipt.after_revision?"Studio reports saved; verify receipt":"Queued / pending review"}. Originals were verified. This is not a rendered or owner-approved production result.</p><details><summary>Receipt details</summary><code>{receipt.plan_hash}</code><p>Session Undo: {receipt.undo_reference}</p><p>Verified original hashes: {receipt.asset_hash_checks.length}</p></details>{receipt.save_status!=="SAVED"&&<button type="button" disabled={busy||!tools.saved||String(draft?.version)!==receipt.after_revision} onClick={confirmSaved}>Verify saved receipt</button>}{tools.onUndoDraft&&draft?.version===Number(receipt.after_revision)&&<button type="button" disabled={busy||tools.disabled} onClick={()=>void run(async()=>{const revision=tools.onUndoDraft!(Number(receipt.after_revision));setReceipt(undefined);setReview(undefined);setNotice("Undo queued through existing Review history at revision "+revision+". Save before sharing another snapshot.");})}>Undo these edits</button>}<button type="button" onClick={tools.onReview}>Open Review</button></section>}
 {notice&&<p role="status">{notice}</p>}
 </section>;
}
