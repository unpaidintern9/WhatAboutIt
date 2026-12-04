/** No inference or arbitrary local command execution: only explicit user-reviewed source times. */
import type {TimelineDraft} from "./timeline";
import type {ReviewMediaInventory} from "./review-media";
import type {StudioOperation} from "./studio-ai-v26-types";
function sourceTicks(text:string){const p=text.split(":").map(Number);if(!p.length||p.length>3||p.some(n=>!Number.isFinite(n)||n<0)||p.length>1&&p.slice(1).some(n=>n>=60))throw new Error("Use a valid source timestamp, such as 01:20.500.");const ticks=p.reduce((a,b)=>a*60+b,0)*90000;if(!Number.isSafeInteger(Math.round(ticks))||Math.abs(ticks-Math.round(ticks))>1e-5)throw new Error("Source timestamp is outside 90 kHz precision.");return Math.round(ticks);}
const time="(\\d+(?::\\d+){0,2}(?:\\.\\d+)?)";
const normal=(s:string)=>s.toLowerCase().replace(/\bone\b/g,"1").replace(/\btwo\b/g,"2").replace(/\bthree\b/g,"3").replace(/[^a-z0-9]+/g," ").replace(/^the /,"").replace(/ s microphone$/," mic").replace(/ microphone$/," mic").trim();
function assetId(name:string,draft:TimelineDraft,media:ReviewMediaInventory,kind:"camera"|"microphone"){
 const target=normal(name),catalog=kind==="camera"?media.cameras:media.audio;
 const matches=draft.tracks.filter(t=>t.kind===kind&&t.includedInProgram&&catalog.some(a=>a.status==="ready"&&a.id===t.sourceAssetId&&[normal(a.id),normal(a.label),normal(t.label)].includes(target)));
 if(matches.length!==1||!matches[0].sourceAssetId)throw new Error("Use the exact label of an included, ready local track.");
 return matches[0].sourceAssetId;
}
/** Split only outside quoted caption text. All clauses must resolve before a proposal is returned. */
function splitRequest(text:string):string[]{
 const parts:string[]=[];let start=0,close="";
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(close){if(c===close)close="";continue;}
  if(c==='"'||c==="“"){close=c==="“"?"”":'"';continue;}
  const separator=c===";"||c==="\n"?c:/^\s+and\s+(?=(?:cut|keep|remove|use|switch|set|caption)\b)/i.exec(text.slice(i))?.[0];
  if(separator){parts.push(text.slice(start,i).trim());i+=separator.length-1;start=i+1;}
 }
 parts.push(text.slice(start).trim());
 if(close||parts.length>8||parts.some(x=>!x))throw Error("Review 1–8 complete edit requests; quote caption text and separate edits with and or a semicolon.");
 return parts;
}
export function parseVerifiedLocalRequest(text:string,draft:TimelineDraft,media:ReviewMediaInventory):StudioOperation[]{
 const request=text.trim();
 if(!request||request.length>1000||!draft.episodeId||draft.episodeId!==media.episodeId||!draft.nonDestructive||!media.hasPlayableProgram||!Number.isSafeInteger(draft.durationMs)||draft.durationMs<=0)throw Error("Open the current completed local episode and enter a bounded request.");
 return splitRequest(request).flatMap(q=>parseClause(q,draft,media));
}
function parseClause(text:string,draft:TimelineDraft,media:ReviewMediaInventory):StudioOperation[]{
 const q=text.trim().replace(/^(?:please |can you )/i,"").replace(/[?!]$/,"");
 if(!q||q.length>1000||!draft.episodeId||draft.episodeId!==media.episodeId||!draft.durationMs)throw new Error("Open the current local episode and enter a bounded request.");
 const quoted=/^(?:cut|remove)(?: the caption)?\s+["“]([^"”]+)["”]$/i.exec(q);
 if(quoted){
  const needle=quoted[1].trim().toLowerCase();
  const found=draft.captions.filter(c=>c.text.trim().toLowerCase()===needle);
  if(!needle||found.length!==1)throw Error("Choose one exact, unique saved caption. No edits were prepared.");
  const cue=found[0];
  if(!Number.isSafeInteger(cue.startMs)||!Number.isSafeInteger(cue.endMs)||cue.startMs<0||cue.endMs<=cue.startMs||cue.endMs>draft.durationMs||cue.text.length>500)throw Error("Saved caption timing or text requires review.");
  return [{kind:"cut",start_ticks:cue.startMs*90,end_ticks:cue.endMs*90,reason:"Owner requested exact saved caption: "+cue.text,evidence_reference:"owner-reviewed-caption"}];
 }
 const cut=new RegExp("^(cut|keep)(?: from)? "+time+" (?:to|through) "+time+"$","i").exec(q);
 if(cut)return [{kind:cut[1].toLowerCase()==="cut"?"cut":"keep",start_ticks:sourceTicks(cut[2]),end_ticks:sourceTicks(cut[3]),reason:q,evidence_reference:"owner-reviewed-source-interval"}];
 const camera=new RegExp("^(?:use|switch to) (.+?) from "+time+" to "+time+"$","i").exec(q);
 if(camera)return [{kind:"camera",asset_id:assetId(camera[1],draft,media,"camera"),layout:"single-camera",start_ticks:sourceTicks(camera[2]),end_ticks:sourceTicks(camera[3]),reason:q}];
 const gain=/^set (.+?) gain to (\d+(?:\.\d+)?)$/i.exec(q);
 if(gain)return [{kind:"microphone-gain",asset_id:assetId(gain[1],draft,media,"microphone"),gain:Number(gain[2]),start_ticks:0,end_ticks:draft.durationMs*90,reason:q}];
 const bright=/^set (.+?) brightness to (-?\d+(?:\.\d+)?)$/i.exec(q);
 if(bright)return [{kind:"brightness",asset_id:assetId(bright[1],draft,media,"camera"),brightness:Number(bright[2]),start_ticks:0,end_ticks:draft.durationMs*90,reason:q}];
 const caption=new RegExp("^caption "+time+" to "+time+" [\"“]([^\"”]+)[\"”]$","i").exec(q);
 if(caption)return [{kind:"caption",start_ticks:sourceTicks(caption[1]),end_ticks:sourceTicks(caption[2]),text:caption[3],reason:"Owner-entered caption text: "+q}];
 throw new Error("Use an exact source range, unique quoted caption or named track. Examples: cut 01:20 to 01:23; remove \"exact words\"; set guest mic gain to 1.2; set camera two brightness to 0.05.");
}
