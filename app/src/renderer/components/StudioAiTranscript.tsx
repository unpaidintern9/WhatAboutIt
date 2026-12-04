import {useState,useEffect} from "react";
import type {StudioAiCommand,StudioAiSnapshot} from "../../shared/studio-ai";
const time=(n:number)=>{const s=Math.floor(n/90000);return Math.floor(s/60)+":"+String(s%60).padStart(2,"0");};
export function StudioAiTranscript({state,busy,act,ask}:{state:StudioAiSnapshot;busy:boolean;act:(command:StudioAiCommand)=>void;ask:(text:string)=>void}){
 const a=state.analysis,[parent,setParent]=useState(""),[query,setQuery]=useState(""),[visible,setVisible]=useState(50);
 useEffect(()=>{setParent("");setQuery("");setVisible(50);},[a?.id,a?.revision]);
 if(!a?.transcriptParents.length)return null;
 const t=state.transcript?.episodeId===a.id&&state.transcript.revision===a.revision&&state.transcript.parentId===parent?state.transcript:undefined;
 const matches=(t?.rows??[]).filter(r=>r.text.toLowerCase().includes(query.toLowerCase()));
 return <details className="studio-ai-evidence"><summary>Verified transcript</summary><small>Read retained source windows; no new inference. Select exact spoken evidence for a new review plan.</small><div className="studio-ai-inline"><select aria-label="Transcript source window" value={parent} onChange={e=>{setParent(e.target.value);setVisible(50);}}><option value="">Select a source window</option>{a.transcriptParents.map(p=><option key={p.id} value={p.id}>{time(p.startTicks)}–{time(p.startTicks+p.durationTicks)}</option>)}</select><button type="button" disabled={busy||!parent} onClick={()=>act({type:"transcript-page",parentId:parent})}>Load</button></div>
 {t&&<><label>Search loaded transcript<input type="search" value={query} onChange={e=>{setQuery(e.target.value);setVisible(50);}}/></label><small>{t.rows.length} verified intervals · {t.reusedPages} reused pages · {t.rejectedPages} excluded pages</small>{matches.slice(0,visible).map(r=><div className="studio-ai-reel" key={r.id}><span>{time(r.startTicks)}–{time(r.endTicks)} · {r.text}</span><button type="button" disabled={busy} onClick={()=>ask("Prepare an exact review plan for this verified source passage ("+time(r.startTicks)+"–"+time(r.endTicks)+"): "+r.text.slice(0,2400)+". Preserve original speech; recheck source timing before processing.")}>Use passage</button></div>)}{matches.length>visible&&<button type="button" onClick={()=>setVisible(x=>x+50)}>Show more</button>}{t.nextCursor!==undefined&&<button type="button" disabled={busy} onClick={()=>act({type:"transcript-page",parentId:parent,cursor:t.nextCursor})}>Load next page</button>}</>}
 </details>;
}
