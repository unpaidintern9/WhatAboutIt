import { captionWithSpeaker } from "./local-transcription";
import { pictureFilters } from "./studio-picture-treatment";
import type {ReelRequest,ReelSource,ReelShot,ReelLayout,ReelCaption,ReelPlan} from "./studio-ai-reel-types";
import type {TimelineCaptionCue} from "./timeline";
import {createAudioTreatment} from "./studio-audio-treatment-filters";
import type {ReelAudioTreatment,ReelMastering,ReelLoudness,ReelSpeechEvidence,ReelFaceTrack} from "./studio-ai-reel-types";
export const REEL_MAX_MS=120000;
const id=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,180}$/.test(v);
export function validateReelRequest(value:ReelRequest,durationMs:number){
 if(!value||typeof value!=="object"||!id(value.episodeId)||typeof value.expectedIdentity!=="string"||value.expectedIdentity.length>16*1024*1024||value.syncConfirmed!==true||typeof value.captions!=="boolean"||!["auto","speaker-a","speaker-b","stack","wide"].includes(value.mode)||![value.startMs,value.endMs].every(v=>Number.isSafeInteger(v)&&v>=0&&v%100===0)||value.endMs>durationMs||value.endMs-value.startMs<2000||value.endMs-value.startMs>REEL_MAX_MS)throw Error("Choose a confirmed synchronized 2–120s source interval on 100ms boundaries.");
 if(value.faceCenter!==undefined&&typeof value.faceCenter!=="boolean"||value.faceCenter&&value.endMs-value.startMs>60000)throw Error("Automatic face centering is bounded to 60 seconds.");
 if(value.speechAware!==undefined&&typeof value.speechAware!=="boolean"||value.speechAware&&value.mode!=="auto")throw Error("Speech-aware direction requires automatic layout.");
 if(value.sourceBasis!==undefined&&!["native-original","verified-editor-copy"].includes(value.sourceBasis))throw Error("Invalid reel source basis.");
 if(value.enhanceAudio!==undefined&&typeof value.enhanceAudio!=="boolean")throw Error("Invalid audio enhancement choice.");
 if(value.captionSize!==undefined&&!["standard","compact"].includes(value.captionSize))throw Error("Unsupported caption size.");
 if(value.priorReelId!==undefined&&!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value.priorReelId))throw Error("Invalid prior reel reference.");
 const ids=[value.cameraA,value.cameraB,value.micA,value.micB,...(value.wideCamera?[value.wideCamera]:[])];
 if(ids.some(x=>!id(x))||new Set(ids).size!==ids.length||value.mode==="wide"&&!value.wideCamera)throw Error("Select distinct confirmed cameras and microphones; wide requires its own camera.");
 return ids;
}
export function validateReelCoverage(request:ReelRequest,sources:ReelSource[]){
 const byId=new Map(sources.map(s=>[s.id,s]));
 for(const [key,kind] of [[request.cameraA,"video"],[request.cameraB,"video"],[request.micA,"audio"],[request.micB,"audio"],...(request.wideCamera?[[request.wideCamera,"video"]]:[])]){
  const s=byId.get(key);
  if(!s||s.kind!==kind||!Number.isSafeInteger(s.offsetMs)||!Number.isSafeInteger(s.durationMs)||request.startMs+s.offsetMs<0||request.endMs+s.offsetMs>s.durationMs||!/^[a-f0-9]{64}$/.test(s.sha256)||!Number.isSafeInteger(s.bytes)||s.bytes<=0||![s.focusX,s.focusY].every(n=>Number.isFinite(n)&&n>=0&&n<=1))throw Error("A selected source is missing, ambiguous or cannot cover the synchronized interval.");
  if(s.protectedOriginal&&(!/^[a-f0-9]{64}$/.test(s.protectedOriginal.sha256)||!Number.isSafeInteger(s.protectedOriginal.bytes)||s.protectedOriginal.bytes<=0||request.sourceBasis!=="verified-editor-copy"))throw Error("Invalid protected original binding.");
  checkedTreatment(s);
 }
}
export function rmsWindows(pcm:Int16Array,durationMs:number){
 const expected=durationMs*8;
 if(pcm.length!==expected)throw Error("Decoded microphone interval does not cover the requested source clock.");
 const out:number[]=[];
 for(let i=0;i<pcm.length;i+=4000){const end=Math.min(pcm.length,i+4000);let sum=0;for(let j=i;j<end;j++)sum+=(pcm[j]/32768)**2;out.push(10*Math.log10(Math.max(1e-12,sum/(end-i))));}
 return out;
}
/** Source-local estimate only: weak steady background is not evidence of a speaker.
 * A loud, steady signal without a quiet baseline remains ambiguous and needs review. */
