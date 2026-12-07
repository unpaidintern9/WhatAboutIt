import { useEffect,useState } from "react";
import type { TimelineDraft } from "../../shared/timeline";
import type { ReviewMediaInventory } from "../../shared/review-media";
import type { LocalTranscriptionResult } from "../../shared/local-transcription";
import type { LocalAiEdit } from "../../shared/studio-ai-local-edit";
import type {LocalProposal} from "../../shared/studio-ai-local-planner";
import type {LocalPlanAuthorization,LocalPlanReceipt} from "../../shared/studio-ai-v26-types";
import type {ReviewMediaTreatmentPreview} from "../../shared/review-media";
type Episode={id:string;title:string};
export type LocalToolsProps={episode?:Episode;episodes:Episode[];draft?:TimelineDraft;media?:ReviewMediaInventory;loading:boolean;disabled:boolean;saved?:boolean;saveFailed?:boolean;appVersion?:string;onUndoDraft?:(expectedRevision:number)=>number;onSaveDraft?:()=>Promise<void>;onApplyVerified?:(authorization:LocalPlanAuthorization)=>LocalPlanReceipt;onOpen:(id:string)=>Promise<void>;onChoose?:()=>Promise<void>;onApply:(edit:LocalAiEdit)=>void;onApplyProposal?:(proposal:LocalProposal)=>number;onPreviewProposal?:(proposal:LocalProposal)=>Promise<ReviewMediaTreatmentPreview>;onTranscribe?:()=>Promise<LocalTranscriptionResult>;onCancel?:()=>Promise<void>;onVerify?:()=>Promise<string>;onPreviewPassage?:(startMs:number,endMs:number)=>void;onSocialExport?:(episodeId:string,startMs:number,endMs:number,brief?:string,renderTitle?:string,payoff?:string)=>void;onReview:()=>void;onAsk?:(text:string)=>void};
export function StudioAiLocalTools({episode,episodes,draft,media,loading,disabled,onOpen,onChoose,onApply,onTranscribe,onCancel,onVerify,onReview,onAsk}:LocalToolsProps){
  const [search,setSearch]=useState("");
  const [selected,setSelected]=useState("");
  const [amount,setAmount]=useState(20);
  const [time,setTime]=useState(0);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState("");
  const [transcript,setTranscript]=useState<{episodeId:string;version:number;result:LocalTranscriptionResult}>();
  useEffect(()=>{setSelected("");setTranscript(undefined);setNotice("");},[episode?.id]);
  const ready=!!episode&&draft?.episodeId===episode.id&&media?.episodeId===episode.id&&!loading;
  const assets=ready&&media?[media.program,...media.cameras,...media.audio]:[];
  const asset=assets.find(a=>a.id===selected);
  const track=draft?.tracks.find(t=>t.sourceAssetId===asset?.id);
  const blocked=disabled||busy||loading;
  const cues=ready?draft?.captions??[]:[];
  const shown=cues.filter(c=>c.text.toLowerCase().includes(search.toLowerCase())).slice(0,60);
  async function run(action:()=>Promise<void>){if(blocked)return;setBusy(true);setNotice("");try{await action();}catch(e){setNotice(e instanceof Error?e.message:"Local operation unavailable.");}finally{setBusy(false);}}
  function apply(edit:LocalAiEdit,description:string){if(blocked||!window.confirm(description+"? This changes only the editable draft; Undo is available in Review."))return;try{onApply(edit);setNotice("Draft updated through the existing Studio save queue. Review the change before export.");}catch(e){setNotice(e instanceof Error?e.message:"Local edit unavailable.");}}
  return <section className="studio-ai-card studio-ai-local" aria-label="Local episode tools">
    <div className="studio-ai-card-heading"><div><small>On this computer</small><h3>Local recordings</h3></div><button type="button" disabled={!ready||blocked} onClick={onReview}>Open Review</button></div>
    <p className="studio-ai-subtle">Uses the Studio's existing library and media tools. Files stay local; cloud processing is separate.</p>
    <label>Episode<select value={episode?.id??""} disabled={blocked} onChange={e=>{const id=e.target.value;if(id)void run(()=>onOpen(id));}}><option value="">Choose a local episode</option>{episodes.map(row=><option key={row.id} value={row.id}>{row.title}</option>)}</select></label>
    {onChoose&&<button type="button" disabled={blocked} onClick={()=>void run(onChoose)}>Open episode folder</button>}
    {loading&&<p role="status">Loading local tracks…</p>}
    {ready&&draft&&episode&&media&&<>
      <details open><summary>Recordings ({assets.length})</summary><div className="studio-ai-track-list">{assets.map(a=><button type="button" key={a.id} aria-pressed={a.id===selected} onClick={()=>{setSelected(a.id);setAmount(a.kind==="audio"?20:0);}}>{a.label}<small>{a.status==="ready"?"Ready":a.status}</small></button>)}</div>
      {asset?.status==="ready"&&asset.playbackUrl&&(asset.kind==="audio"?<audio key={asset.id} controls preload="none" src={asset.playbackUrl}/>:<video key={asset.id} controls preload="metadata" src={asset.playbackUrl}/>)}
      {track&&asset?.sourceVersion&&asset.status==="ready"&&<div className="studio-ai-tools"><label>{asset.kind==="audio"?"Noise reduction":"Brightness"}<input type="number" min={asset.kind==="audio"?0:-100} max={100} value={amount} onChange={e=>setAmount(Number(e.target.value))}/></label><button type="button" disabled={blocked} onClick={()=>apply({kind:asset.kind==="audio"?"audio":"video",episodeId:episode.id,draftVersion:draft.version,trackId:track.id,assetId:asset.id,sourceVersion:asset.sourceVersion!,amount},"Apply existing local track adjustment")}>Apply to draft</button>{track.kind==="camera"&&<><label>Switch camera at (sec)<input type="number" min={0} max={draft.durationMs/1000} step=".1" value={time} onChange={e=>setTime(Number(e.target.value))}/></label><button type="button" disabled={blocked} onClick={()=>apply({kind:"camera",episodeId:episode.id,draftVersion:draft.version,trackId:track.id,assetId:asset.id,sourceVersion:asset.sourceVersion!,timestampMs:Math.round(time*1000)},"Use selected local camera")}>Add camera cut</button></>}</div>}
      {onVerify&&<button type="button" disabled={blocked} onClick={()=>void run(async()=>{setNotice(await onVerify());})}>Verify originals</button>}</details>
      <details><summary>Transcript & editing ({cues.length} captions)</summary><div className="studio-ai-tools">{onTranscribe&&<button type="button" disabled={blocked} onClick={()=>void run(async()=>{const result=await onTranscribe();setTranscript({episodeId:episode.id,version:draft.version,result});setNotice("Transcription returned. Review before applying captions.");})}>Transcribe locally</button>}{busy&&onCancel&&<button type="button" onClick={()=>void onCancel()}>Cancel transcription</button>}</div>
      {transcript&&<div><p>{transcript.result.cues.length} timed captions ready. Existing captions are unchanged.</p><button type="button" disabled={blocked} onClick={()=>apply({kind:"captions",episodeId:transcript.episodeId,draftVersion:transcript.version,cues:transcript.result.cues},"Replace local draft captions")}>Apply captions</button></div>}
      <label>Search transcript<input type="search" value={search} onChange={e=>setSearch(e.target.value)}/></label>
      <p className="studio-ai-subtle">{shown.length} of {cues.filter(c=>c.text.toLowerCase().includes(search.toLowerCase())).length} matching local captions shown.</p>
      {shown.map(c=><div className="studio-ai-reel" key={c.id}><span>{(c.startMs/1000).toFixed(1)}s · {c.text}</span><button type="button" disabled={blocked} onClick={()=>apply({kind:"cut",episodeId:episode.id,draftVersion:draft.version,cue:c},"Remove this exact local caption interval")}>Cut</button>{onAsk&&<button type="button" disabled={blocked} onClick={()=>{if(window.confirm("Put this caption text into the AI composer for your review? Sending it will share only the selected text with the AI service."))onAsk("Suggest edits to this selected local transcript excerpt without assuming access to its media: "+c.text.slice(0,3000));}}>Ask AI</button>}</div>)}
      </details>
    </>}
    {!loading&&episode&&!ready&&<p>Open a completed local episode to access its recordings and editable timeline.</p>}
    {notice&&<p role="status">{notice}</p>}
  </section>;
}
