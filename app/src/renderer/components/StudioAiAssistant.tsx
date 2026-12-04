import { useEffect, useRef, useState } from "react";
import type { StudioAiCommand, StudioAiSnapshot } from "../../shared/studio-ai";
import type { TimelineDraft } from "../../shared/timeline";
import type { LocalCaptionCut } from "../../shared/studio-ai-local-edit";
import { terminalExecution } from "../../shared/studio-ai-production";
import { StudioAiProductionPanel } from "./StudioAiProductionPanel";

type Props = { invoke?: (command: StudioAiCommand) => Promise<StudioAiSnapshot>; episode?: { id: string; title: string }; draft?: TimelineDraft; onCut?: (request: LocalCaptionCut) => void; };
export function StudioAiAssistant({ invoke, episode, draft, onCut }: Props) {
  const [state,setState] = useState<StudioAiSnapshot>();
  const [code,setCode] = useState("");
  const [message,setMessage] = useState("");
  const [reference,setReference] = useState("");
  const [useEpisode,setUseEpisode] = useState(true);
  const [busy,setBusy] = useState(false);
  const [monitoring,setMonitoring] = useState(true);
  const [error,setError] = useState("");
  const [cloudEpisode,setCloudEpisode]=useState<{id:string;title:string}>();
  const [query,setQuery]=useState("");
  const [localSearch,setLocalSearch]=useState("");
  const [runRef,setRunRef]=useState("");
  const [remember,setRemember]=useState(false);
  const [savedRefs,setSavedRefs]=useState<string[]>([]);
  const selectedEpisode=cloudEpisode??episode;
  const runActive=!!state?.execution&&!terminalExecution(state.execution.status);
  const locked=busy||!!state?.pending||runActive||!!state?.approvalPending;
  useEffect(()=>{
    const scope=state?.signedIn?state.accountScope:undefined;
    if(!scope){setRemember(false);setSavedRefs([]);return;}
    try{const raw=JSON.parse(localStorage.getItem("wai-ai-refs:"+scope)||"null");const refs=Array.isArray(raw)?raw.filter((x:unknown):x is string=>typeof x==="string"&&/^[a-f0-9]{32}$/.test(x)).slice(0,30):[];setSavedRefs(refs);setRemember(Array.isArray(raw));}catch{setSavedRefs([]);setRemember(false);}
  },[state?.signedIn,state?.accountScope]);
  useEffect(()=>{
    if(!remember||!state?.signedIn||!state.accountScope)return;
    const key="wai-ai-refs:"+state.accountScope;
    try{const raw=JSON.parse(localStorage.getItem(key)||"[]");const old=Array.isArray(raw)?raw.filter((x:unknown):x is string=>typeof x==="string"&&/^[a-f0-9]{32}$/.test(x)):[];const refs=[...new Set([...state.recent,...old])].slice(0,30);localStorage.setItem(key,JSON.stringify(refs));setSavedRefs(refs);}catch{/* optional history must not block Studio */}
  },[remember,state?.signedIn,state?.accountScope,state?.conversationId,state?.recent]);
  const mounted = useRef(true);
  const running = useRef(false);
  const latest = useRef<HTMLDivElement>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; },[]);
  useEffect(() => { if (!invoke) return; let current = true; void invoke({type:"status"}).then(v=>{if(current)setState(v);}).catch(()=>{if(current)setError("AI service is unavailable.");}); return ()=>{current=false;}; },[invoke]);
  useEffect(() => { latest.current?.scrollIntoView?.({block:"nearest"}); },[state?.messages.length]);
  useEffect(() => {
    if (!invoke || !monitoring || !state?.signedIn || (!state.pending&&!runActive)) return;
    const timer = setInterval(() => {
      if (running.current) return;
      running.current = true;
      void invoke(state.pending?{type:"poll"}:{type:"execution"}).then(v=>{if(mounted.current){setState(v);if(v.pending&&!["Waiting for the assistant…","Preparing your response…"].includes(v.notice))setMonitoring(false);}}).catch(()=>{if(mounted.current){setError("Monitoring interrupted. Check the pending request to resume.");setMonitoring(false);}}).finally(()=>{running.current=false;});
    },2500);
    return ()=>clearInterval(timer);
  },[invoke,monitoring,state?.signedIn,state?.pending,runActive]);
  async function act(command: StudioAiCommand) {
    if (!invoke) return;
    if (running.current) { setError("Checking the current AI request. Try again in a moment."); return; }
    running.current=true;setBusy(true);setError("");
    try { const v=await invoke(command); if(mounted.current){setState(v); if(command.type==="send" && (v.pending||v.messages.some(x=>x.role==="user"&&x.text===command.message.trim())))setMessage(""); if(v.pending)setMonitoring(["Waiting for the assistant…","Preparing your response…"].includes(v.notice));else if(v.execution&&!terminalExecution(v.execution.status))setMonitoring(true);} }
    catch { if(mounted.current)setError("AI is unavailable. Check the connection and try again."); }
    finally { running.current=false;if(mounted.current)setBusy(false); }
  }
  return <section className="view-stack studio-ai-view" aria-label="AI Assistant">
    <header className="studio-ai-header"><div><p className="eyebrow">What About It?</p><h2>AI Assistant</h2><p>Chat, plan and explore your episodes.</p></div>{state?.signedIn&&<button type="button" onClick={()=>void act({type:"logout"})} disabled={busy}>Sign out</button>}</header>
    {!invoke?<p role="status">The private AI service is available in the desktop application. Your existing Studio tools are unchanged.</p>:<>
      <p role="status" aria-live="polite" className="studio-ai-notice">{error||state?.notice||"Checking AI connection…"}</p>
      {!state?.signedIn?<form className="studio-ai-login" onSubmit={e=>{e.preventDefault();const value=code;setCode("");void act({type:"login",code:value});}}><label>Private access code<input type="password" autoComplete="off" value={code} maxLength={256} onChange={e=>setCode(e.target.value)} required /></label><button className="studio-ai-primary" disabled={busy||!code.trim()}>Connect</button></form>:<>
        <div className="studio-ai-tools"><button type="button" disabled={locked} onClick={()=>void act({type:"new"})}>New chat</button><button type="button" disabled={busy} onClick={()=>void act({type:"refresh"})}>Check availability</button>
          <details><summary>Previous conversations</summary><form onSubmit={e=>{e.preventDefault();void act({type:"reopen",conversationId:reference.trim()});}}><label>Conversation reference<input value={reference} onChange={e=>setReference(e.target.value)} pattern="[a-f0-9]{32}" required/></label><button disabled={locked}>Open</button></form>{[...new Set([...state.recent,...savedRefs])].map(id=><button type="button" key={id} disabled={locked} onClick={()=>void act({type:"reopen",conversationId:id})}>{id.slice(0,8)}…</button>)}{state.conversationId&&<p>Current reference: <code>{state.conversationId}</code></p>}{state.accountScope&&<label><input type="checkbox" checked={remember} onChange={e=>{setRemember(e.target.checked);if(!e.target.checked){try{localStorage.removeItem("wai-ai-refs:"+state.accountScope);}catch{/* optional */}setSavedRefs([]);}}}/> Remember conversation references on this device</label>}<p>Only references are stored on this device, not chat text or credentials. Paste an authorized reference from the web app to reopen earlier work.</p></details>
        </div>
        <details className="studio-ai-projects"><summary>Episode library & production tools</summary>
          <form className="studio-ai-tools" onSubmit={e=>{e.preventDefault();void act({type:"episodes",query});}}><label>Find a cloud episode<input type="search" value={query} maxLength={200} onChange={e=>setQuery(e.target.value)}/></label><button disabled={locked}>Search</button></form>
          {state.episodes?.map(row=><button type="button" key={row.id} disabled={locked} onClick={()=>{setCloudEpisode(row);setUseEpisode(true);void act({type:"analyze",episodeId:row.id});}}>{row.title}</button>)}
          {state.nextCursor&&<button type="button" disabled={locked} onClick={()=>void act({type:"episodes",query,cursor:state.nextCursor})}>More episodes</button>}
          {selectedEpisode&&<button type="button" disabled={locked} onClick={()=>void act({type:"analyze",episodeId:selectedEpisode.id})}>Load existing episode analysis</button>}
          {cloudEpisode&&<button type="button" disabled={locked} onClick={()=>setCloudEpisode(undefined)}>Return to current local episode</button>}
          <button type="button" disabled={busy} onClick={()=>void act({type:"preferences"})}>Remembered preferences</button>
          {state.preferences?.map((p,i)=><p key={i}>{p.category}: {p.summary}</p>)}
          <form className="studio-ai-tools" onSubmit={e=>{e.preventDefault();void act({type:"execution",executionId:runRef.trim()});}}><label>Previous production reference<input value={runRef} pattern="[a-f0-9]{32}" onChange={e=>setRunRef(e.target.value)} required/></label><button disabled={locked}>Open run</button></form>
          <details><summary>Production prompts</summary>{["Find the best moments from this episode; reuse verified transcript coverage.","Propose speaker-directed camera changes and stable portrait framing.","Propose reversible filler-word and pause cleanup; preserve natural speech.","Prepare a supported audio-enhancement plan; preserve original voices.","Assess supported visual enhancement and explain any unsupported lighting or color tools.","Prepare timed captions with the brand's pink highlights only where word timing is trustworthy.","Prepare a cold open and social copy. Do not add a brand intro or outro without my selected asset."].map(t=><button type="button" key={t} disabled={locked} onClick={()=>setMessage(t)}>{t.split(";")[0]}</button>)}</details>
        </details>
        {draft&&draft.episodeId===episode?.id&&onCut&&<details className="studio-ai-projects"><summary>Local transcript editing</summary><p>Uses the current local caption draft. Cuts are reversible in Review. Cloud timestamps are not imported into the local timeline.</p><label>Search local captions<input type="search" value={localSearch} onChange={e=>setLocalSearch(e.target.value)}/></label>{draft.captions.filter(c=>c.text.toLowerCase().includes(localSearch.toLowerCase())).slice(0,30).map(c=><div className="studio-ai-reel" key={c.id}><span>{(c.startMs/1000).toFixed(1)}s · {c.text}</span><button type="button" disabled={locked} onClick={()=>{if(draft.episodeId&&window.confirm("Remove this exact caption interval from the program draft? You can undo it in Review.")){try{onCut({episodeId:draft.episodeId,draftVersion:draft.version,cue:c});}catch(e){setError(e instanceof Error?e.message:"Could not apply cut.");}}}}>Propose & cut</button></div>)}{!draft.captions.length&&<p>No local captions. Use existing transcription in Review first.</p>}</details>}
        <div className="studio-ai-thread" aria-label="Conversation" aria-live="polite">
          {!state.messages.length&&<p className="studio-ai-empty">What are we creating today?</p>}
          {state.messages.map((row,i)=><article key={i} className={"studio-ai-message "+row.role}><strong>{row.role==="user"?"You":"Studio"}</strong><p>{row.text}</p></article>)}
          <StudioAiProductionPanel state={{...state,analysis:state.analysis?.id===selectedEpisode?.id?state.analysis:undefined}} busy={busy||state.pending} act={command=>void act(command)} ask={text=>{setUseEpisode(true);setMessage(text);}}/>
          <div ref={latest}/>
        </div>
        {(state.pending||runActive)&&<div className="studio-ai-tools"><button type="button" onClick={()=>setMonitoring(false)} disabled={!monitoring}>Stop monitoring</button><button type="button" disabled={busy||monitoring} onClick={()=>{setMonitoring(true);void act(state.pending?{type:"poll"}:{type:"execution"});}}>Check pending request</button><small>Stopping monitoring does not cancel a submitted gateway request.</small></div>}
        <form className="studio-ai-composer" onSubmit={e=>{e.preventDefault();void act({type:"send",message,...(selectedEpisode&&useEpisode?{episodeId:selectedEpisode.id}:{})});}}>
          {selectedEpisode&&<label className="studio-ai-context"><input type="checkbox" checked={useEpisode} onChange={e=>setUseEpisode(e.target.checked)} disabled={locked}/> Use episode: {selectedEpisode.title}</label>}
          <label htmlFor="studio-ai-prompt">Message</label><textarea id="studio-ai-prompt" rows={2} value={message} maxLength={4000} onChange={e=>setMessage(e.target.value)} placeholder="Ask about your episode…" />
          <button className="studio-ai-primary" disabled={locked||!state.available||!message.trim()}>Send</button>
        </form>
      </>}
    </>}
  </section>;
}