function activityThreshold(levels:number[]){
 const sorted=[...levels].sort((a,b)=>a-b),floor=sorted[Math.floor((sorted.length-1)*.2)];
 return floor<=-30?Math.max(-50,Math.min(-28,floor+10)):-42;
}
/** Conservative acoustic activity proxy, not speaker diarization or reaction classification. */
export function planReelShots(request:ReelRequest,a:number[]=[],b:number[]=[],speech?:ReelSpeechEvidence):ReelShot[]{
 const duration=request.endMs-request.startMs;
 const one=(layout:ReelLayout,reason:string):ReelShot[]=>[{startMs:0,endMs:duration,layout,reason}];
 if(request.mode!=="auto")return one(request.mode,"Owner-selected layout");
 const count=Math.ceil(duration/500);
 if(a.length!==count||b.length!==count||a.some(x=>!Number.isFinite(x))||b.some(x=>!Number.isFinite(x)))throw Error("Complete microphone activity evidence is required for automatic direction.");
 const fallback:ReelLayout=request.wideCamera?"wide":"stack";
 if(speech&&([...speech.intervalsA,...speech.intervalsB].some(x=>!Number.isSafeInteger(x.startMs)||!Number.isSafeInteger(x.endMs)||x.startMs<0||x.endMs<=x.startMs||x.endMs>duration)||speech.method!=="isolated-whisper-speech-v1"))throw Error("Invalid local speech evidence.");
 if(request.speechAware&&!speech)throw Error("Recognized isolated microphone speech evidence is required.");
 const speaks=(rows:{startMs:number;endMs:number}[],i:number)=>rows.some(c=>Math.min(c.endMs,(i+1)*500,duration)-Math.max(c.startMs,i*500)>=Math.min(100,duration-i*500));
 const floorA=activityThreshold(a),floorB=activityThreshold(b);
 const desired=a.map((x,i):ReelLayout=>{
  const y=b[i],activeA=x>=floorA&&(!speech||speaks(speech.intervalsA,i)),activeB=y>=floorB&&(!speech||speaks(speech.intervalsB,i));
  if(activeA&&!activeB)return "speaker-a";
  if(activeB&&!activeA)return "speaker-b";
  if(!activeA&&!activeB)return fallback;
  if(x-y>=8&&(x-floorA)-(y-floorB)>=6)return "speaker-a";
  if(y-x>=8&&(y-floorB)-(x-floorA)>=6)return "speaker-b";
  return "stack";
 });
 const reasons:Record<ReelLayout,string>={"speaker-a":"Sustained microphone A activity above estimated background (review attribution)","speaker-b":"Sustained microphone B activity above estimated background (review attribution)",stack:"Shared or ambiguous microphone activity; show both views",wide:"Quiet or ambiguous activity; use confirmed wide view"};
 if(speech){reasons["speaker-a"]="Recognized speech and measured activity on mapped microphone A (review speaker attribution)";reasons["speaker-b"]="Recognized speech and measured activity on mapped microphone B (review speaker attribution)";reasons.stack="Speech overlap or uncertain attribution; show both views";reasons.wide="No reliable isolated-speech attribution; use confirmed wide view";}
 // At least one second of sustained change and a 2s shot hold; max 12 changes/minute.
 let active=desired[0]===desired[1]?desired[0]:fallback,start=0,previous=desired[0],streak=1;const result:ReelShot[]=[];
 const maxCuts=Math.max(1,Math.floor(duration/5000));
 for(let i=1;i<count;i++){const target=desired[i];if(target===previous)streak++;else{previous=target;streak=1;}const at=i*500;
  if(target!==active&&streak>=(target==="wide"?3:2)&&at-start>=2000&&duration-at>=2000&&result.length<maxCuts){result.push({startMs:start,endMs:at,layout:active,reason:reasons[active]});start=at;active=target;}
 }
 result.push({startMs:start,endMs:duration,layout:active,reason:reasons[active]});return result;
}
/** Exact saved-caption matches, not an AI judgment of humor or standalone quality.
 * Keep a whole cue, snap outward to frame-aligned 100 ms bounds, and never pad a weak short cue. */
