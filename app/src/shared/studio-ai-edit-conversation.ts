import {findTranscriptCuts, type TranscriptCut} from "./transcript-cut";
import type { TimelineDraft } from "./timeline";
import type { ReviewMediaInventory } from "./review-media";

type TrackKind = "audio" | "camera";
export type EditQuestion =
  | { step:"quote-choice"; quote:string; speaker?:string; version:number; options:TranscriptCut[] }
  | { step: "track"; kind: TrackKind; finish?:boolean | "stronger" }
  | { step: "treatment"; kind: TrackKind; trackId: string }
  | { step: "range" | "dialogue" | "quality" };
type Reply = { question?: EditQuestion; text?: string; command?: string };
export const editStarters = ["Adjust audio", "Adjust picture", "Cut a section", "Find dialogue"];

function tracks(kind: TrackKind, draft: TimelineDraft, media: ReviewMediaInventory) {
  const assets = kind === "audio" ? media.audio : [media.program, ...media.cameras];
  return draft.tracks.filter(t => t.includedInProgram &&
    (kind === "audio" ? t.kind === "microphone" : t.kind === "camera" || t.kind === "program") &&
    assets.some(a => a.id === t.sourceAssetId && a.status === "ready" && a.sourceVersion));
}

export function editChoices(q: EditQuestion | undefined, draft: TimelineDraft, media: ReviewMediaInventory) {
  if (!q) return editStarters;
  if (q.step==="quote-choice") return q.options.map((cut,i)=>cutOption(cut,i));
  if(q.step==="quality")return ["Lighting","Picture detail","Audio"];
  if (q.step === "track") {
    const available=tracks(q.kind,draft,media).filter(track=>!q.finish||track.kind==="camera").map(t=>t.label);
    return q.finish&&available.length>1 ? [...available,"All cameras"] : available;
  }
  if (q.step === "treatment") return q.kind === "audio" ? ["Reduce noise", "Turn it down", "Turn it up"] : ["Brighten it", "Darken it", "Clean up the picture"];
  if (q.step === "range" && draft.selection?.endTimestampMs !== undefined) return ["Use my selection"];
  return [];
}

