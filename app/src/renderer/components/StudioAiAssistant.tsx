import {useEffect,useLayoutEffect,useRef,useState} from "react";
import type {StudioAiCommand,StudioAiSnapshot} from "../../shared/studio-ai";
import type {AiMemorySettings,AiResultReference} from "../../shared/studio-ai-history";
import {terminalExecution} from "../../shared/studio-ai-production";
import {StudioAiLocalTools,type LocalToolsProps} from "./StudioAiLocalTools";
import {StudioAiProductionPanel} from "./StudioAiProductionPanel";
import {StudioAiLocalChat} from "./StudioAiLocalChat";
import {StudioAiDirectionOptions} from "./StudioAiDirectionOptions";
import {directionSuffix,type DirectionIntent} from "../../shared/studio-ai-v26-direction";
import {StudioAiProducerDetails} from "./StudioAiProducerDetails";
import {StudioAiKnowledgePanel} from "./StudioAiKnowledgePanel";
import {StudioAiUploadPanel} from "./StudioAiUploadPanel";
import {Settings as SettingsIcon,SquarePen} from "lucide-react";

type Episode={id:string;title:string};
type Props={invoke?:(command:StudioAiCommand)=>Promise<StudioAiSnapshot>;episode?:Episode;localTools?:LocalToolsProps;embedded?:boolean};
type Panel="history"|"episodes"|"local"|"content"|"settings"|"upload";
type Action=(command:StudioAiCommand)=>void;
const resultLabel=(r:AiResultReference)=>r.type==="execution"?"Production run":r.type==="job"?"Generated result":"Prepared episode";
function MemoryForm({memory,busy,act}:{memory:AiMemorySettings;busy:boolean;act:Action}){
  const [enabled,setEnabled]=useState(memory.enabled);
  const [days,setDays]=useState(memory.retentionDays===null?"":String(memory.retentionDays));
  return <form className="studio-ai-memory-form" onSubmit={e=>{e.preventDefault();const value=days.trim();if(memory.retentionDays!==null&&!value){window.alert("The current memory service cannot clear a retention limit. Enter a number of days.");return;}if(value&&(!Number.isInteger(Number(value))||Number(value)<1||Number(value)>3650))return;act({type:"memory-change",enabled,revision:memory.revision,...(value?{retentionDays:Number(value)}:{})});}}>
    <label className="studio-ai-checkbox"><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)}/>Use relevant past conversations</label>
    <label>Retention for new conversations (days)<input type="number" min="1" max="3650" value={days} placeholder="No new limit" onChange={e=>setDays(e.target.value)}/></label>
    {memory.indexed!==undefined&&memory.eligible!==undefined&&<small>{memory.indexed} of {memory.eligible} eligible turns indexed.</small>}
    <details><summary>Memory indexing details</summary><small>Partial: {memory.partial??"—"} · Opted out: {memory.optedOut??"—"} · Chunks: {memory.chunks??"—"} / {memory.capacity??"—"}</small></details>
    <small>Disabling historical retrieval does not delete saved conversations.</small>
    <button type="submit" disabled={busy}>Save memory settings</button>
  </form>;
}
export function StudioAiAssistant({invoke,episode,localTools,embedded=false}:Props){
  const [state,setState]=useState<StudioAiSnapshot>();
  const [localMode,setLocalMode]=useState(!!localTools?.episode);
  const localEpisodeRef=useRef(localTools?.episode?.id);
  const [direction,setDirection]=useState<DirectionIntent>({});
  const [indexable,setIndexable]=useState(true);
  const [resultId,setResultId]=useState<string>();
  const [uploadId,setUploadId]=useState<string>();
  const [panel,setPanel]=useState<Panel>();
  const [code,setCode]=useState("");
  const [message,setMessage]=useState("");
  const [reference,setReference]=useState("");
  const [runRef,setRunRef]=useState("");
  const [cloudEpisode,setCloudEpisode]=useState<Episode>();
  const [useEpisode,setUseEpisode]=useState(true);
  const [query,setQuery]=useState("");
  const [historyQuery,setHistoryQuery]=useState("");
  const [archived,setArchived]=useState(false);
  const [loadedHistory,setLoadedHistory]=useState({query:"",archived:false});
  const [busy,setBusy]=useState(false);
  const [monitoring,setMonitoring]=useState(true);
  const [error,setError]=useState("");
  const mounted=useRef(true), running=useRef(false), follow=useRef(true);
  const thread=useRef<HTMLDivElement>(null),composer=useRef<HTMLTextAreaElement>(null);
  const selectedEpisode=embedded?episode:cloudEpisode??episode;
  const differentEpisode=embedded&&!!state?.restoredEpisodeId&&state.restoredEpisodeId!==episode?.id;
  const runActive=!!state?.execution&&!terminalExecution(state.execution.status);
  const locked=busy||!!state?.pending||runActive||!!state?.approvalPending;
  const waiting=!!state?.pending||runActive;
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{const id=localTools?.episode?.id;if(id&&localEpisodeRef.current!==id){setLocalMode(true);setPanel(undefined);}localEpisodeRef.current=id;},[localTools?.episode?.id]);
  useEffect(()=>{if(!invoke)return;let live=true;void invoke({type:"status"}).then(v=>{if(live)setState(v);}).catch(()=>{if(live)setError("AI service unavailable. Local tools remain available.");});return()=>{live=false;};},[invoke]);
  useLayoutEffect(()=>{if(follow.current&&thread.current)thread.current.scrollTop=thread.current.scrollHeight;},[state?.messages.length,state?.plan?.hash,state?.job?.id,state?.execution?.status,state?.editorial]);
  useLayoutEffect(()=>{const el=composer.current;if(el){el.style.height="auto";el.style.height=Math.min(el.scrollHeight,embedded?82:116)+"px";}},[message,embedded]);
  async function act(command:StudioAiCommand):Promise<StudioAiSnapshot|undefined>{
    if(!invoke||running.current)return;
    running.current=true;setBusy(true);setError("");
    try{
      const v=await invoke(command);
      if(!mounted.current)return v;
      setState(v);
      if(!v.signedIn){setDirection({});setMessage("");setCloudEpisode(undefined);setUseEpisode(true);setResultId(undefined);setUploadId(undefined);}
      if(!v.error){
        if(command.type==="new"){setDirection({});setCloudEpisode(undefined);setUseEpisode(true);setMessage("");setResultId(undefined);setUploadId(undefined);setIndexable(true);follow.current=true;}
        if(command.type==="reopen"||command.type==="history-more"){setDirection({});
          setResultId(undefined);setUploadId(undefined);
          const id=v.restoredEpisodeId;
          setCloudEpisode(id?{id,title:v.episodes?.find(e=>e.id===id)?.title??(episode?.id===id?episode.title:"Saved episode")}:undefined);
          setUseEpisode(false);setPanel(undefined);follow.current=true;
        }
        if(command.type==="chats")setLoadedHistory({query:command.query.trim(),archived:command.archived});
        if(command.type==="send"){setMessage("");setDirection({});setIndexable(true);follow.current=true;setPanel(undefined);}
      }
      if(command.type==="send"&&v.pending){setMessage("");setDirection({});setIndexable(true);}
      if(v.pending||v.execution&&!terminalExecution(v.execution.status))setMonitoring(!v.error||!!v.retryAfterMs);
      return v;
    }catch(e){if(mounted.current){setError(e instanceof Error?e.message:"AI request unavailable.");setMonitoring(false);}return undefined;}
    finally{running.current=false;if(mounted.current)setBusy(false);}
  }
  useEffect(()=>{
    if(!invoke||!state?.signedIn||!waiting||!monitoring||busy||localMode)return;
    const delay=state.retryAfterMs??(state.pending?2000:5000);
    const timer=window.setTimeout(()=>{
      if(running.current)return;
      running.current=true;
      void invoke(state.pending?{type:"poll"}:{type:"execution"}).then(v=>{
        if(!mounted.current)return;
        setState(v);
        if(v.error&&!v.retryAfterMs)setMonitoring(false);
      }).catch(()=>{if(mounted.current){setError("Connection interrupted. Check status to resume monitoring.");setMonitoring(false);}}).finally(()=>{running.current=false;});
    },delay);
    return()=>window.clearTimeout(timer);
  },[invoke,state,waiting,monitoring,busy,localMode]);
  const dispatch:Action=command=>{void act(command);};
  function toggle(next:Panel){
    setPanel(p=>p===next?undefined:next);
    if(next==="history"&&panel!==next&&state?.signedIn&&!busy)void act({type:"chats",query:historyQuery,archived});
  }
  function newChat(){if(message.trim()&&!window.confirm("Discard your unsent message and start a new chat?"))return;void act({type:"new"});}
  function selectEpisode(row:Episode){
    void(async()=>{if(state?.conversationId&&state.restoredEpisodeId!==row.id){if(!window.confirm("Start a new chat for this episode? Your current conversation stays saved."))return;const result=await act({type:"new"});if(!result||result.error)return;}setCloudEpisode(row);setUseEpisode(true);setPanel(undefined);setMessage("");await act({type:"analyze",episodeId:row.id});})();
  }
  function stageLocalPrompt(text:string){
    if(locked||!state?.signedIn)return;
    void(async()=>{if(state.conversationId){if(!window.confirm("Start a separate chat for the selected local text?"))return;const v=await act({type:"new"});if(!v||v.error)return;}setCloudEpisode(undefined);setUseEpisode(false);setUploadId(undefined);setResultId(undefined);setDirection({});setIndexable(false);setMessage(text);setLocalMode(false);setPanel(undefined);composer.current?.focus();})();
  }
  function ask(text:string){setUploadId(undefined);setResultId(undefined);setMessage(text);if(selectedEpisode)setUseEpisode(true);setPanel(undefined);setLocalMode(false);composer.current?.focus();}
  function selectResult(id:string){if(locked)return;setUploadId(undefined);if(message.trim()&&!window.confirm("Replace the unsent message?"))return;setResultId(id);setUseEpisode(false);setMessage("Make another version of this edit: ");setPanel(undefined);setLocalMode(false);composer.current?.focus();}
  function openResult(r:AiResultReference){setPanel(undefined);dispatch(r.type==="execution"?{type:"execution",executionId:r.id}:r.type==="job"?{type:"job",jobId:r.id}:{type:"prepared",episodeId:r.id});}
  const status=error||state?.error||(waiting?state?.notice:undefined);
  const outgoing=message+(state?.cameraDirectionAvailable?directionSuffix(direction):"");
  const canSend=outgoing.length<=4000&&!!state?.signedIn&&state.available&&!locked&&!state.historyCursor&&!differentEpisode&&!!message.trim();
  return <section className={"studio-ai-view studio-ai-compact"+(embedded?" studio-ai-embedded":"")} aria-label="AI Assistant">
    <header className="studio-ai-top">
      <div><h2>{embedded?"Ask about this episode":"Assistant"}</h2><span className="studio-ai-subtle">{state?.signedIn?(state.available?"Private studio":"Conversation temporarily unavailable"):"Your private studio"}</span></div>
      <div className="studio-ai-top-actions">{state?.signedIn&&<button type="button" aria-label="New chat" title="New chat" disabled={locked} onClick={newChat}><SquarePen size={14}/>{!embedded&&" New chat"}</button>}<button type="button" aria-label="Assistant settings" title="Settings" aria-expanded={panel==="settings"} onClick={()=>toggle("settings")}><SettingsIcon size={14}/>{!embedded&&" Settings"}</button></div>
    </header>
    <div className="studio-ai-shortcuts" aria-label="Assistant tools">
      {state?.signedIn&&<button type="button" aria-expanded={panel==="upload"} onClick={()=>toggle("upload")}>Attach</button>}
      {state?.signedIn&&!embedded&&<><button type="button" aria-expanded={panel==="history"} onClick={()=>toggle("history")}>Chats</button><button type="button" aria-expanded={panel==="episodes"} onClick={()=>toggle("episodes")}>Cloud episodes</button><button type="button" aria-expanded={panel==="content"} onClick={()=>toggle("content")}>Results</button></>}
      {localTools&&<><button type="button" aria-pressed={localMode} onClick={()=>{setLocalMode(x=>!x);setPanel(undefined);}}>{localMode?"Cloud chat / sign in":"Edit this episode"}</button><button type="button" aria-expanded={panel==="local"} onClick={()=>toggle("local")}>Local files</button></>}
      {localMode&&localTools?.episode&&<span className="studio-ai-source">{localTools.episode.title} · Local</span>}{!localMode&&state?.signedIn&&<span className="studio-ai-source">{useEpisode&&selectedEpisode?selectedEpisode.title:state.restoredEpisodeId?"Saved episode context":"General chat"}</span>}
    </div>
    {!localMode&&differentEpisode&&<div className="studio-ai-status" role="status">The current chat belongs to another episode. Start a new chat to use this episode.</div>}
    {panel==="upload"&&state?.signedIn&&<StudioAiUploadPanel state={state} busy={locked} act={dispatch} attach={id=>{setUploadId(id);setResultId(undefined);setUseEpisode(false);setLocalMode(false);setPanel(undefined);setMessage("Work with this uploaded audio: ");}}/>}
    {panel==="local"&&localTools&&<StudioAiLocalTools {...localTools} onAsk={state?.signedIn&&!locked?stageLocalPrompt:undefined}/>}
    {panel==="history"&&state?.signedIn&&<section className="studio-ai-drawer" aria-label="Saved chats">
      <form className="studio-ai-inline" onSubmit={e=>{e.preventDefault();dispatch({type:"chats",query:historyQuery,archived});}}>
        <input type="search" aria-label="Search saved chats" placeholder="Search saved chats" value={historyQuery} maxLength={160} onChange={e=>setHistoryQuery(e.target.value)}/>
        <button disabled={busy}>Search</button>
        <label className="studio-ai-checkbox"><input type="checkbox" checked={archived} onChange={e=>{setArchived(e.target.checked);dispatch({type:"chats",query:historyQuery,archived:e.target.checked});}}/>Archived</label>
      </form>
      {state.chats?.map(row=><div className="studio-ai-history-row" key={row.id}>
        <button className="studio-ai-history-title" type="button" aria-current={row.id===state.conversationId?"true":undefined} disabled={locked} onClick={()=>dispatch({type:"reopen",conversationId:row.id})}>{row.title}</button>
        <details><summary aria-label="Chat options">⋯</summary><div className="studio-ai-inline"><button type="button" disabled={locked} onClick={()=>{const title=window.prompt("Rename conversation",row.title)?.trim();if(title&&title!==row.title&&title.length<=160)dispatch({type:"history-change",id:row.id,action:"rename",revision:row.revision,title});}}>Rename</button><button type="button" disabled={locked||archived!==loadedHistory.archived} onClick={()=>{const action=loadedHistory.archived?"restore":"archive";if(action==="restore"||window.confirm("Archive this chat? It will be excluded from historical recall."))dispatch({type:"history-change",id:row.id,action,revision:row.revision});}}>{loadedHistory.archived?"Restore":"Archive"}</button></div></details>
      </div>)}
      {!state.chats?.length&&<p className="studio-ai-subtle">{state.chats?"No matching saved chats.":"Refresh to load your saved conversations."}</p>}
      {state.chatsCursor&&<button type="button" disabled={busy||loadedHistory.query!==historyQuery.trim()||loadedHistory.archived!==archived} onClick={()=>dispatch({type:"chats",query:loadedHistory.query,archived:loadedHistory.archived,cursor:state.chatsCursor})}>Load more</button>}
      <details><summary>Open by reference</summary><form className="studio-ai-inline" onSubmit={e=>{e.preventDefault();dispatch({type:"reopen",conversationId:reference.trim()});}}><input aria-label="Saved conversation reference" value={reference} pattern="[a-f0-9]{32}" onChange={e=>setReference(e.target.value)} required/><button disabled={locked}>Open</button></form></details>
    </section>}
    {panel==="episodes"&&state?.signedIn&&<section className="studio-ai-drawer" aria-label="Cloud episodes">
      <form className="studio-ai-inline" onSubmit={e=>{e.preventDefault();dispatch({type:"episodes",query});}}><input type="search" aria-label="Search cloud episodes" placeholder="Search episodes" maxLength={200} value={query} onChange={e=>setQuery(e.target.value)}/><button disabled={locked}>Search</button></form>
      {state.episodes?.map(row=><button type="button" key={row.id} className="studio-ai-history-title" disabled={locked} onClick={()=>selectEpisode(row)}>{row.title}</button>)}
      {state.nextCursor&&<button type="button" disabled={locked} onClick={()=>dispatch({type:"episodes",query,cursor:state.nextCursor})}>More episodes</button>}
      {selectedEpisode&&<button type="button" disabled={locked} onClick={()=>{dispatch({type:"analyze",episodeId:selectedEpisode.id});setPanel(undefined);}}>Load existing episode analysis</button>}
      {episode&&cloudEpisode&&<button type="button" disabled={locked} onClick={()=>selectEpisode(episode)}>Use open Studio episode</button>}
      <small className="studio-ai-subtle">Cloud tools use authorized recordings. Open Local files for recordings on this computer.</small>
    </section>}
    {panel==="content"&&state?.signedIn&&<section className="studio-ai-drawer" aria-label="Generated content">
      {state.resultRefs?.map(r=><div className="studio-ai-history-row" key={r.type+":"+r.id}><button className="studio-ai-history-title" type="button" disabled={busy} onClick={()=>openResult(r)}>{resultLabel(r)} <small>{r.status}</small></button><span className="studio-ai-subtle">{r.id.slice(0,8)}</span></div>)}
      {!state.resultRefs?.length&&<p className="studio-ai-subtle">Open a saved conversation or episode to recover its generated results.</p>}
      <details><summary>Open production reference</summary><form className="studio-ai-inline" onSubmit={e=>{e.preventDefault();dispatch({type:"execution",executionId:runRef.trim()});setPanel(undefined);}}><input aria-label="Production reference" pattern="[a-f0-9]{32}" value={runRef} onChange={e=>setRunRef(e.target.value)} required/><button disabled={locked}>Open</button></form></details>
    </section>}
    {panel==="settings"&&<section className="studio-ai-drawer" aria-label="Assistant settings">
      {state?.signedIn?<><div className="studio-ai-inline"><button type="button" disabled={busy} onClick={()=>dispatch({type:"memory"})}>Conversation memory</button><button type="button" disabled={busy} onClick={()=>dispatch({type:"preferences"})}>Preferences</button><button type="button" disabled={busy} onClick={()=>dispatch({type:"refresh"})}>Check connection</button><button type="button" disabled={busy} onClick={()=>dispatch({type:"logout"})}>Sign out</button></div>
      {state.policyState&&<small className="studio-ai-subtle">{state.policyState.reason}{state.policyState.engineering&&` Historical inference attempts: ${state.policyState.engineering.historical_attempts} (accounting only).`}</small>}
      {state.maxApprovalUsd!==undefined&&<small className="studio-ai-subtle">Available per-plan approval: ${state.maxApprovalUsd.toFixed(2)}. Backend policy is rechecked before execution.</small>}
      <details><summary>Knowledge library</summary><StudioAiKnowledgePanel state={state} busy={busy} act={dispatch}/></details>
      {!!state.capabilities?.length&&<details><summary>Available production presets</summary>{state.capabilities.map(x=><p key={x}>{x}</p>)}</details>}
      {state.memory&&<MemoryForm key={state.memory.revision} memory={state.memory} busy={busy} act={dispatch}/>}
      {state.preferences?.map((p,i)=><p key={i}><strong>{p.category}</strong> · {p.summary}</p>)}
      </>:<p className="studio-ai-subtle">Sign in to manage cloud memory and saved conversations. Local editing does not require AI access.</p>}
    </section>}
    {localMode&&localTools?<StudioAiLocalChat key={localTools.episode?.id??"none"} tools={localTools} invoke={act} directInvoke={invoke} signedIn={!!state?.signedIn} onAskShared={state?.signedIn&&!locked?stageLocalPrompt:undefined} onCloudChat={()=>{setLocalMode(false);setPanel(undefined);}}/>:!invoke||!state?.signedIn?<div className="studio-ai-signin">
      <h3>What are we creating today?</h3>
      <p>Use local recordings without an AI connection, or connect to your private assistant.</p>
      {invoke&&<form className="studio-ai-inline" onSubmit={e=>{e.preventDefault();const value=code;setCode("");dispatch({type:"login",code:value});}}><input type="password" aria-label="Private access code" autoComplete="off" value={code} maxLength={256} onChange={e=>setCode(e.target.value)} required placeholder="Private access code"/><button className="studio-ai-primary" disabled={busy||!code.trim()}>Connect</button></form>}
      {(error||state?.error)&&<p role="alert">{error||state?.error}</p>}
    </div>:<>
      <div ref={thread} className="studio-ai-thread" onScroll={e=>{const el=e.currentTarget;follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<70;}}>
        {!state.messages.length&&!state.analysis&&!state.job&&<div className="studio-ai-welcome"><h3>{embedded?"How can I help with this edit?":"What are we creating today?"}</h3><p>{embedded?"Ask about your episode, or open local files.":"Find great moments, refine a clip, or plan your next episode."}</p><div className="studio-ai-inline"><button type="button" onClick={()=>ask("Find the best standalone highlights using retained transcript evidence. Do not render yet.")}>Find highlights</button><button type="button" onClick={()=>ask("Prepare a plan for social reels. Preserve the original speech and source recordings.")}>Create reels</button><button type="button" onClick={()=>ask("Review the episode audio and suggest supported improvements.")}>Improve audio</button></div></div>}
        {!differentEpisode&&state.messages.map((row,i)=><article key={i} className={"studio-ai-message "+row.role}><strong>{row.role==="user"?"You":"Studio"}</strong><p>{row.text}</p>{row.producer&&<StudioAiProducerDetails value={row.producer} grant={state.playback} busy={busy||state.pending} act={dispatch} select={selectResult}/>} {row.role==="assistant"&&!row.producer&&row.turnId&&state.history?.some(t=>t.id===row.turnId)&&<button type="button" disabled={busy} onClick={()=>dispatch({type:"turn-details",turnId:row.turnId!})}>View saved evidence</button>}</article>)}
        {!differentEpisode&&state.historyCursor&&<button type="button" disabled={busy} onClick={()=>dispatch({type:"history-more"})}>Load remaining messages</button>}
        {!embedded&&!!state.memorySources?.length&&<details className="studio-ai-evidence"><summary>Previous conversation context used</summary>{state.memorySources.map((id,i)=><button key={id} type="button" disabled={locked} onClick={()=>dispatch({type:"reopen",conversationId:id})}>Open source {i+1}</button>)}</details>}
        {!differentEpisode&&<StudioAiProductionPanel state={{...state,analysis:state.analysis?.id===selectedEpisode?.id?state.analysis:undefined}} busy={busy||state.pending} act={dispatch} ask={ask} selectResult={selectResult}/>}
      </div>
      {status&&<div className="studio-ai-status" role={error||state.error?"alert":"status"}><span>{status}</span>{waiting&&<button type="button" disabled={busy} onClick={()=>{if(monitoring)setMonitoring(false);else{setMonitoring(true);dispatch(state.pending?{type:"poll"}:{type:"execution"});}}}>{monitoring?"Pause updates":"Check status"}</button>}</div>}
      {state.cameraDirectionAvailable&&<StudioAiDirectionOptions value={direction} onChange={setDirection} busy={locked} maxSeconds={state.maxSourceSeconds}/>}
      {state.localEpisode&&<p className="studio-ai-subtle">Shared local episode: {state.localEpisode.title??localTools?.episode?.title??"current Review recording"}. {state.localEpisode.coverage.complete?"Supplied transcript covers the episode.":"Only explicitly shared evidence is available."} Native proposals appear in Local files → Verified edits; no media upload or automatic apply.</p>}
      <form className="studio-ai-composer" onSubmit={e=>{e.preventDefault();if(canSend)dispatch({type:"send",message:outgoing,indexable,...(uploadId?{uploadId}:resultId?{resultId}:selectedEpisode&&useEpisode?{episodeId:selectedEpisode.id}:{})});}}>
        <textarea ref={composer} aria-label="Message" rows={1} value={message} maxLength={4000} onChange={e=>setMessage(e.target.value)} placeholder={embedded?"Ask about this episode…":"What do you want to create?"} onKeyDown={e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();if(canSend)e.currentTarget.form?.requestSubmit();}}}/>
        <div className="studio-ai-composer-footer">{uploadId?<button type="button" disabled={locked} onClick={()=>setUploadId(undefined)}>Attached audio · clear</button>:resultId?<button type="button" disabled={locked} onClick={()=>setResultId(undefined)}>Selected edit · clear</button>:selectedEpisode&&<label className="studio-ai-checkbox studio-ai-context"><input type="checkbox" checked={useEpisode} onChange={e=>setUseEpisode(e.target.checked)} disabled={locked}/>Use {selectedEpisode.title}</label>}<details className="studio-ai-composer-options"><summary aria-label="Message options" title="Message options">⋯</summary><label className="studio-ai-checkbox"><input type="checkbox" checked={!indexable} disabled={locked} onChange={e=>setIndexable(!e.target.checked)}/>Exclude next message from historical recall</label></details><button className="studio-ai-primary studio-ai-send" type="submit" aria-label="Send message" disabled={!canSend}>↑</button></div>
      </form>
    </>}
  </section>;
}