export function reelCaptionCandidates(cues:TimelineCaptionCue[],durationMs:number,query:string){
 const needle=query.trim().toLowerCase();
 if(!needle||needle.length>160||!Number.isSafeInteger(durationMs)||durationMs<2000)return [];
 const candidates=cues.flatMap(c=>{
  if(!Number.isSafeInteger(c.startMs)||!Number.isSafeInteger(c.endMs)||c.startMs<0||c.endMs>durationMs||c.endMs-c.startMs<2000||c.endMs-c.startMs>REEL_MAX_MS||typeof c.text!=="string"||c.text.length>500||!c.text.toLowerCase().includes(needle))return [];
  const startMs=Math.floor(c.startMs/100)*100,endMs=Math.ceil(c.endMs/100)*100;
  if(endMs>durationMs||endMs-startMs>REEL_MAX_MS)return [];
  return [{startMs,endMs,text:c.text,exact:c.text.trim().toLowerCase()===needle}];
 }).sort((a,b)=>Number(b.exact)-Number(a.exact)||a.startMs-b.startMs||a.endMs-b.endMs);
 const selected:typeof candidates=[];
 for(const c of candidates){if(!selected.some(s=>c.startMs<s.endMs&&s.startMs<c.endMs))selected.push(c);if(selected.length===8)break;}
 return selected;
}
/** A portrait reel uses source-clock intervals. Never silently restore already removed program sections. */
export function reelRangeAvailable(ranges:{startMs:number;endMs:number}[],startMs:number,endMs:number){
 if(!Number.isSafeInteger(startMs)||!Number.isSafeInteger(endMs)||startMs<0||endMs<=startMs)return false;
 let cursor=startMs;
 for(const r of [...ranges].sort((a,b)=>a.startMs-b.startMs)){if(r.endMs<=cursor)continue;if(r.startMs>cursor)break;cursor=Math.max(cursor,r.endMs);if(cursor>=endMs)return true;}
 return false;
}
/** Literal transcript context windows, not semantic/humor ranking. Use whole cues, no filler. */
export function reelContextCandidates(cues:TimelineCaptionCue[],durationMs:number,query:string,targetMs:number){
 const needle=query.trim().toLowerCase();
 if(!needle||needle.length>160||!Number.isSafeInteger(targetMs)||targetMs<2000||targetMs>REEL_MAX_MS)return [];
 const rows=cues.filter(c=>Number.isSafeInteger(c.startMs)&&Number.isSafeInteger(c.endMs)&&c.startMs>=0&&c.endMs>c.startMs&&c.endMs<=durationMs&&typeof c.text==="string"&&c.text.trim()&&c.text.length<=160).sort((a,b)=>a.startMs-b.startMs||a.endMs-b.endMs);
 const min=Math.max(2000,Math.floor(targetMs*.65)),max=Math.min(REEL_MAX_MS,Math.ceil(targetMs*1.3)),options:{startMs:number;endMs:number;text:string;exact:boolean;distance:number}[]=[];
 for(let i=0;i<rows.length;i++){
  const first=rows[i],parts:string[]=[];let lastEnd=first.startMs,best:typeof options[number]|undefined;
  for(let j=i;j<Math.min(i+40,rows.length);j++){
   const c=rows[j];if(c.startMs<lastEnd||c.startMs-lastEnd>1500||c.endMs-first.startMs>max)break;
   parts.push(c.text);lastEnd=c.endMs;
   const text=parts.join(" "),startMs=Math.floor(first.startMs/100)*100,endMs=Math.ceil(lastEnd/100)*100,length=endMs-startMs;
   if(text.length>600||endMs>durationMs||length>max)break;
   if(length<min||!text.toLowerCase().includes(needle))continue;
   const candidate={startMs,endMs,text,exact:text.trim().toLowerCase()===needle,distance:Math.abs(length-targetMs)};
   if(!best||candidate.distance<best.distance)best=candidate;
  }
  if(best)options.push(best);
 }
 const selected:typeof options=[];
 for(const c of options.sort((a,b)=>Number(b.exact)-Number(a.exact)||a.distance-b.distance||a.startMs-b.startMs)){if(!selected.some(s=>c.startMs<s.endMs&&s.startMs<c.endMs))selected.push(c);if(selected.length===8)break;}
 return selected;
}
export function reviseReelSelection(request:string,source:NonNullable<import("./studio-ai-reel-types").ReelReceipt["revisionSource"]>){
 const q=request.trim().toLowerCase().replace(/[.!?]+$/,"");
 let endMs=source.endMs,mode=source.mode,captions=source.captions,captionSize=source.captionSize;
 const duration=/^(?:make (?:it|this)(?: exactly)?|shorten (?:it|this) to) (\d{1,3})(?:\s*[-–]?\s*)(?:seconds?|secs?|s)$/.exec(q);
 if(duration){const n=Number(duration[1])*1000;if(n<2000||n>source.endMs-source.startMs)throw Error("Select a shorter duration of at least two seconds within this reel.");endMs=source.startMs+n;}
 else if(/^(?:make (?:it|this) shorter|shorten (?:it|this))$/.test(q)){endMs=source.startMs+Math.max(2000,Math.floor((source.endMs-source.startMs)*.8/100)*100);if(endMs>=source.endMs)throw Error("This reel is already at the minimum duration.");}
 else if(/^(?:show both(?: of us)?(?: more)?|use (?:the )?stacked layout)$/.test(q))mode="stack";
 else if(/^(?:show (?:the )?wide camera|use (?:the )?wide camera)$/.test(q)){if(!source.wideCamera)throw Error("This reel has no confirmed independent wide camera.");mode="wide";}
 else if(/^(?:remove|hide|turn off) (?:the )?captions$/.test(q))captions=false;
 else if(/^(?:add|show|turn on) (?:the )?captions$/.test(q))captions=true;
 else if(/^(?:make (?:the )?captions smaller|smaller captions)$/.test(q))captionSize="compact";
 else if(/^(?:make (?:the )?captions larger|larger captions)$/.test(q))captionSize="standard";
 else if(!/^(?:make (?:me )?another version|create another version)$/.test(q))throw Error("Try ‘make it 10 seconds’, ‘show both of us’, ‘use the wide camera’, ‘remove captions’ or ‘make another version’.");
 return {...source,endMs,mode,captions,...(captionSize?{captionSize}:{})};
}
export function validateAudioTreatment(t:ReelAudioTreatment){
 if(!t||!["natural","clean","warm","broadcast"].includes(t.audioPreset)||![t.noiseReduction,t.deEsser,t.compression].every(n=>Number.isFinite(n)&&n>=0&&n<=100)||!Number.isFinite(t.noiseGateDb)||t.noiseGateDb< -80||t.noiseGateDb> -10||![t.eqLowDb,t.eqMidDb,t.eqHighDb].every(n=>Number.isFinite(n)&&n>=-12&&n<=12))throw Error("Saved microphone treatment is outside supported bounds.");
 return t;
}
export function masteringFilter(m:ReelMastering){
 if(!Number.isFinite(m.targetLufs)||m.targetLufs< -24||m.targetLufs> -12||!Number.isFinite(m.truePeakDb)||m.truePeakDb< -3||m.truePeakDb> -.5)throw Error("Unsupported reel mastering target.");
 return "loudnorm=I="+m.targetLufs.toFixed(2)+":TP="+m.truePeakDb.toFixed(2)+":LRA=11";
}
export function parseReelLoudness(log:string,m:ReelMastering):ReelLoudness|undefined{
 masteringFilter(m);
 const blocks=log.match(/\{[^{}]{0,2000}"input_i"[^{}]{0,2000}\}/g)??[];
 try{const v=JSON.parse(blocks.at(-1)??"{}") as Record<string,unknown>;if(typeof v.input_i!=="string"||typeof v.input_tp!=="string")return undefined;
 const integratedLufs=Number(v.input_i),truePeakDb=Number(v.input_tp);
 if(!Number.isFinite(integratedLufs)||!Number.isFinite(truePeakDb))return undefined;
 return {integratedLufs,truePeakDb,targetLufs:m.targetLufs,targetTruePeakDb:m.truePeakDb,withinTolerance:Math.abs(integratedLufs-m.targetLufs)<=2&&truePeakDb<=m.truePeakDb+.5};
 }catch{return undefined;}
}
const pictureLimits = { contrast:[50,200], saturation:[0,200], temperature:[-100,100], tint:[-100,100], denoise:[0,100], sharpness:[0,100] } as const;
function checkedTreatment(s:ReelSource){
 if(s.pictureTreatment !== undefined){
  if(s.kind !== "video" || !s.pictureTreatment || typeof s.pictureTreatment !== "object" || Array.isArray(s.pictureTreatment)) throw Error("Invalid saved camera treatment.");
  for(const [key,value] of Object.entries(s.pictureTreatment)){
   const range=Object.hasOwn(pictureLimits,key) ? pictureLimits[key as keyof typeof pictureLimits] : undefined;
   if(!range || typeof value !== "number" || !Number.isFinite(value) || value<range[0] || value>range[1]) throw Error("Invalid saved camera treatment.");
  }
 }
 if(s.audioTreatment!==undefined){if(s.kind!=="audio")throw Error("Audio treatment requires a microphone.");validateAudioTreatment(s.audioTreatment);}
 if(s.gain!==undefined&&(s.kind!=="audio"||!Number.isFinite(s.gain)||s.gain<.5||s.gain>2))throw Error("Saved microphone gain is outside the supported reel range (0.5–2).");
 if(s.brightness!==undefined&&(s.kind!=="video"||!Number.isFinite(s.brightness)||s.brightness<-.1||s.brightness>.1))throw Error("Saved camera brightness is outside the supported reel range (−0.10–0.10).");
 return {gain:s.gain??1,brightness:s.brightness??0};
}
export function reelCaptions(cues:TimelineCaptionCue[],start:number,end:number):ReelCaption[]{
 const out:ReelCaption[]=[];
 for(const cue of cues){
  const c={...cue,text:captionWithSpeaker(cue)};if(c.endMs<=start||c.startMs>=end)continue;
  if(!Number.isSafeInteger(c.startMs)||!Number.isSafeInteger(c.endMs)||c.endMs<=c.startMs||typeof c.text!=="string"||!c.text.trim()||c.text.length>160||/[{}\\]/.test(c.text)||Array.from(c.text).some(ch=>ch.charCodeAt(0)<32&&ch!=="\n"))throw Error("Caption contains unsupported text or timing. Review its exact text first.");
  const a=Math.max(0,Math.round((Math.max(start,c.startMs)-start)/10)*10),b=Math.min(end-start,Math.round((Math.min(end,c.endMs)-start)/10)*10);
  if(b<=a)throw Error("Caption collapsed at the reel boundary; review timing.");
  if(out.some(x=>x.startMs===a&&x.endMs===b&&x.text===c.text))continue;
  out.push({startMs:a,endMs:b,text:c.text});
 }
 out.sort((a,b)=>a.startMs-b.startMs||a.endMs-b.endMs);
 if(out.some((x,i)=>i>0&&x.startMs<out[i-1].endMs))throw Error("Overlapping caption cues require review before burn-in.");
 if(out.length>300)throw Error("Too many captions in this bounded reel.");
 return out;
}
const time=(ms:number)=>{const cs=Math.round(ms/10);return Math.floor(cs/360000)+":"+String(Math.floor(cs/6000)%60).padStart(2,"0")+":"+String(Math.floor(cs/100)%60).padStart(2,"0")+"."+String(cs%100).padStart(2,"0");};
export function reelAss(cues:ReelCaption[],size:"standard"|"compact"="standard"){
 return ["[Script Info]","ScriptType: v4.00+","PlayResX: 1080","PlayResY: 1920","WrapStyle: 0","ScaledBorderAndShadow: yes","","[V4+ Styles]","Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding","Style: Brand,Arial,"+(size==="compact"?52:64)+",&H00F7F5FF,&H00C49EFF,&H00180B19,&H70180B19,-1,0,0,0,100,100,0,0,1,5,2,2,90,90,240,1","","[Events]","Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",...cues.map(c=>"Dialogue: 0,"+time(c.startMs)+","+time(c.endMs)+",Brand,,0,0,0,,"+c.text.replace(/\n/g,"\\N"))].join("\n")+"\n";
}
/** Two levels of escaping: AVOption value and filtergraph token. No shell interpolation. */
export function escapeReelFilterPath(file:string){const normalized=file.replace(/\\/g,"/");const opt=normalized.replace(/[:'\\]/g,c=>"\\"+c);return Array.from(opt).map(c=>"\\'[],;".includes(c)?"\\"+c:c).join("");}
const seconds=(ms:number)=>(ms/1000).toFixed(3);
/** Piecewise-linear, frame-clock crop expressions compiled only from bounded numeric geometry.
 * The canonical framing controller computes the smooth target trajectory; this applies it to FFmpeg. */
export function faceCropExpressions(track:ReelFaceTrack,shot:ReelShot,durationMs:number){
 const p=track.points;
 if(track.method!=="windows-face-geometry-v1"||!Number.isSafeInteger(track.sampleCount)||track.sampleCount<1||track.sampleCount>120||!Number.isSafeInteger(track.singleFaceSamples)||track.singleFaceSamples/track.sampleCount<.5||track.singleFaceSamples>track.sampleCount||!Array.isArray(p)||p.length<2||p.length>64||p[0].atMs!==0||p.at(-1)?.atMs!==durationMs||p.some((v,i)=>!Number.isSafeInteger(v.atMs)||!Number.isFinite(v.x)||!Number.isFinite(v.y)||v.x<0||v.x>1||v.y<0||v.y>1||i>0&&v.atMs<=p[i-1].atMs))throw Error("Invalid exact face trajectory.");
 const at=(time:number,axis:"x"|"y")=>{const k=p.findIndex(v=>v.atMs>=time);if(k<=0)return p[Math.max(0,k)][axis];const a=p[k-1],b=p[k];return a[axis]+(b[axis]-a[axis])*(time-a.atMs)/(b.atMs-a.atMs);};
 const start=shot.startMs,end=shot.endMs,points=[{atMs:start,x:at(start,"x"),y:at(start,"y")},...p.filter(v=>v.atMs>start&&v.atMs<end),{atMs:end,x:at(end,"x"),y:at(end,"y")}];
 const compile=(axis:"x"|"y",input:string,output:string)=>{
  let center=points[0][axis].toFixed(5);
  for(let i=1;i<points.length;i++){
   const delta=points[i][axis]-points[i-1][axis];if(Math.abs(delta)<.00001)continue;
   const from=(points[i-1].atMs-start)*.03,span=(points[i].atMs-points[i-1].atMs)*.03;
   center+="+"+delta.toFixed(5)+"*clip((n-"+from.toFixed(3)+")/"+span.toFixed(3)+",0,1)";
  }
  // Single-quoted filter expressions prevent FFmpeg from treating internal commas as filters.
  return "'clip("+input+"*("+center+")-"+output+"/2,0,"+input+"-"+output+")'";
 };
 return {x:compile("x","in_w","out_w"),y:compile("y","in_h","out_h")};
}
export function reelRenderArgs(plan:ReelPlan,files:Record<string,string>,captionFile:string|undefined,output:string):string[]{
 const ids=[plan.cameraA,plan.cameraB,...(plan.wideCamera?[plan.wideCamera]:[]),plan.micA,plan.micB],duration=plan.endMs-plan.startMs,inputs:string[]=[];
 for(const id of ids){const src=plan.sourceChecks.find(s=>s.id===id);if(!src||!files[id])throw Error("Missing bound reel source.");checkedTreatment(src);inputs.push("-ss",seconds(plan.startMs+src.offsetMs),"-t",seconds(duration),"-i",files[id]);}
 const f:string[]=[],labels:string[]=[];
 if(!plan.shots.length||plan.shots[0].startMs!==0||plan.shots.at(-1)?.endMs!==duration||plan.shots.some((s,i)=>s.endMs<=s.startMs||s.startMs%100||s.endMs%100||i>0&&s.startMs!==plan.shots[i-1].endMs))throw Error("Shot intervals must exactly cover the requested reel.");
 // Normalize each physical camera once, then explicitly fan out to the reviewed shot branches.
 // All permitted shot boundaries are exact integer frames at 30 fps.
 const shotCameras=(shot:ReelShot):string[]=>{
  if(shot.layout==="stack")return [plan.cameraA,plan.cameraB];
  const id=shot.layout==="speaker-a"?plan.cameraA:shot.layout==="speaker-b"?plan.cameraB:plan.wideCamera;
  if(!id)throw Error("Wide source not confirmed.");
  return [id];
 };
 const cameras=[plan.cameraA,plan.cameraB,...(plan.wideCamera?[plan.wideCamera]:[])];
 for(const id of cameras){
  const indices=plan.shots.flatMap((shot,i)=>shotCameras(shot).includes(id)?[i]:[]);
  if(!indices.length)continue;
  const pads=indices.map(i=>"[cam"+ids.indexOf(id)+"s"+i+"]").join("");
  f.push("["+ids.indexOf(id)+":v:0]setpts=PTS-STARTPTS,fps=30,settb=1/30,setpts=N"+(indices.length>1?",split="+indices.length:"")+pads);
 }
 const shotPart=(id:string,shot:ReelShot,i:number,height:number,label:string)=>{
  const src=plan.sourceChecks.find(s=>s.id===id)!;
  const {brightness}=checkedTreatment(src),track=plan.faceTracks?.find(t=>t.cameraId===id),crop=track?faceCropExpressions(track,shot,duration):{x:"(in_w-out_w)*"+src.focusX.toFixed(4),y:"(in_h-out_h)*"+src.focusY.toFixed(4)};
  f.push("[cam"+ids.indexOf(id)+"s"+i+"]trim=start_frame="+(shot.startMs*30/1000)+":end_frame="+(shot.endMs*30/1000)+",setpts=PTS-STARTPTS,scale=1080:"+height+":force_original_aspect_ratio=increase,crop=1080:"+height+":"+crop.x+":"+crop.y+",setsar=1"+(src.pictureTreatment ? ","+pictureFilters({...src.pictureTreatment,brightness:brightness*100}).join(",") : brightness ? ",eq=brightness="+brightness : "")+",format=yuv420p["+label+"]");
 };
 plan.shots.forEach((shot,i)=>{
  const label="shot"+i,selected=shotCameras(shot);
  if(shot.layout==="stack"){shotPart(selected[0],shot,i,960,"top"+i);shotPart(selected[1],shot,i,960,"bottom"+i);f.push("[top"+i+"][bottom"+i+"]vstack=inputs=2:shortest=1["+label+"]");}
  else shotPart(selected[0],shot,i,1920,label);
  labels.push("["+label+"]");
 });
 f.push(labels.join("")+"concat=n="+labels.length+":v=1:a=0[vbase]");
 f.push("[vbase]settb=1/30,setpts=N,"+(captionFile?"ass=filename="+escapeReelFilterPath(captionFile)+",":"")+"format=yuv420p[vout]");
 const audioIds=[plan.micA,plan.micB];
 audioIds.forEach((id,i)=>{
  const source=plan.sourceChecks.find(s=>s.id===id)!;
  const {gain}=checkedTreatment(source),treatment=source.audioTreatment?createAudioTreatment(source.audioTreatment):"";
  f.push("["+ids.indexOf(id)+":a:0]asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=mono,"+treatment+(gain!==1?"volume="+gain+",":"")+"highpass=f=75,lowpass=f=12000[a"+i+"]");
 });
 f.push("[a0][a1]amix=inputs=2:duration=shortest:dropout_transition=0,alimiter=limit=0.95"+(plan.mastering?",aformat=channel_layouts=stereo,"+masteringFilter(plan.mastering):"")+",aresample=48000[aout]");
 if(f.join(";").length>22000)throw Error("Reel filter graph exceeds bounded Windows command length. Choose a shorter clip.");
 return ["-y","-v","error",...inputs,"-filter_complex",f.join(";"),"-map","[vout]","-map","[aout]","-r","30","-c:v","libx264","-preset","veryfast","-crf","20","-pix_fmt","yuv420p","-c:a","aac","-b:a","192k","-ar","48000","-ac","2","-t",seconds(duration),"-movflags","+faststart",output];
}
