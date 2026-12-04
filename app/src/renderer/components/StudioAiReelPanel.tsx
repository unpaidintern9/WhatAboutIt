import {useEffect,useMemo,useRef,useState} from "react";
import type {StudioAiCommand,StudioAiSnapshot} from "../../shared/studio-ai";
import type {ReelMode,ReelPlan,ReelReceipt} from "../../shared/studio-ai-reel-types";
import {draftIdentity} from "../../shared/studio-ai-v26";
import {reelCaptionCandidates} from "../../shared/studio-ai-reel";
import type {LocalToolsProps} from "./StudioAiLocalTools";
type Invoke=(command:StudioAiCommand)=>Promise<StudioAiSnapshot|undefined>;
const fmt=(n:number)=>(n/1000).toFixed(1);
const layoutLabel={stack:"Stacked portrait","speaker-a":"Camera A","speaker-b":"Camera B",wide:"Wide camera"};
export function StudioAiReelPanel({tools,invoke,directInvoke,signedIn,initialRequest=""}:{tools:LocalToolsProps;invoke?:Invoke;directInvoke?:Invoke;signedIn:boolean;initialRequest?:string}){
 const d=tools.draft,m=tools.media;
 const [start,setStart]=useState("0"),[end,setEnd]=useState("15"),[cameraA,setCameraA]=useState(""),[cameraB,setCameraB]=useState(""),[micA,setMicA]=useState(""),[micB,setMicB]=useState(""),[wide,setWide]=useState(""),[mode,setMode]=useState<ReelMode>("auto"),[confirmed,setConfirmed]=useState(false),[captions,setCaptions]=useState(true);
 const [plan,setPlan]=useState<ReelPlan>(),[receipt,setReceipt]=useState<ReelReceipt>(),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false),[progress,setProgress]=useState<StudioAiSnapshot["reelProgress"]>();
 const [query,setQuery]=useState(""),[history,setHistory]=useState<ReelReceipt[]>([]);
 const requestedSeconds=Number(/\b(\d{1,3})(?:\s*[-–]?\s*)(?:seconds?|secs?|s)\b/i.exec(initialRequest)?.[1]??15);
 const requestedDuration=Number.isSafeInteger(requestedSeconds)&&requestedSeconds>=2&&requestedSeconds<=120?requestedSeconds:15;
 const live=useRef(true),working=useRef(false),epoch=useRef(0),expected=useRef("");
 const ready=!!invoke&&signedIn&&!!d?.episodeId&&d.episodeId===tools.episode?.id&&m?.episodeId===d.episodeId&&!tools.disabled&&!tools.loading&&tools.saved===true&&!d.hasUnsavedChanges;
 const candidates=useMemo(()=>ready&&d?reelCaptionCandidates(d.captions,d.durationMs,query):[],[ready,d,query]);
 const cameras=(m?.cameras??[]).filter(a=>a.status==="ready"&&d?.tracks.some(t=>t.sourceAssetId===a.id&&t.includedInProgram));
 const mics=(m?.audio??[]).filter(a=>a.status==="ready"&&a.audioSignal!=="silent"&&d?.tracks.some(t=>t.sourceAssetId===a.id&&t.includedInProgram&&!t.muted));
 useEffect(()=>{live.current=true;return()=>{live.current=false;epoch.current++;if(working.current&&directInvoke)void directInvoke({type:"reel-cancel"}).catch(()=>undefined);};},[directInvoke]);
 useEffect(()=>{epoch.current++;setPlan(undefined);setReceipt(undefined);setNotice("");setConfirmed(false);setCameraA("");setCameraB("");setMicA("");setMicB("");setWide("");setQuery("");setHistory([]);setMode("auto");setCaptions(true);setStart("0");setEnd(String(Math.min(requestedDuration,Math.floor((d?.durationMs??requestedDuration*1000)/100)/10)));},[tools.episode?.id]);
 useEffect(()=>{
  if(!signedIn||!directInvoke){setHistory([]);setReceipt(undefined);return;}
  const g=epoch.current,episodeId=tools.episode?.id;
  void directInvoke({type:"status"}).then(s=>{if(live.current&&g===epoch.current)setHistory((s?.reelReceipts??[]).filter(r=>r.episodeId===episodeId));}).catch(()=>undefined);
 },[signedIn,directInvoke,tools.episode?.id]);
 useEffect(()=>{if(!busy||!directInvoke)return;const timer=window.setInterval(()=>{void directInvoke({type:"status"}).then(s=>{if(live.current)setProgress(s?.reelProgress);}).catch(()=>undefined);},900);return()=>window.clearInterval(timer);},[busy,directInvoke]);
 function change(fn:()=>void){fn();setPlan(undefined);setReceipt(undefined);setNotice("");}
 async function run(fn:(g:number)=>Promise<void>){
  if(working.current||!invoke)return;working.current=true;setBusy(true);setNotice("");const g=epoch.current;
  try{await fn(g);}catch(e){if(live.current&&g===epoch.current)setNotice(e instanceof Error?e.message:"Reel request failed.");}finally{working.current=false;if(live.current){setBusy(false);setProgress(undefined);}}
 }
 function useSelection(){if(!d?.selection||d.selection.endTimestampMs===undefined){setNotice("Select a range in the episode timeline first.");return;}change(()=>{setStart(fmt(Math.ceil(d.selection!.timestampMs/100)*100));setEnd(fmt(Math.floor(d.selection!.endTimestampMs!/100)*100));});setNotice("Source range snapped inward to 0.1-second frame boundaries.");}
 function prepare(){if(!ready||!d||!invoke||!confirmed)return;const a=Number(start)*1000,b=Number(end)*1000;
  if(!Number.isFinite(a)||!Number.isFinite(b)||Math.abs(a-Math.round(a/100)*100)>.00001||Math.abs(b-Math.round(b/100)*100)>.00001){setNotice("Use 0.1-second source boundaries.");return;}
  const startMs=Math.round(a/100)*100,endMs=Math.round(b/100)*100;
  void run(async g=>{const identity=draftIdentity(d);expected.current=identity;setPlan(undefined);setReceipt(undefined);setNotice("Verifying local sources and measuring microphone activity. No uploads.");
   const result=await invoke({type:"reel-prepare",request:{episodeId:d.episodeId!,expectedIdentity:identity,startMs,endMs,cameraA,cameraB,micA,micB,wideCamera:wide||undefined,mode,syncConfirmed:true,captions}});
   if(!live.current||g!==epoch.current)return;if(!result||result.error||!result.reelPlan||result.reelPlan.episodeId!==d.episodeId||result.reelPlan.draftVersion!==d.version)throw Error(result?.error??"No source-bound reel proposal returned.");setPlan(result.reelPlan);setNotice("Review proposed shots, timing and source associations before rendering.");
  });
 }
 const stale=!!plan&&(!ready||!d||draftIdentity(d)!==expected.current||plan.expiresAt<=Date.now());
 function render(){if(!plan||stale||!invoke)return;const p=plan;
  void run(async g=>{setNotice("Approve the exact plan in the native dialog. Rendering uses the existing local media tools.");
   const result=await invoke({type:"reel-render",id:p.id,hash:p.planHash});
   if(!live.current||g!==epoch.current)return;if(!result||result.error||result.reelReceipt?.id!==p.id||result.reelReceipt.planHash!==p.planHash)throw Error(result?.error??"No verified reel receipt returned.");setReceipt(result.reelReceipt);setHistory((result.reelReceipts??[result.reelReceipt]).filter(r=>r.episodeId===p.episodeId));setPlan(undefined);setNotice("Reel verified for playback. Review actual framing, speech attribution and lip sync.");
  });
 }
 const canPrepare=ready&&confirmed&&!!cameraA&&!!cameraB&&cameraA!==cameraB&&!!micA&&!!micB&&micA!==micB&&(!wide||wide!==cameraA&&wide!==cameraB)&&(mode!=="wide"||!!wide)&&!busy;
 return <section className="studio-ai-local-chat studio-ai-reels" aria-label="AI portrait reels">
 <p className="studio-ai-subtle">Create a separate 9:16 reel from completed local recordings. The episode draft and full-episode export stay untouched.</p>
 {initialRequest&&<p role="status">Request: {initialRequest}. Choose a reviewed source range and confirm camera/microphone pairings. This local workflow does not yet judge humor, automatically center faces, or create batches.</p>}
 {!signedIn&&<p>Sign in to your private AI workspace to use verified reel production.</p>}
 {!ready&&signedIn&&<p role="status">{tools.disabled?"Finish recording first.":tools.loading?"Loading current local sources.":tools.saveFailed?"Save failed. Retry Save in Review.":!tools.saved||d?.hasUnsavedChanges?"Save the current draft in Review before preparing a reel.":"Open a completed local episode in Review. Only native local originals are supported."}</p>}
 {!ready&&signedIn&&tools.onSaveDraft&&!tools.disabled&&!tools.loading&&d?.episodeId===tools.episode?.id&&<button type="button" disabled={busy} onClick={()=>void run(async()=>{await tools.onSaveDraft!();setNotice("Draft save completed; check the source range and prepare again.");})}>Save current draft</button>}
 <form className="studio-ai-memory-form" onSubmit={e=>{e.preventDefault();prepare();}}>
 <div className="studio-ai-reel-range"><label>Start (seconds)<input type="number" min="0" step="0.1" value={start} disabled={busy} onChange={e=>change(()=>setStart(e.target.value))}/></label><label>End (seconds)<input type="number" min="0" step="0.1" value={end} disabled={busy} onChange={e=>change(()=>setEnd(e.target.value))}/></label></div>
 <button type="button" onClick={useSelection} disabled={busy||!ready}>Use selected timeline range</button>
 <label>Find a reel moment in saved captions<input type="search" maxLength={160} value={query} disabled={busy||!ready} onChange={e=>setQuery(e.target.value)} placeholder="Enter a phrase or subject mentioned"/></label>
 {query.trim()&&ready&&<div><small>Exact caption matches only. Review context and creative quality; short or overlapping cues are not padded.</small>{!candidates.length&&<p>No distinct matching caption ranges of 2–120 seconds.</p>}{candidates.map(c=><div className="studio-ai-highlight" key={c.startMs+":"+c.endMs}><p>{fmt(c.startMs)}–{fmt(c.endMs)}s · {c.text}</p><button type="button" disabled={busy} onClick={()=>change(()=>{setStart(fmt(c.startMs));setEnd(fmt(c.endMs));})}>Use this range</button></div>)}</div>}
 <button type="button" disabled={busy||!ready} onClick={()=>{const pairs=cameras.flatMap(c=>{const matches=mics.filter(a=>a.id===c.pairedAudioId);return matches.length===1?[{camera:c.id,mic:matches[0].id}]:[];});if(pairs.length!==2||pairs[0].mic===pairs[1].mic){setNotice("No unique recorded camera/microphone pairing was found. Select the pairs manually.");return;}change(()=>{setCameraA(pairs[0].camera);setMicA(pairs[0].mic);setCameraB(pairs[1].camera);setMicB(pairs[1].mic);setConfirmed(false);});setNotice("Suggested from recorded pair metadata. Verify the pairings and sync before preparing.");}}>Suggest recorded pairings</button>
 <label>Speaker A camera<select value={cameraA} disabled={busy} onChange={e=>change(()=>{setCameraA(e.target.value);setConfirmed(false);})}><option value="">Select camera</option>{cameras.map(a=><option key={a.id} value={a.id}>{a.label}</option>)}</select></label>
 <label>Speaker A microphone<select value={micA} disabled={busy} onChange={e=>change(()=>{setMicA(e.target.value);setConfirmed(false);})}><option value="">Select microphone</option>{mics.map(a=><option key={a.id} value={a.id}>{a.label}</option>)}</select></label>
 <label>Speaker B camera<select value={cameraB} disabled={busy} onChange={e=>change(()=>{setCameraB(e.target.value);setConfirmed(false);})}><option value="">Select camera</option>{cameras.map(a=><option key={a.id} value={a.id}>{a.label}</option>)}</select></label>
 <label>Speaker B microphone<select value={micB} disabled={busy} onChange={e=>change(()=>{setMicB(e.target.value);setConfirmed(false);})}><option value="">Select microphone</option>{mics.map(a=><option key={a.id} value={a.id}>{a.label}</option>)}</select></label>
 <label>Optional wide angle<select value={wide} disabled={busy} onChange={e=>change(()=>{setWide(e.target.value);setConfirmed(false);})}><option value="">No separate wide angle</option>{cameras.map(a=><option key={a.id} value={a.id}>{a.label}</option>)}</select></label>
 <label>Direction<select value={mode} disabled={busy} onChange={e=>change(()=>setMode(e.target.value as ReelMode))}><option value="auto">Automatic · microphone activity</option><option value="stack">Two-camera stack</option><option value="speaker-a">Speaker A focus</option><option value="speaker-b">Speaker B focus</option><option value="wide">Recorded wide angle</option></select></label>
 <label className="studio-ai-checkbox"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>change(()=>setConfirmed(e.target.checked))}/>I verified the camera/mic pairings and sync in Review.</label>
 <label className="studio-ai-checkbox"><input type="checkbox" checked={captions} disabled={busy} onChange={e=>change(()=>setCaptions(e.target.checked))}/>Burn in saved captions</label>
 <small>2–120 seconds; 0.1s source boundaries. Automatic shots use adaptive microphone activity, not certified speaker or reaction detection. Crops and bounded gain/brightness follow saved track settings.</small>
 <button className="studio-ai-primary" type="submit" disabled={!canPrepare}>Prepare reel</button>
 </form>
 {busy&&<div role="status"><p>{progress?.phase==="validating"?"Checking output and originals":progress?.phase==="rendering"?"Rendering portrait video":"Checking source or approval"}{progress?.phase==="rendering"?" · "+Math.round(progress.progress)+"%":""}</p>{progress?.phase==="rendering"&&<progress aria-label="Reel render progress" value={progress.progress} max={100}/>}<button type="button" disabled={!directInvoke} onClick={()=>{void directInvoke?.({type:"reel-cancel"}).catch(()=>undefined);setNotice("Cancellation requested.");}}>Cancel reel processing</button></div>}
 {plan&&<section className="studio-ai-card"><strong>Exact portrait reel plan</strong><small>{fmt(plan.endMs-plan.startMs)}s · {plan.width} × {plan.height} · {plan.fps} FPS</small><div className="studio-ai-reel-shot-strip">{plan.shots.map((s,i)=><span key={i} title={layoutLabel[s.layout]} style={{flexGrow:s.endMs-s.startMs}}>{s.layout==="stack"?"A+B":s.layout==="wide"?"W":s.layout==="speaker-a"?"A":"B"}</span>)}</div>{plan.shots.map((s,i)=><p key={i}>{fmt(s.startMs)}–{fmt(s.endMs)}s · {layoutLabel[s.layout]}<br/><small>{s.reason}</small></p>)}<p>{plan.captions.length} caption cues · continuous two-mic audio</p>{!!plan.captionReview?.concerns.length&&<p role="status">{plan.captionReview.concerns.length} caption readability/dialogue concerns. Review text and listen to original speech; no words were automatically rewritten.</p>}<details><summary>Review caption text and source evidence</summary>{plan.captions.map((c,i)=><p key={i}>{fmt(c.startMs)}–{fmt(c.endMs)}s: {c.text}</p>)}<small>Caption timing rounded to centiseconds; frame boundaries are exact. No automatic ASR or reaction claims.</small>{plan.captionReview?.concerns.map((c,i)=><p key={i}>{fmt(c.start_ticks/90)}–{fmt(c.end_ticks/90)}s · {c.kind.replaceAll("_"," ")}</p>)}<code>{plan.planHash}</code>{plan.sourceChecks.map(x=><p key={x.id}>{x.id} · offset {x.offsetMs}ms · {x.kind==="audio"?"gain "+(x.gain??1)+"×":"brightness "+(x.brightness??0)} · <code>{x.sha256}</code></p>)}</details>{stale&&<p>Draft or plan changed. Prepare again.</p>}<button type="button" className="studio-ai-primary" disabled={stale||busy} onClick={render}>Approve & render reel</button><button type="button" disabled={busy} onClick={()=>setPlan(undefined)}>Discard proposal</button></section>}
 {receipt&&<section className="studio-ai-card"><strong>Rendered portrait reel</strong><video controls playsInline preload="metadata" src={receipt.playbackUrl}/><p>{fmt(receipt.durationMs)}s · {receipt.shotCount} shots · {receipt.captionCount} captions · {(receipt.bytes/1048576).toFixed(1)} MB</p><small>Technically verified. Review the actual picture, audio, speaker attribution and lip sync before publishing.</small><button type="button" disabled={busy} onClick={()=>void run(async()=>{const s=await invoke?.({type:"reel-open",id:receipt.id});if(s?.error)throw Error(s.error);})}>Open export folder</button></section>}
 {signedIn&&history.some(r=>r.id!==receipt?.id)&&<details><summary>Previous reels (this session)</summary>{history.filter(r=>r.id!==receipt?.id).map(r=><div className="studio-ai-highlight" key={r.id}><p>{fmt(r.durationMs)}s · {r.shotCount} shots · {r.id.slice(0,8)}</p><button type="button" disabled={busy||!ready} onClick={()=>{setReceipt(r);setNotice("Existing output selected. Preparing a new reel never replaces this file.");}}>View reel</button></div>)}<small>Session history only. Export files remain on disk; no original is changed.</small></details>}
 {notice&&<p role="status">{notice}</p>}
 </section>;
}