function cutOption(cut:TranscriptCut,index:number) {
  const seconds=Math.floor(cut.startMs/1000);
  return (index+1)+". "+Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0")+" · "+cut.text.slice(0,75);
}
function quotedCut(cut:TranscriptCut):Reply {
  return {text:"This cuts the full caption passage: “"+cut.text+"”",command:"cut "+cut.startMs/1000+" to "+cut.endMs/1000};
}
export function answerEditQuestion(input: string, q: EditQuestion | undefined, draft: TimelineDraft, media: ReviewMediaInventory): Reply {
  const words = input.trim().toLowerCase().replace(/[?!.]+$/, "");
  if (q && /^(cancel|start over|never mind)$/.test(words)) return { text: "What would you like to edit instead?" };
  if(q?.step==="quote-choice"){
    if(draft.version!==q.version)return {text:"The transcript changed. Ask for the passage again."};
    const i=q.options.findIndex((cut,n)=>words===String(n+1) || words==="option "+(n+1) || input===cutOption(cut,n));
    if(i<0)return {question:q,text:"Which occurrence should I cut? Choose a passage or type its number."};
    return quotedCut(q.options[i]);
  }
  if(!q || q.step==="range"){
    const quote=/^(?:(?:please|can you|could you)\s+)?(?:cut(?: out)?|remove|delete)\s+(?:(?:the\s+)?(?:part|bit|line|passage|section)\s+(?:(?:where|when|that)\s+)?)?(?:(.{1,45}?)\s+(?:says?|said)\s+)?["“]([^"”]+)["”][.!?]?\s*$/i.exec(input.trim());
    const typed=q?.step==="range" && !quote && !/^(?:use my selection|selection|selected range|(?:from )?\d)/.test(words);
    if(quote || typed){
      const phrase=quote?.[2]??input.trim();
      const who=quote?.[1];
      const speaker=who && !/^(?:she|he|they|someone)$/i.test(who)?who:undefined;
      const hits=findTranscriptCuts(draft,phrase,speaker);
      if(!hits.length)return {question:q,text:"I couldn’t match those words"+(speaker?" in captions labeled "+speaker:"")+" in the current cut. Copy a phrase from the transcript or give me two source times."};
      if(hits.length===1)return quotedCut(hits[0]);
      if(hits.length>6)return {question:q,text:"That phrase occurs "+hits.length+" times. Give me a few more words to narrow it down."};
      return {question:{step:"quote-choice",quote:phrase,speaker,version:draft.version,options:hits},text:"I found that line more than once. Which passage do you mean?"};
    }
  }
  if(!q&&/^(?:improve|enhance|fix) (?:the )?(?:episode |video )?quality$/.test(words))
    return {question:{step:"quality"},text:"What would you like to improve?"};
  if(q?.step==="quality"){
    if(/^(?:lighting|exposure|too dark|too bright)$/.test(words))return answerEditQuestion("adjust lighting",undefined,draft,media);
    if(/^(?:picture detail|detail|sharper|hd)$/.test(words))return answerEditQuestion("hd finish",undefined,draft,media);
    if(/^(?:audio|sound|voices)$/.test(words))return answerEditQuestion("adjust audio",undefined,draft,media);
    return {question:q,text:"Choose lighting, picture detail, or audio."};
  }
  if (!q) {
    const asksFor4k = /\b4k\b/.test(words);
    if(asksFor4k && /\b(?:sharper|sharpen|enhance|detail|export|make|think|want)\b/.test(words)){
      return {question:{step:"track",kind:"camera",finish:"stronger"},text:"Choose a camera to sharpen. For a 2160 × 3840 file, select 4K portrait in Social Clip export."};
    }
    const stronger = /^(?:(?:we |i )?(?:also )?(?:need|want) (?:it |these |this |them )?)?(?:enhanced? (?:better|more)|stronger (?:enhancement|finish)|more (?:detail|enhancement))$/.test(words)
      || /^(?:make|give) (?:it|this|the (?:footage|video|reel)) (?:even )?(?:sharper|more detail)$/.test(words);
    if(stronger)return {question:{step:"track",kind:"camera",finish:"stronger"},text:"Which camera should get more detail and contrast?"};
    const finish=/^(?:(?:make|i want|we want) (?:this|it|these|the (?:video|picture|episode|reels?)) (?:look(?:ing)? )?(?:as )?(?:hd|sharp|clear)(?: as possible)?|(?:enhance|sharpen|clean up) (?:the |this )?(?:video|picture|footage)|hd finish)$/i.test(words);
    if(finish)return {question:{step:"track",kind:"camera",finish:true},text:"Which camera should I sharpen and clean up?"};
    let kind: TrackKind | undefined;
    if (/^(?:(?:fix|adjust|improve|clean up) (?:the |my |this )?)?(?:audio|sound|mic|microphone)$/.test(words)) kind = "audio";
    if (/^(?:(?:fix|adjust|improve) (?:the |my |this )?)?(?:picture|video|camera|lighting)$/.test(words)) kind = "camera";
    if (kind) {
      if (!tracks(kind, draft, media).length) return { text: kind === "audio" ? "This episode has no editable microphone track. Add a microphone recording in Media setup to adjust its sound." : "I need a ready camera or program track. Add a recording in Media setup first." };
      return { question: { step: "track", kind }, text: kind === "audio" ? "Which microphone do you want to adjust?" : "Which picture do you want to adjust?" };
    }
    if (/^(cut|trim|(?:cut|remove|trim) (?:a |an? |the )?(?:section|part|segment))$/.test(words)) return { question: { step: "range" }, text: "Which words should I cut? Paste a line from the transcript, enter two source times, or use your selection in Review." };
    if (/^(find dialogue|search captions|find a quote)$/.test(words)) return { question: { step: "dialogue" }, text: "Which words should I look for in the episode captions?" };
    return { command: input };
  }
  if (q.step === "range") {
    if (/^(use my selection|selection|selected range)$/.test(words)) return { command: "remove that part" };
    const range = /^(?:from\s+)?([\d:.]+)\s*(?:to|through|[-–])\s*([\d:.]+)(?:\s*(?:seconds?|s))?$/.exec(words);
    return range ? { command: "cut "+range[1]+" to "+range[2] } : { question: q, text: "What are the two source times? You can enter seconds or minutes:seconds." };
  }
  if (q.step === "dialogue") return { command: "find "+input };
  if (q.step === "track") {
    const options = tracks(q.kind, draft, media);
    const finishCommand = q.finish === "stronger" ? "apply a stronger finish to " : "enhance ";
    if(q.finish && words==="all cameras"){
      const cameras=options.filter(t=>t.kind==="camera");
      if(cameras.length)return {command:cameras.map(t=>finishCommand+t.label).join("; ")};
    }
    const matches = options.filter(t => t.label.toLowerCase().includes(words) || t.id.toLowerCase() === words);
    if (matches.length !== 1) return { question: q, text: "Choose one of the available tracks, or type its full name." };
    if(q.finish&&matches[0].kind==="camera")return {command:finishCommand+matches[0].label};
    return { question: { step: "treatment", kind: q.kind, trackId: matches[0].id }, text: "What would you like to change about "+matches[0].label+"?" };
  }
  if (q.step !== "treatment") return {};
  const track = tracks(q.kind, draft, media).find(t => t.id === q.trackId);
  if (!track) return { text: "That track is no longer available. Choose another edit." };
  const target = track.id;
  if (q.kind === "audio") {
    if (/^(reduce noise|clean it up|noise|background noise|noisy)$/.test(words)) return { command: "clean up "+target };
    if (/^(turn it down|quieter|too loud|lower it)$/.test(words)) return { command: "turn down "+target };
    if (/^(turn it up|louder|too quiet|raise it)$/.test(words)) return { command: "turn up "+target };
  } else {
    if(words==="clean up the picture"&&track.kind==="camera")return {command:"enhance "+track.label};
    if (/^(brighten it|brighter|too dark)$/.test(words)) return { command: "brighten "+target };
    if (/^(darken it|darker|too bright)$/.test(words)) return { command: "darken "+target };
  }
  return { question: q, text: "Choose an adjustment below, or start over to enter a different edit." };
}
