/** Explicit local editing grammar. No model inference, network, arbitrary filesystem paths or automatic writes. */
import type { TimelineDraft,TimelineCaptionCue } from "./timeline";
import type { ReviewMediaInventory } from "./review-media";
import {commitTimelineDraftChange,updateTimelineCaption,getTimelineKeepRanges,applyTimelineEdit,setTimelineRange,updateTimelineTrackMix} from "./timeline";
import {applyLocalAiEdit,type LocalAiEdit} from "./studio-ai-local-edit";
type CaptionTextEdit={kind:"caption-text";episodeId:string;draftVersion:number;cue:TimelineCaptionCue;text:string};
type RangeCut={kind:"range-cut";episodeId:string;draftVersion:number;startMs:number;endMs:number};
type GainEdit={kind:"gain";episodeId:string;draftVersion:number;trackId:string;assetId:string;sourceVersion:string;amount:number};
export type LocalAction=LocalAiEdit|CaptionTextEdit|RangeCut|GainEdit;
export type LocalProposal={episodeId:string;draftVersion:number;actions:LocalAction[];labels:string[];request:string;sourceIdentity:string};
export type LocalAnswer={message:string;proposal?:LocalProposal;needsModel?:boolean};
const normal=(s:string)=>s.toLowerCase().replace(/\bone\b/g,"1").replace(/\btwo\b/g,"2").replace(/\bthree\b/g,"3").replace(/[^a-z0-9]+/g," ").trim();
const clock=(ms:number)=>Math.floor(ms/60000)+":"+String(Math.floor(ms/1000)%60).padStart(2,"0");
const error=(message:string):LocalAnswer=>({message});
const assets=(media:ReviewMediaInventory)=>[media.program,...media.cameras,...media.audio];
export function localIdentity(media:ReviewMediaInventory){return JSON.stringify(assets(media).map(a=>[a.id,a.sourceVersion??null,a.status,a.durationMs??null,a.sizeBytes??null]));}
function resolveTrack(draft:TimelineDraft,media:ReviewMediaInventory,name:string,kind:"audio"|"video"){
 const target=normal(name).replace(/^(the|my) /,"").replace(/ s microphone$/," mic").replace(/ s mic$/," mic").replace(/ microphone$/," mic");
 const found=draft.tracks.flatMap(track=>{
  if(kind==="audio"?track.kind!=="microphone":track.kind!=="camera"&&track.kind!=="program")return [];
  const asset=assets(media).find(a=>a.id===track.sourceAssetId);
  if(!asset||asset.status!=="ready"||!asset.sourceVersion||!track.includedInProgram)return [];
  const names=[normal(track.label),normal(track.id),normal(asset.label),normal(asset.id)].map(n=>n.replace(/ microphone$/," mic"));
  return names.includes(target)||target==="guest mic"&&asset.id==="guest-mic"||target==="morgan mic"&&asset.id==="morgan-mic"?[{track,asset}]:[];
 });
 return found.length===1?found[0]:undefined;
}
const sourceTime=(v:string)=>{const s=v.split(":").map(Number);if(s.some(x=>!Number.isFinite(x)||x<0)||s.length>3||s.length>1&&s.slice(1).some(x=>x>=60))return NaN;const ms=s.reduce((n,x)=>n*60+x,0)*1000,rounded=Math.round(ms);return Number.isSafeInteger(rounded)&&Math.abs(ms-rounded)<1e-6?rounded:NaN;};
/** Preserve literal quoted captions when separating bounded requests. */
function splitLocalClauses(text:string){
 const out:string[]=[];let start=0,close="";
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(close){if(c===close)close="";continue;}
  if(c==='"'||c==="“"){close=c==="“"?"”":'"';continue;}
  const sep=c===";"||c==="\n"?c:/^(?:,\s*|\s+)(?:and then|then|and)\s+(?=(?:start|show|enhance|sharpen|brighten|darken|clean|reduce|switch|cut|remove|change|turn|set)\b)/i.exec(text.slice(i))?.[0];
  if(sep){out.push(text.slice(start,i).trim());i+=sep.length-1;start=i+1;}
 }
 out.push(text.slice(start).trim());return close?[]:out;
}
function validateRange(draft:TimelineDraft,startMs:number,endMs:number){
 if(![startMs,endMs].every(Number.isSafeInteger)||startMs<0||endMs<=startMs||endMs>draft.durationMs)throw Error("Select a valid source range in the current episode.");
 const ranges=getTimelineKeepRanges(draft);
 let cursor=startMs;
 for(const r of ranges){if(r.endMs<=cursor)continue;if(r.startMs>cursor)break;cursor=Math.max(cursor,r.endMs);if(cursor>=endMs)break;}
 if(cursor<endMs)throw Error("The selected range overlaps a previous cut.");
 if(ranges.reduce((sum,r)=>sum+r.endMs-r.startMs,0)<=endMs-startMs)throw Error("This would remove the entire remaining episode.");
}
export function planLocalRequest(request:string,draft:TimelineDraft,media:ReviewMediaInventory):LocalAnswer{
 if(!draft.episodeId||media.episodeId!==draft.episodeId||!draft.nonDestructive||!media.hasPlayableProgram||draft.durationMs<=0)return error("Open a completed local episode and wait for its Review workspace to load.");
 const text=request.trim().replace(/^(please\s+|can you\s+|could you\s+)/i,"").replace(/[?.!]+$/,"").trim();
 if(!text||text.length>4000)return error("Enter a local editing request.");
 if(/^(find|locate|search(?: for)?)\b/i.test(text)){
  const query=text.replace(/^(find|locate|search(?: for)?)\s+/i,"").replace(/^["“]|["”]$/g,"").trim().toLowerCase();
  if(!query)return error("Enter words to find in the local captions.");
  const found=draft.captions.filter(c=>c.text.toLowerCase().includes(query));
  return error(found.length?found.length+" matching caption(s). "+found.slice(0,12).map(c=>"\n"+clock(c.startMs)+"–"+clock(c.endMs)+": "+c.text).join(""):"No exact caption match. Try another phrase or transcribe locally.");
 }
 const actions:LocalAction[]=[],labels:string[]=[];
 const clauses=splitLocalClauses(text);
 if(!clauses.length||clauses.length>5||clauses.some(x=>!x))return error("Review one to five complete edits; quote exact captions.");
 const common={episodeId:draft.episodeId,draftVersion:draft.version};
 const used=new Set<string>();
 for(const rawClause of clauses){
  let clause=rawClause;
  const spoken=/^(?:start on|switch to|cut to|show)\s+(cam(?:era)?\s+[123])\s+(?:when\s+(?:(?:she|he|they|someone|the host|the guest)\s+)?(?:says?\s+)?|on\s+)(?:the line\s+)?["“]([^"”]+)["”]$/i.exec(clause);
  if(spoken){
   const normalize=(s:string)=>s.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
   const phrase=normalize(spoken[2]);
   const matches=phrase?draft.captions.filter(c=>(" "+normalize(c.text)+" ").includes(" "+phrase+" ")):[];
   if(matches.length!==1)return error(matches.length?"That line occurs more than once. Give a longer quote or a source time.":"I couldn’t find that line. Choose its wording in the transcript or give a source time.");
   clause="switch to "+spoken[1].replace(/^cam\s+/i,"Camera ")+" at "+matches[0].startMs/1000;
  }
  const selected=/^(?:cut|remove|delete) (?:that (?:part|section)|(?:the )?selected (?:part|section|range)|(?:the )?selection)$/i.test(clause);
  const interval=/^(?:cut|remove|delete)(?: from)? (\d+(?::\d+){0,2}(?:\.\d+)?) (?:to|through) (\d+(?::\d+){0,2}(?:\.\d+)?)$/i.exec(clause);
  if(selected||interval){
   const startMs=interval?sourceTime(interval[1]):draft.selection?.timestampMs;
   const endMs=interval?sourceTime(interval[2]):draft.selection?.endTimestampMs;
   if(startMs===undefined||endMs===undefined)return error("Select the start and end of the part you want to remove in Review, then ask again.");
   try{validateRange(draft,startMs,endMs);}catch(e){return error(e instanceof Error?e.message:"Invalid range.");}
   actions.push({...common,kind:"range-cut",startMs,endMs});labels.push("Cut "+(startMs/1000).toFixed(3)+"–"+(endMs/1000).toFixed(3)+"s from the program (originals stay unchanged).");continue;
  }
  const caption=/^(?:cut|remove)(?: the caption)?\s+["“]([^"”]+)["”]$/i.exec(clause);
  const rewrite=/^change caption\s+["“]([^"”]+)["”]\s+to\s+["“]([^"”]+)["”]$/i.exec(clause);
  if(caption||rewrite){
   const phrase=(caption??rewrite)![1],found=draft.captions.filter(c=>c.text.toLowerCase()===phrase.toLowerCase());
   if(found.length!==1)return error("Choose an exact, unique local caption. No changes proposed.");
   const cue=found[0];if(used.has("cue:"+cue.id))return error("Review overlapping caption edits separately.");used.add("cue:"+cue.id);
   if(rewrite){actions.push({...common,kind:"caption-text",cue,text:rewrite[2]});labels.push("Change caption "+clock(cue.startMs)+" to: "+rewrite[2]);}
   else{actions.push({...common,kind:"cut",cue});labels.push("Remove "+clock(cue.startMs)+"–"+clock(cue.endMs)+": "+cue.text);}
   continue;
  }
  const finish=/^(?:enhance|sharpen|apply a (?:gentle|stronger) finish to) (camera (?:[123]|one|two|three))$|^make (camera (?:[123]|one|two|three)) look (?:hd|sharper)$/i.exec(clause);
  if(finish){
    const found=resolveTrack(draft,media,finish[1]||finish[2],"video");
    if(!found||found.track.kind!=="camera")return error("Choose an available camera.");
    const {track,asset}=found;
    const key="finish:"+track.id;
    if(used.has(key))return error("Choose each camera once.");
    if(draft.keyframes.some(k=>k.trackId===track.id&&["denoise","sharpness","contrast","saturation"].includes(k.property)))return error("This camera already has animated picture settings. Review those settings first.");
    used.add(key);
    const stronger = /^apply a stronger finish/i.test(clause);
    actions.push({...common,...(stronger ? {detail:"stronger" as const} : {}),kind:"picture-finish",trackId:track.id,assetId:asset.id,sourceVersion:asset.sourceVersion!});
    labels.push(track.label+(stronger ? " · stronger detail, contrast at 106% and saturation at 104%." : " · gentle denoise and sharpening, with contrast at 102% and saturation at 101%."));
    continue;
  }
  const camera=/^(?:switch(?: camera)? to|cut to|start on|show) (.+?) at (\d+(?::\d+){0,2}(?:\.\d+)?)\s*(?:seconds?|s)?$/i.exec(clause);
  const brightness=/^(brighten|darken)\s+(.+?)(?:\s+(?:by\s+)?(\d+(?:\.\d+)?)(?:\s*%)?|\s+(a little|slightly))?$/i.exec(clause);
  const noise=/^(?:clean(?: up)?\s+(.+?)|reduce (?:background )?noise (?:on|from|in)\s+(.+?))(?:\s+(?:to|by)\s+(\d+(?:\.\d+)?)(?:\s*%)?)?$/i.exec(clause);
  const gain=/^set (.+?) (?:gain|volume) to (\d+(?:\.\d+)?)(%|x)?$/i.exec(clause);
  const turn=/^turn (?:the )?(.+?) (up|down)(?: by (\d+(?:\.\d+)?)%)?$/i.exec(clause)??/^turn (up|down) (?:the )?(.+?)(?: by (\d+(?:\.\d+)?)%)?$/i.exec(clause)?.map((v,i,a)=>i===1?a[2]:i===2?a[1]:v);
  const match=camera??brightness??noise??gain??turn;if(!match)return {needsModel:true,message:"I can cut a quoted passage, switch cameras at a source time, or adjust a track. For a broader edit, ask the episode AI to work out a plan."};
  const target=camera?camera[1]:brightness?brightness[2]:(gain?.[1]??turn?.[1]??noise?.[1]??noise?.[2]??"");
  const found=resolveTrack(draft,media,target,noise||gain||turn?"audio":"video");
  if(!found)return error("I could not uniquely match "+target+" to a ready local track. Use its exact label in Local files.");
  const {track,asset}=found,base={...common,trackId:track.id,assetId:asset.id,sourceVersion:asset.sourceVersion!};
  const key=camera?"camera-time:"+sourceTime(camera[2]):(gain||turn?"gain":noise?"audio":"video")+":"+track.id;
  if(used.has(key))return error(camera?"Choose one camera for each cut time.":"Review repeated changes to the same track separately.");used.add(key);
  if(camera){const time=sourceTime(camera[2]);if(track.kind!=="camera"||!track.includedInProgram||!Number.isSafeInteger(time)||time<0||time>=draft.durationMs)return error("Choose an available camera and source time inside the episode.");actions.push({...base,kind:"camera",timestampMs:time});labels.push("Switch to "+track.label+" at "+clock(time));}
  else if(gain||turn){
   const amount=gain?(gain[3]==="%"?Number(gain[2]):Number(gain[2])*100):track.volume*(1+(turn![2].toLowerCase()==="up"?1:-1)*Number(turn![3]??10)/100);
   if(!Number.isFinite(amount)||amount<50||amount>200||track.muted||draft.tracks.some(t=>t.solo)||draft.keyframes.some(k=>k.trackId===track.id&&k.property==="volume"))return error("Choose a gain between 50% and 200% on an audible microphone without volume automation.");
   actions.push({...base,kind:"gain",amount:Math.round(amount)});labels.push(track.label+" · volume "+track.volume+"% → "+Math.round(amount)+"% (not noise reduction)");
  }
  else if(brightness){const delta=brightness[3]!==undefined?Number(brightness[3]):10;if(!Number.isFinite(delta)||delta<=0||delta>100)return error("Choose a brightness adjustment from 1 to 100.");const amount=Math.max(-100,Math.min(100,track.brightness+(brightness[1].toLowerCase()==="darken"?-delta:delta)));actions.push({...base,kind:"video",amount});labels.push(track.label+" · brightness "+track.brightness+" → "+amount);}
  else{const amount=noise?.[3]!==undefined?Number(noise[3]):Math.max(track.noiseReduction,20);if(!Number.isFinite(amount)||amount<0||amount>100)return error("Choose noise reduction from 0 to 100.");actions.push({...base,kind:"audio",amount});labels.push(track.label+" · noise reduction "+track.noiseReduction+" → "+amount);}
 }
 const proposal={...common,actions,labels,request,sourceIdentity:localIdentity(media)};
 try{const next=applyLocalProposal(draft,media,proposal);if(next===draft)return error("These settings are already applied.");}catch(e){return error(e instanceof Error?e.message:"The proposed edit is invalid.");}
 return {message:"Review these local draft changes. Originals will stay unchanged.",proposal};
}
export function applyLocalProposal(draft:TimelineDraft,media:ReviewMediaInventory,proposal:LocalProposal,now=new Date().toISOString()):TimelineDraft{
 if(draft.episodeId!==proposal.episodeId||draft.version!==proposal.draftVersion||media.episodeId!==proposal.episodeId||localIdentity(media)!==proposal.sourceIdentity||!proposal.actions.length||proposal.actions.length>5)throw new Error("The recording or draft changed. Prepare the proposal again.");
 let next=draft;
 for(const action of proposal.actions){
  if(action.episodeId!==proposal.episodeId||action.draftVersion!==proposal.draftVersion)throw new Error("Proposal scope mismatch.");
  if(action.kind==="caption-text"){
   const c=next.captions.find(x=>x.id===action.cue.id&&x.text===action.cue.text&&x.startMs===action.cue.startMs&&x.endMs===action.cue.endMs);
   if(!c||!action.text.trim()||action.text.length>4000)throw new Error("Caption evidence changed.");
   next=updateTimelineCaption(next,c.id,{text:action.text},now);
  }else if(action.kind==="range-cut"){
   if(!media.hasPlayableProgram)throw Error("The local program is unavailable.");
   validateRange(next,action.startMs,action.endMs);
   next=applyTimelineEdit(setTimelineRange(next,action.startMs,action.endMs,"program",now),"delete-section",now,"program");
  }else if(action.kind==="gain"){
   const track=next.tracks.find(t=>t.id===action.trackId&&t.sourceAssetId===action.assetId&&t.kind==="microphone"&&t.includedInProgram&&!t.muted);
   const asset=media.audio.find(a=>a.id===action.assetId&&a.status==="ready"&&a.sourceVersion===action.sourceVersion);
   if(!track||!asset||!Number.isFinite(action.amount)||action.amount<50||action.amount>200||next.tracks.some(t=>t.solo)||next.keyframes.some(k=>k.trackId===track.id&&k.property==="volume"))throw Error("Microphone identity, gain or automation changed.");
   next=updateTimelineTrackMix(next,track.id,{volume:action.amount},now);
  }else next=applyLocalAiEdit(next,{...action,draftVersion:next.version},media,now);
 }
 if(!getTimelineKeepRanges(next).length)throw Error("The proposal removes the entire program.");
 return commitTimelineDraftChange(draft,next,"Apply reviewed local editing proposal",now);
}
