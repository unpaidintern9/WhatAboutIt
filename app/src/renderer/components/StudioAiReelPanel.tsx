import {shorterReelChoice, type ReelRankChoice} from "../../shared/studio-ai-reel-ranking";
import {formatRecordingTime} from "../services";
import {StudioAiQuestions} from "./StudioAiQuestions";
import {useEffect,useMemo,useRef,useState} from "react";
import type {StudioAiCommand,StudioAiSnapshot} from "../../shared/studio-ai";
import type {ReelMode,ReelPlan,ReelReceipt,ReelCaptionSize,ReelBatch,ReelRequest} from "../../shared/studio-ai-reel-types";
import {draftIdentity} from "../../shared/studio-ai-v26";
import {reelCaptionCandidates,reelContextCandidates,reelRangeAvailable,reviseReelSelection} from "../../shared/studio-ai-reel";
import {getTimelineKeepRanges} from "../../shared/timeline";
import type {LocalToolsProps} from "./StudioAiLocalTools";
type Invoke=(command:StudioAiCommand)=>Promise<StudioAiSnapshot|undefined>;
const fmt=(n:number)=>(n/1000).toFixed(1);
const layoutLabel={stack:"Stacked portrait","speaker-a":"Camera A","speaker-b":"Camera B",wide:"Wide camera"};

