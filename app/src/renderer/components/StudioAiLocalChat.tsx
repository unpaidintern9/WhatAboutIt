import {useState,useRef,useEffect} from "react";
import type {LocalToolsProps} from "./StudioAiLocalTools";
import type {StudioAiCommand,StudioAiSnapshot} from "../../shared/studio-ai";
import {StudioAiVerifiedPlan} from "./StudioAiVerifiedPlan";
import {StudioAiReelPanel} from "./StudioAiReelPanel";
import {planLocalRequest,localIdentity,type LocalProposal} from "../../shared/studio-ai-local-planner";
import type {ReviewMediaTreatmentPreview} from "../../shared/review-media";
import {editingDiagnostics} from "../../shared/studio-ai-diagnostics";
import {selectedTranscriptQuestion} from "../../shared/studio-ai-selected-context";
import { answerEditQuestion, editChoices, type EditQuestion } from "../../shared/studio-ai-edit-conversation";
type Line={role:"user"|"assistant";text:string};
export function StudioAiLocalChat({tools,invoke,directInvoke,signedIn=false,accountScope,onAskShared,showTools,initialReelRequest}:{tools:LocalToolsProps;invoke?:(command:StudioAiCommand)=>Promise<StudioAiSnapshot|undefined>;directInvoke?:(command:StudioAiCommand)=>Promise<StudioAiSnapshot|undefined>;signedIn?:boolean;accountScope?:string;showTools?:boolean;onAskShared?:(text:string)=>void;initialReelRequest?:string}){
 const [verified,setVerified]=useState(false),[reels,setReels]=useState(!!initialReelRequest),[applied,setApplied]=useState<number>(),[reelPrompt,setReelPrompt]=useState(initialReelRequest??""),[diagnosticOutcome,setDiagnosticOutcome]=useState("idle"),[verifiedPrompt,setVerifiedPrompt]=useState("");
 const [message,setMessage]=useState(""),[lines,setLines]=useState<Line[]>([]),[proposal,setProposal]=useState<LocalProposal>(),[preview,setPreview]=useState<ReviewMediaTreatmentPreview>(),[busy,setBusy]=useState(false),[notice,setNotice]=useState("");
 const [modelRequest,setModelRequest]=useState("");
 const [question,setQuestion]=useState<EditQuestion>();
 const thread=useRef<HTMLDivElement>(null),epoch=useRef(0);
 const [more,setMore]=useState(false),[reelConversation,setReelConversation]=useState(true);
 const advanced=showTools??more;
 const draft=tools.draft,media=tools.media;
 const ready=!!draft&&!!media&&!!draft.episodeId&&draft.episodeId===tools.episode?.id&&media.episodeId===draft.episodeId&&media.hasPlayableProgram&&draft.durationMs>0&&!tools.loading&&!tools.disabled;
 const reason=tools.disabled?"Finish recording first.":tools.loading?"Loading the episode recordings…":!tools.episode?"Open a completed episode first.":!draft||!media||draft.episodeId!==tools.episode.id||media.episodeId!==draft.episodeId?"Open Review to load the current episode timeline and recordings.":!media.hasPlayableProgram?"Add a recording in Media setup or open a cloud episode to start editing.":draft.durationMs<=0?"This episode has no usable timeline duration.":"";
 const diagnosticReport=editingDiagnostics({appVersion:tools.appVersion,episodeId:tools.episode?.id,draft,media,loading:tools.loading,disabled:tools.disabled,saved:tools.saved,saveFailed:tools.saveFailed,signedIn,mode:reels?"reels":verified?"verified":"quick",outcome:diagnosticOutcome});
 const savedExact=applied!==undefined&&tools.saved===true&&draft?.version===applied&&!draft.hasUnsavedChanges;
 const stale=!!proposal&&(!ready||draft?.version!==proposal.draftVersion||draft.episodeId!==proposal.episodeId||!media||localIdentity(media)!==proposal.sourceIdentity);
 useEffect(()=>{epoch.current++;setModelRequest("");setQuestion(undefined);setMessage("");setLines([]);setApplied(undefined);setDiagnosticOutcome("idle");setVerifiedPrompt("");setReelPrompt(initialReelRequest??"");setReels(!!initialReelRequest);setProposal(undefined);setPreview(undefined);setNotice("");setBusy(false);},[tools.episode?.id,initialReelRequest]);
 useEffect(()=>{if(thread.current)thread.current.scrollTop=thread.current.scrollHeight;},[lines.length,proposal]);
 useEffect(()=>()=>{epoch.current++;},[]);
 function send(input=message) {
   const q=input.trim();
   if(!ready||!draft||!media||!q||busy)return;
   setModelRequest("");
   if(!question && !/^(?:please )?(?:cut|remove|delete)\b.*["“]/i.test(q) && /\b(?:make|create|generate|render|find|pick|pull|give|choose|turn|cut)\b.{0,160}\b(?:reels?|shorts?|(?:(?:short|social|vertical) )?clips?|highlights?|moments?)\b/i.test(q)){
     setReelConversation(true);setReelPrompt(q==="Find a reel"?"":q);setReels(true);setVerified(false);setMessage("");setProposal(undefined);setPreview(undefined);return;
   }
   const answer=answerEditQuestion(q,question,draft,media);
   const reply=answer.command ? planLocalRequest(answer.command,draft,media) : {message:answer.text ?? "",proposal:undefined};
   setQuestion(answer.question ?? (question?.step==="range" && answer.command && !reply.proposal ? question : undefined));
   if("needsModel" in reply && reply.needsModel && q.length<=800)setModelRequest(q);
   setDiagnosticOutcome(reply.proposal?"proposal-ready":"no-proposal");
   setLines(old=>reply.proposal ? [...old,{role:"user",text:q},...(answer.text?[{role:"assistant" as const,text:answer.text}]:[])] : [...old,{role:"user",text:q},{role:"assistant",text:reply.message}]);
   setProposal(reply.proposal);setPreview(undefined);setNotice("");setMessage("");
 }
 async function audition(){if(!proposal||stale||!tools.onPreviewProposal||busy)return;const g=epoch.current;setBusy(true);setNotice("");try{const result=await tools.onPreviewProposal(proposal);if(g===epoch.current)setPreview(result);}catch(e){if(g===epoch.current)setNotice(e instanceof Error?e.message:"Preview unavailable.");}finally{if(g===epoch.current)setBusy(false);}}
 function apply(){if(!proposal||stale||!tools.onApplyProposal||busy||!window.confirm("Apply these exact local draft edits? The existing save queue and Undo will be used."))return;try{const revision=tools.onApplyProposal(proposal);setApplied(revision);setDiagnosticOutcome("applied");setLines(old=>[...old,{role:"assistant",text:"Applied. You can review the edit or undo it."}]);setProposal(undefined);setPreview(undefined);setNotice("");}catch(e){setDiagnosticOutcome("apply-failed");setNotice(e instanceof Error?e.message:"The proposal could not be applied.");}}
 const previewable=proposal?.actions.some(a=>a.kind==="audio"||a.kind==="video"||a.kind==="picture-finish");
 return <section className="studio-ai-local-chat" aria-label="Local editing conversation">
 {(reels||verified)&&<button type="button" className="episode-chat-back" onClick={()=>{setReels(false);setVerified(false);}}>← Back to chat</button>}
 {showTools===undefined&&<button type="button" className="episode-chat-back" aria-expanded={more} onClick={()=>setMore(!more)}>Options</button>}
 {advanced&&tools.onApplyVerified&&<div className="studio-ai-inline"><button type="button" aria-pressed={verified&&!reels} disabled={busy} onClick={()=>{setVerifiedPrompt("");setReels(false);setVerified(x=>reels||!x);}}>{verified&&!reels?"Quick local edits":"Verified editing plan"}</button><button type="button" aria-pressed={reels} disabled={busy} onClick={()=>{setReelConversation(false);setReelPrompt("");setReels(x=>!x);setVerified(false);}}>{reels?"Back to local edits":"AI reels"}</button></div>}
 {reels?<StudioAiReelPanel conversation={reelConversation} accountScope={accountScope} key={tools.episode?.id??"no-episode"} tools={tools} invoke={invoke} directInvoke={directInvoke} signedIn={signedIn} initialRequest={reelPrompt}/>:verified?<StudioAiVerifiedPlan tools={tools} invoke={invoke} signedIn={signedIn} initialRequest={verifiedPrompt}/>:<>


 <div ref={thread} className="studio-ai-thread">{!lines.length&&<h3 className="episode-chat-question">What would you like to do?</h3>}{lines.map((l,i)=><article className={"studio-ai-message "+l.role} key={i}><strong>{l.role==="user"?"You":"Studio"}</strong><p>{l.text}</p></article>)}{ready && draft && media && !proposal && (!lines.length||question) && <div className="edit-replies" aria-label="Suggested replies">
   {(!question ? ["Find a reel","Cut a section","Improve quality"] : editChoices(question,draft,media)).map((choice,i)=><button type="button" key={choice+i} disabled={busy} onClick={()=>send(choice)}>{choice}</button>)}
   {question && <button type="button" onClick={()=>send("Start over")}>Start over</button>}
 </div>}{proposal&&<section className="studio-ai-card"><strong>{proposal.actions.length===1?"Suggested edit":"Suggested edits"}</strong>{proposal.labels.map((l,i)=><p key={i}>{l}</p>)}{stale&&<p>Draft or recording changed. Request a fresh proposal.</p>}{preview&& !stale&&(preview.kind==="audio"?<audio controls src={preview.playbackUrl}/>:<video controls src={preview.playbackUrl}/>)}<div className="studio-ai-inline">{proposal.actions.length===1&&proposal.actions[0].kind==="range-cut"&&tools.onPreviewPassage&&<button type="button" disabled={stale||busy} onClick={()=>{const cut=proposal.actions[0];if(cut.kind==="range-cut")tools.onPreviewPassage?.(cut.startMs,cut.endMs);}}>Play passage</button>}{previewable&&tools.onPreviewProposal&&<button type="button" disabled={stale||busy} onClick={()=>void audition()}>Preview change</button>}<button type="button" className="studio-ai-primary" disabled={stale||busy||!tools.onApplyProposal} onClick={apply}>Apply edits</button><button type="button" disabled={busy} onClick={()=>{setProposal(undefined);setPreview(undefined);}}>Discard</button></div></section>}</div>
 {modelRequest&&signedIn&&tools.onApplyVerified&&<button type="button" onClick={()=>{setVerifiedPrompt(modelRequest);setVerified(true);setReels(false);}}>Plan this with episode AI</button>}
 {notice&&<p role="status">{notice}</p>}{!ready&&<p role="status">{reason||"Local editing is not ready."}</p>}
 {!ready&&!tools.loading&&!tools.disabled&&window.studio?.openCloudEpisodeLibrary&&<button type="button" onClick={()=>void window.studio.openCloudEpisodeLibrary?.()}>Open cloud episodes</button>}
 {applied!==undefined&&<p role="status">{savedExact?"Edit saved.":tools.saveFailed?"Save failed. Use Review's Save control; the originals are unchanged.":draft&&draft.version>applied?"A later draft revision exists; review the current timeline.":"Draft revision "+applied+" applied; waiting for the existing save queue."}</p>}
 {applied!==undefined&&tools.onUndoDraft&&draft?.version===applied&&draft.history.length>0&&<button type="button" disabled={busy||!ready} onClick={()=>{try{const revision=tools.onUndoDraft!(applied);setApplied(undefined);setDiagnosticOutcome("undo-applied");setNotice("Undid the last AI edit; saving revision "+revision+".");}catch(e){setNotice(e instanceof Error?e.message:"Undo unavailable.");}}}>Undo last AI edit</button>}
 {advanced&&onAskShared&&<button type="button" disabled={!ready||busy||!message.trim()||!draft?.selection?.endTimestampMs} onClick={()=>{try{if(!draft)return;const text=selectedTranscriptQuestion(draft,message);if(!window.confirm("Prepare the selected caption text in a shared AI chat? You can review the exact text before sending. Sending shares the text with the backend and creates a saved conversation; historical recall is off by default. Original media stays local."))return;onAskShared(text);}catch(e){setNotice(e instanceof Error?e.message:"Select a captioned range first.");}}}>Ask shared AI about selected dialogue</button>}
 {advanced&&signedIn&&tools.onApplyVerified&&<button type="button" disabled={busy||!ready||!message.trim()||message.length>800} onClick={()=>{setVerifiedPrompt(message.trim());setVerified(true);setReels(false);}}>Ask AI to plan this edit</button>}
 <form className="studio-ai-composer" onSubmit={e=>{e.preventDefault();send();}}><textarea rows={1} aria-label="Local edit request" value={message} maxLength={4000} onChange={e=>setMessage(e.target.value)} placeholder={question ? "Type your answer…" : "Tell Studio what you want…"} onKeyDown={e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();send();}}}/><button type="submit" className="studio-ai-primary studio-ai-send" aria-label="Send edit request" disabled={!ready||busy||!message.trim()}>Send</button></form>
 </>}
 {advanced&&<details><summary>Editing support diagnostics</summary><small>Share this sanitized report with support. It excludes transcript text, file paths, episode IDs and credentials.</small><textarea aria-label="Sanitized editing diagnostics" readOnly rows={6} value={JSON.stringify(diagnosticReport,null,2)}/><button type="button" onClick={()=>{if(!navigator.clipboard){setNotice("Select and copy the report manually.");return;}void navigator.clipboard.writeText(JSON.stringify(diagnosticReport,null,2)).then(()=>setNotice("Diagnostics copied.")).catch(()=>setNotice("Select and copy the report manually."));}}>Copy report</button>{notice&&<small role="status">{notice}</small>}</details>}
 </section>;
}
