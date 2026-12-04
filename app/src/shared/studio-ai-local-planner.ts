/** Explicit local editing grammar. No model inference, network, arbitrary filesystem paths or automatic writes. */
import type { TimelineDraft,TimelineCaptionCue } from "./timeline";
import type { ReviewMediaInventory } from "./review-media";
import {commitTimelineDraftChange,updateTimelineCaption} from "./timeline";
import {applyLocalAiEdit,type LocalAiEdit} from "./studio-ai-local-edit";
type CaptionTextEdit={kind:"caption-text";episodeId:string;draftVersion:number;cue:TimelineCaptionCue;text:string};
export type LocalAction=LocalAiEdit|CaptionTextEdit;
export type LocalProposal={episodeId:string;draftVersion:number;actions:LocalAction[];labels:string[];request:string;sourceIdentity:string};
export type LocalAnswer={message:string;proposal?:LocalProposal};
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
  if(!asset||asset.status!=="ready"||!asset.sourceVersion)return [];
  const names=[normal(track.label),normal(track.id),normal(asset.label),normal(asset.id)].map(n=>n.replace(/ microphone$/," mic"));
  return names.includes(target)||target==="guest mic"&&asset.id==="guest-mic"||target==="morgan mic"&&asset.id==="morgan-mic"?[{track,asset}]:[];
 });
 return found.length===1?found[0]:undefined;
}
const sourceTime=(v:string)=>{const s=v.split(":").map(Number);if(s.some(x=>!Number.isFinite(x)||x<0)||s.length>3||s.length>1&&s.slice(1).some(x=>x>=60))return NaN;return Math.round(s.reduce((n,x)=>n*60+x,0)*1000);};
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
 const clauses=text.split(/\s+and\s+(?=(?:brighten|darken|clean|reduce|switch|cut|remove|change)\b)/i);
 if(clauses.length>5)return error("Review up to five local edits at a time.");
 const common={episodeId:draft.episodeId,draftVersion:draft.version};
 const used=new Set<string>();
 for(const clause of clauses){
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
  const camera=/^switch(?: camera)? to (.+?) at (\d+(?::\d+){0,2}(?:\.\d+)?)\s*(?:seconds?|s)?$/i.exec(clause);
  const brightness=/^(brighten|darken)\s+(.+?)(?:\s+(?:by\s+)?(\d+(?:\.\d+)?)(?:\s*%)?|\s+(a little|slightly))?$/i.exec(clause);
  const noise=/^(?:clean(?: up)?\s+(.+?)|reduce (?:background )?noise (?:on|from|in)\s+(.+?))(?:\s+(?:to|by)\s+(\d+(?:\.\d+)?)(?:\s*%)?)?$/i.exec(clause);
  const match=camera??brightness??noise;if(!match)return error("I can find exact caption text, cut a quoted caption, change a caption, brighten/darken a named camera, reduce noise on a named microphone, or switch camera at a specified source time. Choose a supported local request; nothing was changed.");
  const target=camera?camera[1]:brightness?brightness[2]:(noise?.[1]??noise?.[2]??"");
  const found=resolveTrack(draft,media,target,noise?"audio":"video");
  if(!found)return error("I could not uniquely match "+target+" to a ready local track. Use its exact label in Local files.");
  const {track,asset}=found,base={...common,trackId:track.id,assetId:asset.id,sourceVersion:asset.sourceVersion!};
  const key=(camera?"camera":noise?"audio":"video")+":"+track.id;
  if(used.has(key))return error("Review repeated changes to the same track separately.");used.add(key);
  if(camera){const time=sourceTime(camera[2]);if(track.kind!=="camera"||!track.includedInProgram||!Number.isSafeInteger(time)||time<0||time>=draft.durationMs)return error("Choose an available camera and source time inside the episode.");actions.push({...base,kind:"camera",timestampMs:time});labels.push("Switch to "+track.label+" at "+clock(time));}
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
  }else next=applyLocalAiEdit(next,{...action,draftVersion:next.version},media,now);
 }
 return commitTimelineDraftChange(draft,next,"Apply reviewed local editing proposal",now);
}