const defaultGoal = "Find entertaining standalone moments";
const briefIdeas = [
 {label:"A great exchange",goal:"Find a short, lively exchange between speakers. Keep the question and its answer together, with a clear opening and payoff."},
 {label:"A surprising detail",goal:"Find a specific, surprising detail. Include enough of the setup for someone new to the episode to understand the reveal."},
 {label:"A useful takeaway",goal:"Find a practical idea the viewer can use. Keep the explanation and its concrete example together."},
];
function readReelBrief(key:string | undefined): {goal:string;seconds:number} | undefined {
 try {
  if(!key)return;
  const value=JSON.parse(window.localStorage.getItem(key)??"null");
  if(typeof value?.goal==="string" && value.goal.trim() && value.goal.length<=500 && Number.isInteger(value.seconds) && value.seconds>=5 && value.seconds<=60)
   return {goal:value.goal,seconds:value.seconds};
 } catch { /* Preferences are optional when local storage is unavailable. */ }
}
function requestedClipSeconds(request:string, fallback:number){
 const match=/\b(\d{1,3})(?:\s*[-–]?\s*)(?:seconds?|secs?|s)\b/i.exec(request);
 return match?Math.max(5,Math.min(60,Number(match[1]))):fallback;
}
export function StudioAiReelPanel({tools,invoke,directInvoke,signedIn,accountScope,initialRequest="",conversation=false}:{tools:LocalToolsProps;invoke?:Invoke;directInvoke?:Invoke;signedIn:boolean;accountScope?:string;initialRequest?:string;conversation?:boolean}){
 const d=tools.draft,m=tools.media;
 const [start,setStart]=useState("0"),[end,setEnd]=useState("15"),[cameraA,setCameraA]=useState(""),[cameraB,setCameraB]=useState(""),[micA,setMicA]=useState(""),[micB,setMicB]=useState(""),[wide,setWide]=useState(""),[mode,setMode]=useState<ReelMode>("auto"),[confirmed,setConfirmed]=useState(false),[captions,setCaptions]=useState(true),[captionSize,setCaptionSize]=useState<ReelCaptionSize>("standard"),[enhanceAudio,setEnhanceAudio]=useState(false),[editorCopies,setEditorCopies]=useState(false),[speechAware,setSpeechAware]=useState(false),[faceCenter,setFaceCenter]=useState(false);
 const reelBriefKey=accountScope?JSON.stringify(["studio.reelBrief.v1",accountScope]):undefined;
 const [rememberedBrief,setRememberedBrief]=useState(()=>readReelBrief(reelBriefKey));
 const [rankGoal,setRankGoal]=useState(initialRequest.slice(0,500)||rememberedBrief?.goal||defaultGoal),[rankPending,setRankPending]=useState(false),[ranking,setRanking]=useState<StudioAiSnapshot["reelRanking"]>();
 const [batch,setBatch]=useState<ReelBatch>(),[plan,setPlan]=useState<ReelPlan>(),[receipt,setReceipt]=useState<ReelReceipt>(),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false),[progress,setProgress]=useState<StudioAiSnapshot["reelProgress"]>();
 const [rankSelection,setRankSelection]=useState(false);
 const [showAll,setShowAll]=useState(false);
 const [mediaPaused,setMediaPaused]=useState(false);
 const [query,setQuery]=useState(""),[history,setHistory]=useState<ReelReceipt[]>([]),[reviewedRange,setReviewedRange]=useState(false),[revisionText,setRevisionText]=useState(""),[priorReelId,setPriorReelId]=useState<string>(),[queue,setQueue]=useState<{startMs:number;endMs:number;text:string}[]>([]);
 const [requestedDuration,setRequestedDuration]=useState(()=>requestedClipSeconds(initialRequest,rememberedBrief?.seconds??15));
 const [reply,setReply]=useState(""),[asked,setAsked]=useState<string[]>([]),[selected,setSelected]=useState(0);
 const firstSent=useRef(false), conversationThread=useRef<HTMLDivElement>(null);
 const [revisions,setRevisions]=useState<Record<string,ReelRankChoice>>({});
 const [turns,setTurns]=useState<{who:"You"|"Studio";text:string}[]>([]);
 function recordTurn(user:string,assistant?:string){
   setTurns(old=>[...old,{who:"You" as const,text:user},...(assistant?[{who:"Studio" as const,text:assistant}]:[])].slice(-20));
 }
 function rememberBrief(forget=false){
  if(!reelBriefKey)return;
  try {
   if(forget){window.localStorage.removeItem(reelBriefKey);setRememberedBrief(undefined);setNotice("Saved reel brief cleared on this computer.");}
   else {
    const brief={goal:rankGoal.trim(),seconds:requestedDuration};
    window.localStorage.setItem(reelBriefKey,JSON.stringify(brief));setRememberedBrief(brief);
    setNotice("Studio will use this brief when you open the reel finder on this computer.");
   }
  } catch {setNotice("Studio could not save that preference on this computer.");}
 }
 const previousScope=useRef(reelBriefKey), briefEdited=useRef(false);
 useEffect(()=>{
  const previous=previousScope.current;
  if(previous===reelBriefKey)return;
  previousScope.current=reelBriefKey;
  const saved=readReelBrief(reelBriefKey);
  setRememberedBrief(saved);
  if(previous || !briefEdited.current){
   setRankGoal(initialRequest.slice(0,500)||saved?.goal||defaultGoal);
   setRequestedDuration(requestedClipSeconds(initialRequest,saved?.seconds??15));
   briefEdited.current=false;
  }
 },[reelBriefKey,initialRequest]);
 const live=useRef(true),working=useRef(false),epoch=useRef(0),expected=useRef("");
 const localReady=!!d?.episodeId&&d.episodeId===tools.episode?.id&&m?.episodeId===d.episodeId&&!tools.disabled&&!tools.loading&&tools.saved===true&&!d.hasUnsavedChanges;
 const ready=localReady&&!!invoke&&signedIn;
 const candidates=useMemo(()=>{if(!ready||!d)return [];const ranges=getTimelineKeepRanges(d),context=reelContextCandidates(d.captions,d.durationMs,query,requestedDuration*1000);return (context.length?context:reelCaptionCandidates(d.captions,d.durationMs,query)).filter(c=>reelRangeAvailable(ranges,c.startMs,c.endMs));},[ready,d,query,requestedDuration]);
 const cameras=(m?.cameras??[]).filter(a=>a.status==="ready"&&d?.tracks.some(t=>t.sourceAssetId===a.id&&t.includedInProgram));
 const mics=(m?.audio??[]).filter(a=>a.status==="ready"&&a.audioSignal!=="silent"&&d?.tracks.some(t=>t.sourceAssetId===a.id&&t.includedInProgram&&!t.muted));
 useEffect(()=>{live.current=true;return()=>{live.current=false;epoch.current++;if(working.current&&directInvoke)void directInvoke({type:"reel-cancel"}).catch(()=>undefined);};},[directInvoke]);
 useEffect(()=>{epoch.current++;setRankPending(false);setRanking(undefined);setRankGoal(initialRequest.slice(0,500)||rememberedBrief?.goal||defaultGoal);setRequestedDuration(requestedClipSeconds(initialRequest,rememberedBrief?.seconds??15));setBatch(undefined);setPlan(undefined);setReceipt(undefined);setNotice("");setConfirmed(false);setCameraA("");setCameraB("");setMicA("");setMicB("");setWide("");setQuery("");setHistory([]);setReviewedRange(false);setPriorReelId(undefined);setQueue([]);setRevisionText("");setMode("auto");setCaptions(true);setCaptionSize("standard");setEnhanceAudio(false);setEditorCopies(false);setSpeechAware(false);setFaceCenter(false);setStart("0");setEnd(String(Math.min(requestedDuration,Math.floor((d?.durationMs??requestedDuration*1000)/100)/10)));},[tools.episode?.id]);
 useEffect(()=>{
  if(!signedIn||!directInvoke){setHistory([]);setReceipt(undefined);return;}
  const g=epoch.current,episodeId=tools.episode?.id;
  void directInvoke({type:"status"}).then(s=>{if(live.current&&g===epoch.current){setMediaPaused(s?.policyState?.mediaPaused===true);setHistory((s?.reelReceipts??[]).filter(r=>r.episodeId===episodeId));setRankPending(!!s?.reelRankPending);const ranked=s?.reelRanking;setRanking(ranked&&ranked.episodeId===episodeId?ranked:undefined);}}).catch(()=>undefined);
 },[signedIn,directInvoke,tools.episode?.id]);
 useEffect(()=>{if(!busy||!directInvoke)return;const timer=window.setInterval(()=>{void directInvoke({type:"status"}).then(s=>{if(live.current)setProgress(s?.reelProgress);}).catch(()=>undefined);},900);return()=>window.clearInterval(timer);},[busy,directInvoke]);
 useEffect(()=>{
  if(!rankPending||busy||!signedIn||!directInvoke)return;
  let active=true,timer:number;
  async function poll(){
   try{
    const result=await directInvoke!({type:"reel-rank-poll"});
    if(!active||!result)return;
    setRankPending(!!result.reelRankPending);setRanking(result.reelRanking);setNotice(result.error||result.notice);
    if(result.reelRankPending&&(!result.error||result.retryAfterMs))timer=window.setTimeout(poll,result.retryAfterMs??2500);
   }catch{if(active)setNotice("Connection interrupted. Check ranking to resume.");}
  }
  timer=window.setTimeout(poll,2500);
  return ()=>{active=false;window.clearTimeout(timer);};
 },[rankPending,busy,signedIn,directInvoke]);
 function change(fn:()=>void){fn();setBatch(undefined);setPlan(undefined);setReceipt(undefined);setNotice("");}
 async function run(fn:(g:number)=>Promise<void>){
  if(working.current||!invoke)return;working.current=true;setBusy(true);setNotice("");const g=epoch.current;
  try{await fn(g);}catch(e){if(live.current&&g===epoch.current)setNotice(e instanceof Error?e.message:"Reel request failed.");}finally{working.current=false;if(live.current){setBusy(false);setProgress(undefined);}}
 }
 function useSelection(){if(!d?.selection||d.selection.endTimestampMs===undefined){setNotice("Select a range in the episode timeline first.");return;}change(()=>{setStart(fmt(Math.ceil(d.selection!.timestampMs/100)*100));setEnd(fmt(Math.floor(d.selection!.endTimestampMs!/100)*100));setReviewedRange(false);setPriorReelId(undefined);});setNotice("Source range snapped inward to 0.1-second frame boundaries.");}
 function prepare(){if(!ready||!d||!invoke||!confirmed||!reviewedRange)return;const a=Number(start)*1000,b=Number(end)*1000;
  if(!Number.isFinite(a)||!Number.isFinite(b)||Math.abs(a-Math.round(a/100)*100)>.00001||Math.abs(b-Math.round(b/100)*100)>.00001){setNotice("Use 0.1-second source boundaries.");return;}
  const startMs=Math.round(a/100)*100,endMs=Math.round(b/100)*100;
  if(!reelRangeAvailable(getTimelineKeepRanges(d),startMs,endMs)||endMs-startMs<2000||endMs-startMs>120000){setNotice("Select a continuous retained source range of 2–120 seconds.");return;}
  void run(async g=>{const identity=draftIdentity(d);expected.current=identity;setBatch(undefined);setPlan(undefined);setReceipt(undefined);setNotice("Verifying local sources and measuring microphone activity. No uploads.");
   const result=await invoke({type:"reel-prepare",request:{episodeId:d.episodeId!,expectedIdentity:identity,startMs,endMs,cameraA,cameraB,micA,micB,wideCamera:wide||undefined,mode,syncConfirmed:true,captions,captionSize,enhanceAudio,speechAware:mode==="auto"&&speechAware,faceCenter:mode!=="wide"&&faceCenter,sourceBasis:editorCopies?"verified-editor-copy":"native-original",...(priorReelId?{priorReelId}:{})}});
   if(!live.current||g!==epoch.current)return;if(!result||result.error||!result.reelPlan||result.reelPlan.episodeId!==d.episodeId||result.reelPlan.draftVersion!==d.version)throw Error(result?.error??"No source-bound reel proposal returned.");setPlan(result.reelPlan);setNotice("Review proposed shots, timing and source associations before rendering.");
  });
 }
 const stale=!!plan&&(!ready||!d||draftIdentity(d)!==expected.current||plan.expiresAt<=Date.now());
 function render(){if(!plan||stale||!invoke)return;const p=plan;
  void run(async g=>{setNotice("Approve the exact plan in the native dialog. Rendering uses the existing local media tools.");
   const result=await invoke({type:"reel-render",id:p.id,hash:p.planHash});
   if(!live.current||g!==epoch.current)return;if(!result||result.error||result.reelReceipt?.id!==p.id||result.reelReceipt.planHash!==p.planHash)throw Error(result?.error??"No verified reel receipt returned.");setReceipt(result.reelReceipt);setHistory((result.reelReceipts??[result.reelReceipt]).filter(r=>r.episodeId===p.episodeId));setPlan(undefined);setPriorReelId(undefined);setQueue(old=>old.filter(r=>r.startMs!==p.startMs||r.endMs!==p.endMs));setNotice("Reel verified for playback. Review actual framing, speech attribution and lip sync.");
  });
 }
 const mappingReady=ready&&!mediaPaused&&confirmed&&!!cameraA&&!!cameraB&&cameraA!==cameraB&&!!micA&&!!micB&&micA!==micB&&(!wide||wide!==cameraA&&wide!==cameraB)&&(mode!=="wide"||!!wide)&&!busy;
 const canPrepare=mappingReady&&reviewedRange;
 const batchStale=!!batch&&(!ready||!d||draftIdentity(d)!==expected.current||batch.expiresAt<=Date.now());
 const selection=d?.selection;
 const selectedRange=selection?.endTimestampMs!==undefined && selection.endTimestampMs>selection.timestampMs
  ? {startMs:selection.timestampMs,endMs:selection.endTimestampMs} : undefined;
 const rankingCurrent=!!ranking&&!!d&&ranking.episodeId===d.episodeId&&ranking.identity===draftIdentity(d)&&
  ranking.goal===rankGoal.trim()&&ranking.targetMs===requestedDuration*1000&&
  (ranking.selection ? rankSelection&&ranking.selection.startMs===selectedRange?.startMs&&ranking.selection.endMs===selectedRange?.endMs : !rankSelection||!selectedRange);
 function rank(action:"start"|"poll"|"discard",goal=rankGoal.trim(),seconds=requestedDuration){
  if(!invoke||!signedIn||action==="start"&&(!ready||!d||rankPending||!goal.trim()))return;
  void run(async g=>{
   if(action==="start"){setRanking(undefined);setShowAll(false);}
   const s=action==="start"&&d?await invoke({type:"reel-rank-start",episodeId:d.episodeId!,expectedIdentity:draftIdentity(d),goal:goal.trim(),selection:rankSelection && d.selection?.endTimestampMs ? {startMs:d.selection.timestampMs,endMs:d.selection.endTimestampMs}:undefined,targetMs:Math.max(5000,Math.min(60000,seconds*1000))}):await invoke({type:action==="poll"?"reel-rank-poll":"reel-rank-discard"});
   if(!live.current||g!==epoch.current)return;
   if(!s)throw Error("No ranking status returned.");
   setRankPending(!!s.reelRankPending);setRanking(s.reelRanking);
   if(s.error)throw Error(s.error);setNotice(s.notice);
  });
 }
 function prepareBatch(){
  if(!mappingReady||!d||!invoke||queue.length<2||queue.length>5)return;
  void run(async g=>{
   const identity=draftIdentity(d);expected.current=identity;setPlan(undefined);setBatch(undefined);setReceipt(undefined);
   const requests:ReelRequest[]=queue.map(c=>({episodeId:d.episodeId!,expectedIdentity:identity,startMs:c.startMs,endMs:c.endMs,cameraA,cameraB,micA,micB,wideCamera:wide||undefined,mode,syncConfirmed:true,captions,captionSize,enhanceAudio,speechAware:mode==="auto"&&speechAware,faceCenter:mode!=="wide"&&faceCenter,sourceBasis:editorCopies?"verified-editor-copy":"native-original"}));
   setNotice("Preparing exact distinct source intervals. No uploads.");
   const result=await invoke({type:"reel-batch-prepare",requests});
   if(!live.current||g!==epoch.current)return;
   if(!result||result.error||!result.reelBatch||result.reelBatch.episodeId!==d.episodeId||result.reelBatch.items.length!==requests.length||result.reelBatch.items.some(x=>x.plan.draftVersion!==d.version))throw Error(result?.error??"Batch proposal did not match the current draft.");
   setBatch(result.reelBatch);setNotice(result.notice);
  });
 }
 function renderBatch(){
  if(!batch||batchStale||batch.status!=="prepared"||!invoke)return;
  const current=batch;
  void run(async g=>{
   const result=await invoke({type:"reel-batch-render",id:current.id,hash:current.batchHash});
   if(!live.current||g!==epoch.current)return;
   if(!result||result.error||!result.reelBatch||result.reelBatch.id!==current.id||result.reelBatch.batchHash!==current.batchHash)throw Error(result?.error??"No exact batch result.");
   const finished=result.reelBatch;
   setBatch(finished);setHistory(result.reelReceipts??[]);
   setQueue(old=>old.filter(c=>!finished.items.some(i=>i.status==="completed"&&i.plan.startMs===c.startMs&&i.plan.endMs===c.endMs)));
   setNotice(result.notice);
  });
 }
 function search(message:string,goal:string,seconds:number){
   setRevisions({});recordTurn(message);
   setRankGoal(goal);setRequestedDuration(seconds);setAsked(old=>[...old,message]);setSelected(0);
   rank("start",goal,seconds);
 }
 useEffect(()=>{
   if(!conversation||!initialRequest||!ready||!d?.captions.length||firstSent.current||rankPending)return;
   const timer=window.setTimeout(()=>{
     firstSent.current=true;
     search(initialRequest,initialRequest.slice(0,500),requestedClipSeconds(initialRequest,requestedDuration));
   },0);
   return ()=>window.clearTimeout(timer);
 },[conversation,initialRequest,ready,d?.captions.length,rankPending]);
 const choices=rankingCurrent?(ranking?.choices??[]).map(c=>revisions[c.ref]??c):[];
 function followUp(input:string){
   const message=input.trim();
   if(!message||busy||rankPending||!ready||!d?.captions.length)return;
   setReply("");
   const action=/^(?:(play|preview|make|render|export|edit|use|choose|select)\s+)?(?:option |moment |clip |reel )?(it|this|that|one|two|three|four|[1-4])(?:\s+(?:one|clip|reel))?[.!]?$/i.exec(message);
   if(action){
     const key=action[2].toLowerCase(),number=({one:1,two:2,three:3,four:4} as Record<string,number>)[key]??Number(key);
     const index=Number.isFinite(number)?number-1:selected, choice=choices[index];
     if(!choice){setNotice("Choose one of the current moment suggestions first.");return;}
     setSelected(index);recordTurn(message,"Selected option "+(index+1)+".");setNotice("");
     const verb=action[1]?.toLowerCase();
     if(verb==="play"||verb==="preview")tools.onPreviewPassage?.(choice.startMs,choice.endMs);
     if(verb && ["make","render","export","edit"].includes(verb) && d.episodeId)
       tools.onSocialExport?.(d.episodeId,choice.startMs,choice.endMs,rankGoal,verb==="edit"?undefined:choice.text.split(/[.!?]/)[0].trim().slice(0,80)||"Episode highlight",choice.payoff);
     return;
   }
   const shorter=/\bshorter\b/i.test(message),longer=/\blonger\b/i.test(message);
   const seconds=requestedClipSeconds(message,shorter?Math.max(5,Math.round(requestedDuration*0.65)):longer?Math.min(60,Math.round(requestedDuration*1.5)):requestedDuration);
   if(choices.length && (shorter || /^(?:make|trim|cut) (?:it|this|that)(?: to)? \d+[\s-]*(?:s|sec|seconds?)\b/i.test(message)) && !/\b(?:find|another|different|new)\b/i.test(message)){
     const match=/\boption\s+(\d+)\b/i.exec(message);
     const index=match?Number(match[1])-1:selected,choice=choices[index];
     if(!choice){setNotice("Choose a moment from this list first.");return;}
     const duration=choice.endMs-choice.startMs;
     const target=requestedClipSeconds(message,Math.max(2,Math.round(duration*0.0007)))*1000;
     const revised=target<duration&&shorterReelChoice(choice,d.captions,target);
     if(!revised){recordTurn(message,"There isn’t a shorter caption boundary for that length. Try another moment or edit the passage in Review.");return;}
     setRevisions(old=>({...old,[choice.ref]:revised}));setSelected(index);setNotice("");
     recordTurn(message,"Option "+(index+1)+" now runs "+((revised.endMs-revised.startMs)/1000).toFixed(1)+" seconds. I kept its original ending.");return;
   }
   const goal=asked.length ? (rankGoal.slice(0,Math.max(0,485-message.length))+"; "+message).slice(-500) : message.slice(0,500);
   search(message,goal,seconds);
 }
 useEffect(()=>{
   const panel=conversationThread.current;
   if(!panel)return;
   const card=panel.querySelectorAll<HTMLElement>(".studio-ai-highlight")[selected];
   if(card)panel.scrollTop+=card.getBoundingClientRect().top-panel.getBoundingClientRect().top;
   else panel.scrollTop=panel.scrollHeight;
 },[selected,ranking,revisions,turns.length]);
 if(conversation)return <section className="studio-ai-local-chat" aria-label="Reel conversation">
   <div className="studio-ai-thread" ref={conversationThread}>
   {turns.map((t,i)=><article key={i} className={"studio-ai-message "+(t.who==="You"?"user":"assistant")}><strong>{t.who}</strong><p>{t.text}</p></article>)}
   {!signedIn?<p>Sign in to find moments with your private AI.</p>:!ready?<p role="status">Save this episode’s draft in Review to find moments.</p>:!d?.captions.length?<p>Open Captions and transcribe this episode to find spoken moments.</p>:!asked.length&&!choices.length?<p>What kind of moment are you looking for?</p>:null}
   {!asked.length&&ready&&!!d?.captions.length&&<div className="edit-replies">{briefIdeas.map(idea=><button type="button" key={idea.label} disabled={busy||rankPending} onClick={()=>followUp(idea.goal)}>{idea.label}</button>)}</div>}
   {(busy||rankPending)&&<p role="status">Finding moments in the episode transcript…</p>}
   {rankingCurrent&&!choices.length&&<p>I couldn’t find a strong match in those excerpts. Try another topic or length.</p>}
   {choices.map((c,i)=><article className="studio-ai-highlight" key={c.ref}><strong>Option {i+1} · {formatRecordingTime(c.startMs)}–{formatRecordingTime(c.endMs)}</strong><p>{c.text}</p><div className="edit-replies">
     {tools.onPreviewPassage&&<button type="button" onClick={()=>followUp("Play "+(i+1))}>Play moment</button>}{tools.onSocialExport&&<button type="button" onClick={()=>followUp("Make "+(i+1))}>Make this reel</button>}</div></article>)}
   {notice&&!busy&&!rankPending&&(!choices.length||!notice.includes("candidate clips selected"))&&<p role="status">{notice}</p>}
   {rankPending&&!busy&&<button type="button" onClick={()=>rank("poll")}>Check ranking</button>}
   </div>
   <form className="studio-ai-composer" onSubmit={e=>{e.preventDefault();followUp(reply);}}><textarea aria-label="Reel chat message" rows={1} maxLength={500} value={reply} onChange={e=>setReply(e.target.value)} placeholder={choices.length?"Try “shorter” or “make option 2”…":"Describe the moment you want…"} onKeyDown={e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();followUp(reply);}}}/><button type="submit" className="studio-ai-primary" disabled={!ready||!d?.captions.length||busy||rankPending||!reply.trim()}>Send</button></form>
 </section>;
 return <section className="studio-ai-local-chat studio-ai-reels" aria-label="AI portrait reels">
 <h3>Find a clip</h3>

 {!signedIn&&<p>Sign in to compare moments with your private AI.</p>}
 {!ready&&signedIn&&<p role="status">{tools.disabled?"Finish recording first.":tools.loading?"Loading current local sources.":tools.saveFailed?"Save failed. Retry Save in Review.":!tools.saved||d?.hasUnsavedChanges?"Save the current draft in Review before preparing a reel.":"Open a completed local episode in Review. Native sources or explicitly verified imported editor copies are supported."}</p>}
 {signedIn&&tools.onSaveDraft&&(!tools.saved||d?.hasUnsavedChanges)&&!tools.disabled&&!tools.loading&&d?.episodeId===tools.episode?.id&&<button type="button" disabled={busy} onClick={()=>void run(async()=>{await tools.onSaveDraft!();setNotice("Draft save completed; check the source range and prepare again.");})}>Save current draft</button>}

 <form className="studio-ai-memory-form" onSubmit={e=>{e.preventDefault();prepare();}}>
 <section className="clip-rank-conversation" aria-label="AI highlight ranking">{!d?.captions.length&&<p>In Review, open Captions and transcribe the episode or import subtitles to find spoken highlights.</p>}<label>What makes a good clip?<textarea rows={2} maxLength={500} value={rankGoal} disabled={busy||rankPending} onChange={e=>{briefEdited.current=true;setRankGoal(e.target.value);}} onKeyDown={e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();if(ready&&!busy&&!rankPending&&rankGoal.trim())void rank("start");}}}/></label>
 <div className="edit-replies" aria-label="Reel brief ideas">{briefIdeas.map(idea=><button type="button" key={idea.label} disabled={busy||rankPending} onClick={()=>{briefEdited.current=true;setRankGoal(idea.goal);}}>{idea.label}</button>)}</div>
 <details className="reel-preferences"><summary>Clip preferences · {requestedDuration} seconds</summary>
 {d?.selection?.endTimestampMs!==undefined && d.selection.endTimestampMs>d.selection.timestampMs && <label><input type="checkbox" checked={rankSelection} disabled={busy||rankPending} onChange={e=>setRankSelection(e.target.checked)}/> Rank only the selected passage</label>}<fieldset className="edit-replies"><legend>About how long?</legend>{[15,30,45,60].map(seconds=><button type="button" key={seconds} disabled={busy||rankPending} aria-pressed={requestedDuration===seconds} onClick={()=>{briefEdited.current=true;setRequestedDuration(seconds);}}>{seconds} seconds</button>)}</fieldset>
 <div className="edit-replies"><button type="button" disabled={!reelBriefKey||busy||rankPending||!rankGoal.trim()||(rememberedBrief?.goal===rankGoal.trim()&&rememberedBrief?.seconds===requestedDuration)} onClick={()=>rememberBrief()}>{rememberedBrief?.goal===rankGoal.trim()&&rememberedBrief?.seconds===requestedDuration?"Brief saved on this computer":"Remember my brief"}</button>{rememberedBrief&&<button type="button" disabled={busy||rankPending} onClick={()=>rememberBrief(true)}>Forget saved brief</button>}</div>
 </details><button type="button" className="studio-ai-primary" disabled={busy||!ready||!d?.captions.length||rankPending||!rankGoal.trim()} onClick={()=>rank("start")}>Find moments</button>{rankPending&&<><button type="button" disabled={busy} onClick={()=>rank("poll")}>Check ranking</button><button type="button" disabled={busy} onClick={()=>rank("discard")}>Discard ranking</button></>}{rankingCurrent&&ranking&&<>{ranking.choices.length===0&&<>
 <p>No strong match in those excerpts. Try another length or describe the moment you want.</p>
 {selectedRange&&tools.onPreviewPassage&&<button type="button" disabled={busy} onClick={()=>tools.onPreviewPassage?.(selectedRange.startMs,selectedRange.endMs)}>Play selected passage</button>}
 {selectedRange&&d?.episodeId&&tools.onSocialExport&&<button type="button" disabled={busy} onClick={()=>tools.onSocialExport?.(d.episodeId!,selectedRange.startMs,selectedRange.endMs)}>Edit selected passage</button>}
 </>}{ranking.choices.slice(0,showAll?undefined:1).map(c=><div className="studio-ai-highlight" key={c.ref}><strong>{formatRecordingTime(c.startMs)}–{formatRecordingTime(c.endMs)}</strong><p>{c.text}</p><details><summary>Why this moment?</summary><p>{c.reason}</p></details>{!tools.onSocialExport&&<button type="button" disabled={busy} onClick={()=>change(()=>{setStart(fmt(c.startMs));setEnd(fmt(c.endMs));setReviewedRange(false);})}>Use ranked range</button>}{tools.onPreviewPassage&&<button type="button" disabled={busy} onClick={()=>tools.onPreviewPassage?.(c.startMs,c.endMs)}>Play moment</button>}{tools.onSocialExport&&<button type="button" disabled={busy} onClick={()=>{if(d?.episodeId)tools.onSocialExport?.(d.episodeId,c.startMs,c.endMs,rankGoal,c.text.split(/[.!?]/)[0].trim().slice(0,80)||"Episode highlight",c.payoff);}}>Make this reel</button>}{tools.onSocialExport&&<button type="button" disabled={busy} onClick={()=>{if(d?.episodeId)tools.onSocialExport?.(d.episodeId,c.startMs,c.endMs,rankGoal,undefined,c.payoff);}}>Edit this clip</button>}{!mediaPaused&&<button type="button" disabled={busy||queue.length>=5||queue.some(q=>c.startMs<q.endMs&&q.startMs<c.endMs)} onClick={()=>{setBatch(undefined);setQueue(old=>[...old,c]);}}>Add ranked clip</button>}</div>)}{ranking.choices.length>1&&<button type="button" onClick={()=>setShowAll(!showAll)}>{showAll?"Show first moment":"Show "+(ranking.choices.length-1)+" more"}</button>}</>}{ranking&&!rankingCurrent&&<p>Choose Find moments to rank clips for this request.</p>}</section>
 <details className="reel-extra-tools"><summary>More clip tools</summary>
 {signedIn&&d?.episodeId&&m?.episodeId===d.episodeId&&<button type="button" disabled={busy||!invoke||tools.disabled||tools.loading} onClick={()=>void run(async g=>{const s=await invoke?.({type:"reel-history",episodeId:d.episodeId!});if(!s||s.error)throw Error(s?.error??"Reel recovery unavailable.");if(!live.current||g!==epoch.current)return;setHistory((s.reelReceipts??[]).filter(r=>r.episodeId===d.episodeId));setReceipt(undefined);setNotice(s.notice);})}>Recover saved reels</button>}
 <details className="studio-clip-manual"><summary>Choose a source range</summary>
 <div className="studio-ai-reel-range"><label>Start (seconds)<input type="number" min="0" step="0.1" value={start} disabled={busy} onChange={e=>change(()=>{setStart(e.target.value);setReviewedRange(false);})}/></label><label>End (seconds)<input type="number" min="0" step="0.1" value={end} disabled={busy} onChange={e=>change(()=>{setEnd(e.target.value);setReviewedRange(false);})}/></label></div>
 {tools.onSocialExport&&<button type="button" disabled={busy||!localReady||!start.trim()||!end.trim()||Number(start)<0||Number(end)<=Number(start)||Number(end)*1000>(d?.durationMs??0)} onClick={()=>{if(d?.episodeId)tools.onSocialExport?.(d.episodeId,Math.round(Number(start)*1000),Math.round(Number(end)*1000),rankGoal);}}>Open range in Social clip export</button>}
 <button type="button" onClick={useSelection} disabled={busy||!localReady}>Use selected timeline range</button>
