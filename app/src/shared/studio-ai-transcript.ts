import {record,rows,ticks,digest,hexId,string} from "./studio-ai-production";
export type CloudTranscriptParent={id:string;startTicks:number;durationTicks:number};
export type CloudTranscriptRow={id:string;startTicks:number;endTicks:number;text:string};
export type CloudTranscriptState={episodeId:string;revision:string;parentId:string;rows:CloudTranscriptRow[];nextCursor?:number;rejectedPages:number;reusedPages:number};
export function transcriptParents(value:unknown):CloudTranscriptParent[]{
 const a=record(value),duration=a.duration_ticks;
 if(!ticks(duration)||duration<=0)return [];
 return rows(a.parents).flatMap(p=>hexId(p.episode_id)&&["succeeded","paused","running"].includes(string(p.status))&&ticks(p.source_start_ticks)&&ticks(p.duration_ticks)&&p.duration_ticks>0&&p.source_start_ticks+p.duration_ticks<=duration&&rows(a.segments).some(s=>s.episode_id===p.episode_id&&digest(record(record(s.transcript).receipt).sha256))?[{id:p.episode_id,startTicks:p.source_start_ticks,durationTicks:p.duration_ticks}]:[]).sort((x,y)=>x.startTicks-y.startTicks).slice(0,64);
}
export function mapVerifiedPage(analysis:unknown,parentId:string,value:unknown){
 const a=record(analysis),p=rows(a.parents).find(x=>x.episode_id===parentId),page=record(value),tr=record(page.transcript),w=record(tr.source_mapping),clock=record(w.clock);
 if(!p||!ticks(p.source_start_ticks)||!ticks(p.duration_ticks)||!ticks(a.duration_ticks)||!ticks(page.segment_index)||w.index!==page.segment_index||w.scale!==1||!ticks(clock.numerator)||clock.numerator<1||clock.numerator!==clock.denominator||clock.offset_ticks!==-p.source_start_ticks)return;
 const seg=rows(a.segments).find(s=>s.episode_id===parentId&&s.index===page.segment_index),receipt=record(record(seg?.transcript).receipt),reported=record(page.receipt);
 if(!seg||!digest(receipt.sha256)||!ticks(receipt.bytes)||receipt.bytes<1||reported.sha256!==receipt.sha256||reported.bytes!==receipt.bytes)return;
 const track=rows(p.clock_mappings).find(t=>t.track_id===page.track_id);
 if(!track||track.clock_mode!=="linear"||track.offset_ticks!==-p.source_start_ticks||!ticks(w.master_start_ticks)||!ticks(w.master_end_ticks)||w.master_end_ticks<=w.master_start_ticks||w.master_end_ticks>p.duration_ticks||seg.start_ticks!==p.source_start_ticks+w.master_start_ticks||seg.end_ticks!==p.source_start_ticks+w.master_end_ticks||!ticks(seg.end_ticks)||seg.end_ticks>a.duration_ticks)return;
 const out:CloudTranscriptRow[]=[];
 for(const r of rows(tr.intervals)){
  if(r.id==="utterance")continue;
  if(typeof r.text!=="string"||!r.text.trim()||!ticks(r.start_ticks)||!ticks(r.end_ticks)||r.start_ticks<w.master_start_ticks||r.end_ticks>w.master_end_ticks||r.end_ticks<=r.start_ticks)return;
  out.push({id:parentId+":"+page.segment_index+":"+String(r.id),startTicks:p.source_start_ticks+r.start_ticks,endTicks:p.source_start_ticks+r.end_ticks,text:r.text});
 }
 out.sort((x,y)=>x.startTicks-y.startTicks||x.endTicks-y.endTicks);
 if(out.some((x,i)=>i>0&&x.startTicks<out[i-1].endTicks))return;
 return {rows:out,reused:tr.inference_executed===false};
}
export function mergeVerifiedTranscript(previous:CloudTranscriptRow[],incoming:CloudTranscriptRow[]){
 return [...new Map([...previous,...incoming].map(r=>[r.id,r])).values()].sort((a,b)=>a.startTicks-b.startTicks||a.endTicks-b.endTicks);
}
