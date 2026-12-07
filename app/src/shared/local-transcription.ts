import type { TimelineCaptionCue } from "./timeline";

export type LocalTranscriptionStage =
  | "checking"
  | "downloading-engine"
  | "downloading-model"
  | "preparing-audio"
  | "transcribing"
  | "complete";

export interface LocalTranscriptionProgress {
  episodeId: string;
  stage: LocalTranscriptionStage;
  progress: number;
  message: string;
}

export interface LocalTranscriptionStatus {
  supported: boolean;
  ready: boolean;
  modelName: string;
  modelSizeBytes: number;
  message: string;
}

export interface LocalTranscriptionResult {
  cues: TimelineCaptionCue[];
  modelName: string;
  message: string;
}

export interface MicrophoneLevels { name:string; db:number[] }

export function speakerAt(start:number,end:number,mics:MicrophoneLevels[]) {
  if(mics.length<2 || end<=start)return undefined;
  const votes=new Map<string,number>();let audible=0;
  for(let i=Math.floor(start/100);i<Math.ceil(end/100);i++){
    const ordered=mics.map(mic=>({name:mic.name,db:mic.db[i]??-Infinity})).sort((a,b)=>b.db-a.db);
    const weight=Math.max(0,Math.min(end,(i+1)*100)-Math.max(start,i*100));
    if(ordered[0].db < -48)continue;
    audible+=weight;
    if(ordered[0].db-ordered[1].db>=5)votes.set(ordered[0].name,(votes.get(ordered[0].name)??0)+weight);
  }
  const best=[...votes].sort((a,b)=>b[1]-a[1])[0];
  return best && best[1]>=Math.min(100,(end-start)*.65) && best[1]>=audible*.72 ? best[0] : undefined;
}

export function captionWithSpeaker(cue:Pick<TimelineCaptionCue,"text"|"speaker">) {
  return cue.speaker ? cue.speaker+" — "+cue.text : cue.text;
}

interface WhisperJsonSegment {
  tokens?: {text?:string;offsets?:{from?:number;to?:number}}[];
  text?: unknown;
  offsets?: {
    from?: unknown;
    to?: unknown;
  };
  timestamps?: {
    from?: unknown;
    to?: unknown;
  };
}

function parseTimestamp(value: unknown) {
  if (typeof value !== "string") return undefined;
  const match = value.trim().match(/^(\d+):(\d{2}):(\d{2})[.,](\d{3})$/);
  if (!match) return undefined;
  return (((Number(match[1]) * 60 + Number(match[2])) * 60 + Number(match[3])) * 1000) + Number(match[4]);
}

function segmentTimes(segment: WhisperJsonSegment) {
  const offsetStart = typeof segment.offsets?.from === "number" ? segment.offsets.from : Number.NaN;
  const offsetEnd = typeof segment.offsets?.to === "number" ? segment.offsets.to : Number.NaN;
  if (Number.isFinite(offsetStart) && Number.isFinite(offsetEnd)) {
    return { startMs: offsetStart, endMs: offsetEnd };
  }
  return {
    startMs: parseTimestamp(segment.timestamps?.from),
    endMs: parseTimestamp(segment.timestamps?.to)
  };
}

export function parseWhisperJson(input: unknown, idPrefix = "caption-whisper", microphones:MicrophoneLevels[] = []): TimelineCaptionCue[] {
  if (!input || typeof input !== "object") return [];
  const transcription = (input as { transcription?: unknown }).transcription;
  if (!Array.isArray(transcription)) return [];

  return transcription.flatMap((value, index) => {
    if (!value || typeof value !== "object") return [];
    const segment = value as WhisperJsonSegment;
    const text = typeof segment.text === "string" ? segment.text.replace(/\s+/g, " ").trim() : "";
    const { startMs, endMs } = segmentTimes(segment);
    if (!text || startMs === undefined || endMs === undefined || !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return [];
    const id=`${idPrefix}-${index+1}`;
    // Keep Whisper's text intact. Only split at word boundaries with native token times.
    if(microphones.length>=2 && Array.isArray(segment.tokens)){
      const words:{text:string;start:number;end:number}[]=[];
      for(const t of segment.tokens){
        const a=t.offsets?.from,b=t.offsets?.to;
        if(typeof t.text!=="string" || /^\[_.*_\]$/.test(t.text) || !Number.isFinite(a) || !Number.isFinite(b) || a!<0 || b!<a!)continue;
        const prev=words.at(-1);
        if(prev && !/^\s/.test(t.text)){prev.text+=t.text;prev.end=Math.max(prev.end,b!);}
        else words.push({text:t.text,start:a!,end:b!});
      }
      if(words.map(w=>w.text).join("").trim()===text && words.every((w,i)=>w.end>w.start && w.start>=startMs-20 && w.end<=endMs+20 && (!i||w.start>=words[i-1].end))){
        const groups:TimelineCaptionCue[]=[];
        for(const word of words){
          const speaker=speakerAt(word.start,word.end,microphones);
          const prev=groups.at(-1);
          if(prev && prev.speaker===speaker){prev.text+=word.text;prev.endMs=word.end;}
          else groups.push({id:id+"-"+groups.length,startMs:word.start,endMs:word.end,text:word.text.trimStart(),...(speaker?{speaker}:{})});
        }
        if(groups.length)return groups;
      }
    }
    const speaker=speakerAt(startMs,endMs,microphones);
    return [{
      id,
      ...(speaker?{speaker}:{}),
      startMs: Math.max(0, Math.round(startMs)),
      endMs: Math.max(1, Math.round(endMs)),
      text
    }];
  });
}