</details>
 <details><summary>Search transcript text</summary><label>Find a reel moment in saved captions<input type="search" maxLength={160} value={query} disabled={busy||!ready} onChange={e=>setQuery(e.target.value)} placeholder="Enter a phrase or subject mentioned"/></label>
 {query.trim()&&ready&&<div><small>Literal caption context around the requested duration. Review the source and creative quality; no semantic ranking or invented speech.</small>{!candidates.length&&<p>No distinct matching caption ranges of 2–120 seconds.</p>}{candidates.map(c=><div className="studio-ai-highlight" key={c.startMs+":"+c.endMs}><p>{fmt(c.startMs)}–{fmt(c.endMs)}s · {c.text}</p><button type="button" disabled={busy} onClick={()=>change(()=>{setStart(fmt(c.startMs));setEnd(fmt(c.endMs));setReviewedRange(false);setPriorReelId(undefined);})}>Use this range</button><button type="button" disabled={busy||queue.length>=5||queue.some(q=>c.startMs<q.endMs&&q.startMs<c.endMs)} onClick={()=>{setBatch(undefined);setQueue(old=>[...old,c]);}}>Add to reel queue</button></div>)}</div>}
 </details>
 <details><summary>Verified production tools</summary>
 <label className="studio-ai-checkbox"><input type="checkbox" checked={reviewedRange} disabled={busy||!ready} onChange={e=>change(()=>setReviewedRange(e.target.checked))}/>I reviewed this exact source range.</label>
 {!!queue.length&&<details open><summary>Selected reel queue ({queue.length})</summary><small>Review the exact plan for each clip. You can approve a batch once, then Studio renders and verifies each reel separately.</small>{queue.map(c=><div className="studio-ai-highlight" key={c.startMs+":"+c.endMs}><p>{fmt(c.startMs)}–{fmt(c.endMs)}s · {c.text}</p><button type="button" disabled={busy} onClick={()=>change(()=>{setStart(fmt(c.startMs));setEnd(fmt(c.endMs));setReviewedRange(false);setPriorReelId(undefined);})}>Prepare this selection</button><button type="button" disabled={busy} onClick={()=>{setBatch(undefined);setQueue(old=>old.filter(q=>q!==c));}}>Remove</button></div>)}{queue.length>=2&&<button type="button" className="studio-ai-primary" disabled={!mappingReady} onClick={prepareBatch}>Prepare {queue.length} reels as one batch</button>}</details>}
 <button type="button" disabled={busy||!ready} onClick={()=>{const pairs=cameras.flatMap(c=>{const matches=mics.filter(a=>a.id===c.pairedAudioId);return matches.length===1?[{camera:c.id,mic:matches[0].id}]:[];});if(pairs.length!==2||pairs[0].mic===pairs[1].mic){setNotice("No unique recorded camera/microphone pairing was found. Select the pairs manually.");return;}change(()=>{setCameraA(pairs[0].camera);setMicA(pairs[0].mic);setCameraB(pairs[1].camera);setMicB(pairs[1].mic);setConfirmed(false);});setNotice("Suggested from recorded pair metadata. Verify the pairings and sync before preparing.");}}>Suggest recorded pairings</button>
 <StudioAiQuestions busy={busy} questions={[
   {label:"Speaker A camera",prompt:"Which camera shows the first speaker?",value:cameraA,choices:cameras,answer:id=>change(()=>{setCameraA(id);setConfirmed(false);})},
   {label:"Speaker A mic",prompt:"Which microphone recorded the first speaker?",value:micA,choices:mics,answer:id=>change(()=>{setMicA(id);setConfirmed(false);})},
   {label:"Speaker B camera",prompt:"Which camera shows the second speaker?",value:cameraB,choices:cameras.filter(c=>c.id!==cameraA),answer:id=>change(()=>{setCameraB(id);setConfirmed(false);})},
   {label:"Speaker B mic",prompt:"Which microphone recorded the second speaker?",value:micB,choices:mics.filter(m=>m.id!==micA),answer:id=>change(()=>{setMicB(id);setConfirmed(false);})},
   {label:"Wide angle",prompt:"Is there a separate two-person wide shot?",value:wide,choices:[...cameras.filter(c=>c.id!==cameraA&&c.id!==cameraB),{id:"",label:"No separate wide angle"}],answer:id=>change(()=>{setWide(id);setConfirmed(false);})},
   {label:"Direction",prompt:"How should the reel switch shots?",value:mode,choices:[{id:"auto",label:"Follow the conversation"},{id:"stack",label:"Stack both cameras"},{id:"speaker-a",label:"Focus on speaker A"},{id:"speaker-b",label:"Focus on speaker B"},...(wide?[{id:"wide",label:"Use the wide shot"}]:[])],answer:id=>change(()=>setMode(id as ReelMode))}
 ]}/>
 <label className="studio-ai-checkbox"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>change(()=>setConfirmed(e.target.checked))}/>I verified the camera/mic pairings and sync in Review.</label>
 <label className="studio-ai-checkbox"><input type="checkbox" checked={captions} disabled={busy} onChange={e=>change(()=>setCaptions(e.target.checked))}/>Burn in saved captions</label>
 {captions&&<label>Caption size<select value={captionSize} disabled={busy} onChange={e=>change(()=>setCaptionSize(e.target.value as ReelCaptionSize))}><option value="standard">Standard brand</option><option value="compact">Compact brand</option></select></label>}
 {mode!=="wide"&&<label className="studio-ai-checkbox"><input type="checkbox" checked={faceCenter} disabled={busy} onChange={e=>change(()=>setFaceCenter(e.target.checked))}/>Automatic face centering (Windows local detector, up to 60 seconds)</label>}
 {mode==="auto"&&<label className="studio-ai-checkbox"><input type="checkbox" checked={speechAware} disabled={busy} onChange={e=>change(()=>setSpeechAware(e.target.checked))}/>Use installed local Whisper for speech-aware camera switching</label>}
 <label className="studio-ai-checkbox"><input type="checkbox" checked={editorCopies} disabled={busy} onChange={e=>change(()=>setEditorCopies(e.target.checked))}/>Allow verified imported editor copies (not full-quality original render)</label>
 <label className="studio-ai-checkbox"><input type="checkbox" checked={enhanceAudio} disabled={busy} onChange={e=>change(()=>setEnhanceAudio(e.target.checked))}/>Normalize loudness to saved episode target (verify actual LUFS/true peak)</label>
 <small>Saved microphone noise reduction, EQ and compression apply to reels. Normalization can hold an output that misses the measured target.</small>
 <small>2–120 seconds; 0.1s source boundaries. Automatic shots use adaptive microphone activity, not certified speaker or reaction detection. Crops and bounded gain/brightness follow saved track settings.</small>
 <button className="studio-ai-primary" type="submit" disabled={!canPrepare}>Prepare reel</button>
 </details> {mediaPaused&&<p role="status">AI rendering is paused for this workspace. You can rank caption excerpts and export your selected clip locally.</p>}</details></form>
 {busy&&<div role="status"><p>{progress?.phase==="validating"?"Checking output and originals":progress?.phase==="rendering"?"Rendering portrait video":"Checking source or approval"}{progress?.phase==="rendering"?" · "+Math.round(progress.progress)+"%":""}</p>{progress?.phase==="rendering"&&<progress aria-label="Reel render progress" value={progress.progress} max={100}/>}<button type="button" disabled={!directInvoke} onClick={()=>{void directInvoke?.({type:"reel-cancel"}).catch(()=>undefined);setNotice("Cancellation requested.");}}>Cancel reel processing</button></div>}
 {batch&&<section className="studio-ai-card"><strong>Exact reel batch · {batch.items.length} clips</strong><p>{batch.status==="finished"?batch.items.filter(i=>i.status==="completed").length+" verified outputs; remaining items need review.":"Review each source interval, caption and camera choice before approving."}</p>{batch.items.map((i,index)=><details key={i.plan.id} open={batch.status==="finished"}><summary>Reel {index+1}: {fmt(i.plan.startMs)}–{fmt(i.plan.endMs)}s · {i.status}</summary>{i.plan.shots.map((s,j)=><p key={j}>{fmt(s.startMs)}–{fmt(s.endMs)}s · {layoutLabel[s.layout]} — {s.reason}</p>)}{i.plan.captions.map((c,j)=><p key={j}>{fmt(c.startMs)}–{fmt(c.endMs)}s: {c.text}</p>)}<small>{i.plan.sourceBasis} · {i.plan.captionSize} captions {i.plan.mastering?"· mastered":""}</small><code>{i.plan.planHash}</code>{i.message&&<p role="status">{i.message}</p>}{i.receipt&&<button type="button" disabled={busy} onClick={()=>setReceipt(i.receipt)}>View verified reel</button>}</details>)}{batch.status==="prepared"&&<button type="button" className="studio-ai-primary" disabled={busy||batchStale} onClick={renderBatch}>Approve & render all {batch.items.length} reels</button>}{batchStale&&batch.status==="prepared"&&<p>Draft changed or batch expired; prepare again.</p>}<small>Failed/cancelled items remain in the queue for new review and approval. Completed exports are not overwritten.</small></section>}
 {plan&&<section className="studio-ai-card"><strong>Exact portrait reel plan</strong>{plan.sourceBasis==="verified-editor-copy"&&<small>Editor-copy source clock; protected original hashes verified. Output does not claim original-resolution or original-clock equivalence.</small>}<small>{fmt(plan.endMs-plan.startMs)}s · {plan.width} × {plan.height} · {plan.fps} FPS</small><div className="studio-ai-reel-shot-strip">{plan.shots.map((s,i)=><span key={i} title={layoutLabel[s.layout]} style={{flexGrow:s.endMs-s.startMs}}>{s.layout==="stack"?"A+B":s.layout==="wide"?"W":s.layout==="speaker-a"?"A":"B"}</span>)}</div>{plan.shots.map((s,i)=><p key={i}>{fmt(s.startMs)}–{fmt(s.endMs)}s · {layoutLabel[s.layout]}<br/><small>{s.reason}</small></p>)}{plan.faceTracks?.map(t=><p key={t.cameraId}>{t.cameraId}: {t.singleFaceSamples}/{t.sampleCount} unambiguous face samples · smooth portrait geometry, not face identity.</p>)}{plan.speechEvidence&&<p>Speech-aware direction: {plan.speechEvidence.intervalsA.length} A / {plan.speechEvidence.intervalsB.length} B recognized intervals. Review attribution; not Pyannote speaker identity.</p>}{plan.mastering&&<p>Mastering target {plan.mastering.targetLufs} LUFS · {plan.mastering.truePeakDb} dBTP</p>}<p>{plan.captions.length} caption cues · {plan.captionSize??"standard"} size · continuous two-mic audio</p>{!!plan.captionReview?.concerns.length&&<p role="status">{plan.captionReview.concerns.length} caption readability/dialogue concerns. Review text and listen to original speech; no words were automatically rewritten.</p>}<details><summary>Review caption text and source evidence</summary>{plan.captions.map((c,i)=><p key={i}>{fmt(c.startMs)}–{fmt(c.endMs)}s: {c.text}</p>)}<small>Caption timing rounded to centiseconds; frame boundaries are exact. No automatic ASR or reaction claims.</small>{plan.captionReview?.concerns.map((c,i)=><p key={i}>{fmt(c.start_ticks/90)}–{fmt(c.end_ticks/90)}s · {c.kind.replaceAll("_"," ")}</p>)}<code>{plan.planHash}</code>{plan.sourceChecks.map(x=><p key={x.id}>{x.id} · offset {x.offsetMs}ms · {x.kind==="audio"?"gain "+(x.gain??1)+"×":"brightness "+(x.brightness??0)} · <code>{x.sha256}</code></p>)}</details>{stale&&<p>Draft or plan changed. Prepare again.</p>}<button type="button" className="studio-ai-primary" disabled={stale||busy} onClick={render}>Approve & render reel</button><button type="button" disabled={busy} onClick={()=>setPlan(undefined)}>Discard proposal</button></section>}
 {receipt&&<section className="studio-ai-card"><strong>Rendered portrait reel</strong><video controls playsInline preload="metadata" src={receipt.playbackUrl}/><p>{fmt(receipt.durationMs)}s · {receipt.shotCount} shots · {receipt.captionCount} captions · {(receipt.bytes/1048576).toFixed(1)} MB</p><small>Technically verified. Review the actual picture, audio, speaker attribution and lip sync before publishing.</small>{receipt.loudness&&<p>Measured mastering: {receipt.loudness.integratedLufs} LUFS · {receipt.loudness.truePeakDb} dBTP. {receipt.loudness.withinTolerance?"Within configured tolerance.":"Review required."}</p>}{receipt.audioAssessment&&<div role="status">{receipt.audioAssessment.measurement==="sample-dbfs"?<p>Decoded mix: {receipt.audioAssessment.meanDbfs} dBFS mean · {receipt.audioAssessment.peakDbfs} dBFS sample peak. Not LUFS or true peak.</p>:<p>Audio level measurement unavailable.</p>}{receipt.audioAssessment.flags.map(flag=><p key={flag}>{flag==="quiet-mix"?"Quiet output: listen before publishing.":flag==="revision-quieter"?"This revision is at least 3 dB quieter than its prior measured mix.":flag==="peak-near-full-scale"?"Sample peak near full scale: inspect clipping.":"Audio level review required."}</p>)}</div>}{receipt.revisionSource&&<div className="studio-ai-memory-form"><label>Revise this reel<input maxLength={200} value={revisionText} onChange={e=>setRevisionText(e.target.value)} placeholder="Make it 10 seconds"/></label><button type="button" disabled={!ready||busy||!revisionText.trim()} onClick={()=>{try{const r=reviseReelSelection(revisionText,receipt.revisionSource!);change(()=>{setStart(fmt(r.startMs));setEnd(fmt(r.endMs));setCameraA(r.cameraA);setCameraB(r.cameraB);setMicA(r.micA);setMicB(r.micB);setWide(r.wideCamera??"");setMode(r.mode);setCaptions(r.captions);setCaptionSize(r.captionSize??"standard");setEnhanceAudio(!!r.enhanceAudio);setEditorCopies(r.sourceBasis==="verified-editor-copy");setSpeechAware(!!r.speechAware);setFaceCenter(!!r.faceCenter);setConfirmed(false);setReviewedRange(false);setPriorReelId(receipt.id);setRevisionText("");});setNotice("Revision prepared from the previous exact reel settings. Review the range and confirm sync before approving a new render.");}catch(e){setNotice(e instanceof Error?e.message:"Unsupported revision.");}}}>Prepare revised settings</button></div>}<button type="button" disabled={busy} onClick={()=>void run(async()=>{const s=await invoke?.({type:"reel-open",id:receipt.id});if(s?.error)throw Error(s.error);})}>Open export folder</button></section>}
 {history.length>0&&<details><summary>Past production jobs</summary>
 {signedIn&&history.some(r=>r.id!==receipt?.id)&&<details><summary>Previous verified reels</summary>{history.filter(r=>r.id!==receipt?.id).map(r=><div className="studio-ai-highlight" key={r.id}><p>{fmt(r.durationMs)}s · {r.shotCount} shots · {r.id.slice(0,8)}</p><button type="button" disabled={busy||!ready} onClick={()=>{setReceipt(r);setNotice("Existing output selected. Preparing a new reel never replaces this file.");}}>View reel</button></div>)}<small>New scoped local receipts can be recovered after restart. Legacy receipts are held. Every recovered file is decoded and checked; prior approval is not restored.</small></details>}
</details>}
 {notice&&!(rankingCurrent&&notice.includes("candidate clips selected"))&&<p role="status">{notice}</p>}
 </section>;
}
