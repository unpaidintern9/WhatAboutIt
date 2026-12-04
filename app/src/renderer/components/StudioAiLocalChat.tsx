import {useState,useRef,useEffect} from "react";
import type {LocalToolsProps} from "./StudioAiLocalTools";
import type {StudioAiCommand,StudioAiSnapshot} from "../../shared/studio-ai";
import {StudioAiVerifiedPlan} from "./StudioAiVerifiedPlan";
import {StudioAiReelPanel} from "./StudioAiReelPanel";
import {planLocalRequest,localIdentity,type LocalProposal} from "../../shared/studio-ai-local-planner";
import type {ReviewMediaTreatmentPreview} from "../../shared/review-media";
type Line={role:"user"|"assistant";text:string};
export function StudioAiLocalChat({tools,invoke,directInvoke,signedIn=false}:{tools:LocalToolsProps;invoke?:(command:StudioAiCommand)=>Promise<StudioAiSnapshot|undefined>;directInvoke?:(command:StudioAiCommand)=>Promise<StudioAiSnapshot|undefined>;signedIn?:boolean}){
 const [verified,setVerified]=useState(false),[reels,setReels]=useState(false);
 const [message,setMessage]=useState(""),[lines,setLines]=useState<Line[]>([]),[proposal,setProposal]=useState<LocalProposal>(),[preview,setPreview]=useState<ReviewMediaTreatmentPreview>(),[busy,setBusy]=useState(false),[notice,setNotice]=useState("");
 const thread=useRef<HTMLDivElement>(null),epoch=useRef(0);
 const draft=tools.draft,media=tools.media;
 const ready=!!draft&&!!media&&draft.episodeId===tools.episode?.id&&media.episodeId===draft.episodeId&&!tools.loading&&!tools.disabled;
 const stale=!!proposal&&(!ready||draft?.version!==proposal.draftVersion||draft.episodeId!==proposal.episodeId||!media||localIdentity(media)!==proposal.sourceIdentity);
 useEffect(()=>{epoch.current++;setMessage("");setLines([]);setProposal(undefined);setPreview(undefined);setNotice("");setBusy(false);},[tools.episode?.id]);
 useEffect(()=>{if(thread.current)thread.current.scrollTop=thread.current.scrollHeight;},[lines.length,proposal]);
 useEffect(()=>()=>{epoch.current++;},[]);
 function send(){if(!ready||!draft||!media||!message.trim()||busy)return;const q=message.trim(),reply=planLocalRequest(q,draft,media);setLines(old=>[...old,{role:"user",text:q},{role:"assistant",text:reply.message}]);setProposal(reply.proposal);setPreview(undefined);setNotice("");setMessage("");}
 async function audition(){if(!proposal||stale||!tools.onPreviewProposal||busy)return;const g=epoch.current;setBusy(true);setNotice("");try{const result=await tools.onPreviewProposal(proposal);if(g===epoch.current)setPreview(result);}catch(e){if(g===epoch.current)setNotice(e instanceof Error?e.message:"Preview unavailable.");}finally{if(g===epoch.current)setBusy(false);}}
 function apply(){if(!proposal||stale||!tools.onApplyProposal||busy||!window.confirm("Apply these exact local draft edits? The existing save queue and Undo will be used."))return;try{tools.onApplyProposal(proposal);setLines(old=>[...old,{role:"assistant",text:"Applied to the editable draft. Review the changes or Undo in the episode editor."}]);setProposal(undefined);setPreview(undefined);setNotice("");}catch(e){setNotice(e instanceof Error?e.message:"The proposal could not be applied.");}}
 const previewable=proposal?.actions.some(a=>a.kind==="audio"||a.kind==="video");
 return <section className="studio-ai-local-chat" aria-label="Local editing conversation">
 {tools.onApplyVerified&&<div className="studio-ai-inline"><button type="button" aria-pressed={verified&&!reels} disabled={busy} onClick={()=>{setReels(false);setVerified(x=>reels||!x);}}>{verified&&!reels?"Quick local edits":"Verified editing plan"}</button><button type="button" aria-pressed={reels} disabled={busy} onClick={()=>{setReels(x=>!x);setVerified(false);}}>{reels?"Back to local edits":"AI reels"}</button></div>}
 {reels?<StudioAiReelPanel key={tools.episode?.id??"no-episode"} tools={tools} invoke={invoke} directInvoke={directInvoke} signedIn={signedIn}/>:verified?<StudioAiVerifiedPlan tools={tools} invoke={invoke} signedIn={signedIn}/>:<>
 <p className="studio-ai-subtle">Local mode · no upload or cloud inference. Supported commands use the existing editor.</p>
 <div ref={thread} className="studio-ai-thread">{!lines.length&&<p>Try “brighten camera two a little”, “clean up the guest mic”, or find an exact caption.</p>}{lines.map((l,i)=><article className={"studio-ai-message "+l.role} key={i}><strong>{l.role==="user"?"You":"Local editor"}</strong><p>{l.text}</p></article>)}{proposal&&<section className="studio-ai-card"><strong>Proposed edits</strong>{proposal.labels.map((l,i)=><p key={i}>{l}</p>)}{stale&&<p>Draft or recording changed. Request a fresh proposal.</p>}{preview&& !stale&&(preview.kind==="audio"?<audio controls src={preview.playbackUrl}/>:<video controls src={preview.playbackUrl}/>)}<div className="studio-ai-inline">{previewable&&tools.onPreviewProposal&&<button type="button" disabled={stale||busy} onClick={()=>void audition()}>Preview treatment</button>}<button type="button" className="studio-ai-primary" disabled={stale||busy||!tools.onApplyProposal} onClick={apply}>Apply edits</button><button type="button" disabled={busy} onClick={()=>{setProposal(undefined);setPreview(undefined);}}>Discard</button></div></section>}</div>
 {notice&&<p role="status">{notice}</p>}{!ready&&<p className="studio-ai-subtle">Open a completed local episode using Local files.</p>}
 <form className="studio-ai-composer" onSubmit={e=>{e.preventDefault();send();}}><textarea rows={1} aria-label="Local edit request" value={message} maxLength={4000} onChange={e=>setMessage(e.target.value)} placeholder="Ask to adjust this local episode…" onKeyDown={e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();send();}}}/><button type="submit" className="studio-ai-primary studio-ai-send" aria-label="Prepare local edit" disabled={!ready||busy||!message.trim()}>↑</button></form>
 </>}
 </section>;
}
