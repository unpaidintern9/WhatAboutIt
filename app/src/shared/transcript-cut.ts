import {getTimelineKeepRanges, type TimelineDraft, type TimelineCaptionCue} from "./timeline";

export type TranscriptCut = {startMs:number; endMs:number; text:string};
const words = (text:string) => text.normalize("NFKC").toLowerCase().replace(/['’]/gu,"").match(/[\p{L}\p{N}]+/gu) ?? [];

// Captions provide cue-level timing. Keep every word that will actually be removed visible.
export function findTranscriptCuts(draft:TimelineDraft, quote:string, speaker?:string):TranscriptCut[] {
  const phrase=words(quote);
  if (!phrase.length) return [];
  const ranges=getTimelineKeepRanges(draft);
  const captions=draft.captions.slice().sort((a,b)=>a.startMs-b.startMs);
  const matches:TranscriptCut[]=[];
  const tokens:{word:string;cue:TimelineCaptionCue}[]=[];
  let previous:TimelineCaptionCue|undefined, rangeIndex=0;
  const wanted=speaker && words(speaker).join(" ");
  for (const cue of captions) {
    while (ranges[rangeIndex] && ranges[rangeIndex].endMs<=cue.startMs) rangeIndex++;
    const range=ranges[rangeIndex];
    const eligible=range && cue.startMs>=range.startMs && cue.endMs<=range.endMs && cue.endMs>cue.startMs &&
      (!wanted || words(cue.speaker??"").join(" ")===wanted);
    if (!eligible || !previous || previous.endMs>cue.startMs || cue.startMs-previous.endMs>1500 ||
        previous.speaker!==cue.speaker || previous.startMs<range.startMs) tokens.length=0;
    previous=eligible ? cue : undefined;
    if (!eligible) continue;
    for (const word of words(cue.text)) {
      tokens.push({word,cue});
      if (tokens.length>phrase.length) tokens.shift();
      if (word!==phrase.at(-1) || tokens.length!==phrase.length || !phrase.every((w,i)=>w===tokens[i].word)) continue;
      const first=tokens[0].cue;
      if (matches.at(-1)?.startMs===first.startMs && matches.at(-1)?.endMs===cue.endMs) continue;
      matches.push({startMs:first.startMs,endMs:cue.endMs,text:[...new Set(tokens.map(t=>t.cue))].map(c=>c.text).join(" ")});
    }
  }
  return matches;
}
