import { useEffect, useRef, useState } from "react";
import type { StudioAiCommand, StudioAiSnapshot } from "../../shared/studio-ai";

type Props = { invoke?: (command: StudioAiCommand) => Promise<StudioAiSnapshot>; episode?: { id: string; title: string } };
export function StudioAiAssistant({ invoke, episode }: Props) {
  const [state,setState] = useState<StudioAiSnapshot>();
  const [code,setCode] = useState("");
  const [message,setMessage] = useState("");
  const [reference,setReference] = useState("");
  const [useEpisode,setUseEpisode] = useState(true);
  const [busy,setBusy] = useState(false);
  const [monitoring,setMonitoring] = useState(true);
  const [error,setError] = useState("");
  const mounted = useRef(true);
  const running = useRef(false);
  const latest = useRef<HTMLDivElement>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; },[]);
  useEffect(() => { if (!invoke) return; let current = true; void invoke({type:"status"}).then(v=>{if(current)setState(v);}).catch(()=>{if(current)setError("AI service is unavailable.");}); return ()=>{current=false;}; },[invoke]);
  useEffect(() => { latest.current?.scrollIntoView?.({block:"nearest"}); },[state?.messages.length]);
  useEffect(() => {
    if (!invoke || !monitoring || !state?.signedIn || !state.pending) return;
    const timer = setInterval(() => {
      if (running.current) return;
      running.current = true;
      void invoke({type:"poll"}).then(v=>{if(mounted.current){setState(v);if(v.pending&&!["Waiting for the assistant…","Preparing your response…"].includes(v.notice))setMonitoring(false);}}).catch(()=>{if(mounted.current){setError("Monitoring interrupted. Check the pending request to resume.");setMonitoring(false);}}).finally(()=>{running.current=false;});
    },1800);
    return ()=>clearInterval(timer);
  },[invoke,monitoring,state?.signedIn,state?.pending]);
  async function act(command: StudioAiCommand) {
    if (!invoke || running.current) return;
    running.current=true;setBusy(true);setError("");
    try { const v=await invoke(command); if(mounted.current){setState(v); if(command.type==="send" && (v.pending||v.messages.some(x=>x.role==="user"&&x.text===command.message.trim())))setMessage(""); if(v.pending)setMonitoring(["Waiting for the assistant…","Preparing your response…"].includes(v.notice));} }
    catch { if(mounted.current)setError("AI is unavailable. Check the connection and try again."); }
    finally { running.current=false;if(mounted.current)setBusy(false); }
  }
  return <section className="view-stack studio-ai-view" aria-label="AI Assistant">
    <header className="studio-ai-header"><div><p className="eyebrow">What About It?</p><h2>AI Assistant</h2><p>Chat, plan and explore your episodes.</p></div>{state?.signedIn&&<button type="button" onClick={()=>void act({type:"logout"})} disabled={busy}>Sign out</button>}</header>
    {!invoke?<p role="status">The private AI service is available in the desktop application. Your existing Studio tools are unchanged.</p>:<>
      <p role="status" aria-live="polite" className="studio-ai-notice">{error||state?.notice||"Checking AI connection…"}</p>
      {!state?.signedIn?<form className="studio-ai-login" onSubmit={e=>{e.preventDefault();const value=code;setCode("");void act({type:"login",code:value});}}><label>Private access code<input type="password" autoComplete="off" value={code} maxLength={256} onChange={e=>setCode(e.target.value)} required /></label><button className="studio-ai-primary" disabled={busy||!code.trim()}>Connect</button></form>:<>
        <div className="studio-ai-tools"><button type="button" disabled={busy||state.pending} onClick={()=>void act({type:"new"})}>New chat</button><button type="button" disabled={busy} onClick={()=>void act({type:"refresh"})}>Check availability</button>
          <details><summary>Previous conversations</summary><form onSubmit={e=>{e.preventDefault();void act({type:"reopen",conversationId:reference.trim()});}}><label>Conversation reference<input value={reference} onChange={e=>setReference(e.target.value)} pattern="[a-f0-9]{32}" required/></label><button disabled={busy||state.pending}>Open</button></form>{state.recent.map(id=><button type="button" key={id} disabled={busy||state.pending} onClick={()=>void act({type:"reopen",conversationId:id})}>{id.slice(0,8)}…</button>)}{state.conversationId&&<p>Current reference: <code>{state.conversationId}</code></p>}<p>References are kept for this Studio session only. Paste a saved reference to reopen earlier work.</p></details>
        </div>
        <div className="studio-ai-thread" aria-label="Conversation" aria-live="polite">
          {!state.messages.length&&<p className="studio-ai-empty">What are we creating today?</p>}
          {state.messages.map((row,i)=><article key={i} className={"studio-ai-message "+row.role}><strong>{row.role==="user"?"You":"Studio"}</strong><p>{row.text}</p></article>)}
          {state.plan&&<article className="studio-ai-message"><strong>Production proposal — review only</strong><ol>{state.plan.steps.map((step,i)=><li key={i}>{step}</li>)}</ol>{state.plan.estimatedUsd!==undefined&&<p>Estimated processing cost: ${state.plan.estimatedUsd.toFixed(4)}</p>}<p>No timeline or media changes have been made. Execution is not enabled in this desktop integration.</p></article>}
          <div ref={latest}/>
        </div>
        {state.pending&&<div className="studio-ai-tools"><button type="button" onClick={()=>setMonitoring(false)} disabled={!monitoring}>Stop monitoring</button><button type="button" disabled={busy||monitoring} onClick={()=>{setMonitoring(true);void act({type:"poll"});}}>Check pending request</button><small>Stopping monitoring does not cancel a submitted gateway request.</small></div>}
        <form className="studio-ai-composer" onSubmit={e=>{e.preventDefault();void act({type:"send",message,...(episode&&useEpisode?{episodeId:episode.id}:{})});}}>
          {episode&&<label className="studio-ai-context"><input type="checkbox" checked={useEpisode} onChange={e=>setUseEpisode(e.target.checked)} disabled={busy||state.pending}/> Use current episode: {episode.title}</label>}
          <label htmlFor="studio-ai-prompt">Message</label><textarea id="studio-ai-prompt" rows={2} value={message} maxLength={4000} onChange={e=>setMessage(e.target.value)} placeholder="Ask about your episode…" />
          <button className="studio-ai-primary" disabled={busy||state.pending||!state.available||!message.trim()}>Send</button>
        </form>
      </>}
    </>}
  </section>;
}
