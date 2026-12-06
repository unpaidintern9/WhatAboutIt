import type { TimelineDraft, TimelineTrack } from "./timeline";
export type ReelRating = "more" | "less";
const pictureKeys = ["contrast","saturation","denoise","sharpness"] as const;
type PictureFinish = Pick<TimelineTrack, typeof pictureKeys[number]>;
export type ReelExample = { rating: ReelRating; features: number[]; finish?: PictureFinish };

function averageFinish(finishes: PictureFinish[]): PictureFinish | undefined {
  const valid = finishes.filter(f => f && pictureKeys.every(key => Number.isFinite(f[key]) && f[key] >= 0 && f[key] <= (key === "contrast" || key === "saturation" ? 200 : 100)));
  if (!valid.length) return;
  const mean = (key: typeof pictureKeys[number]) => Math.round(valid.reduce((n,f)=>n+f[key],0)/valid.length);
  return {contrast:mean("contrast"),saturation:mean("saturation"),denoise:mean("denoise"),sharpness:mean("sharpness")};
}

export function pictureFinishFromEdit(draft: TimelineDraft) {
  const used = new Set(draft.cameraDecisions.map(c=>c.cameraTrackId));
  return averageFinish(draft.tracks.filter(t=>t.kind==="camera" && used.has(t.id)));
}

export function applyRatedFinish(draft: TimelineDraft, examples: ReelExample[]): TimelineDraft {
  const finish = averageFinish(examples.flatMap(e=>e.rating==="more" && e.finish ? [e.finish] : []));
  if (!finish) return draft;
  return {...draft,tracks:draft.tracks.map(track=>{
    if (track.kind!=="camera" || !track.includedInProgram) return track;
    const updated = {...track};
    for (const key of pictureKeys) {
      const neutral = key==="contrast" || key==="saturation" ? 100 : 0;
      if (track[key]===neutral) updated[key]=finish[key];
    }
    return updated;
  })};
}

const dimensions = 6;
const clamp = (value: number) => Math.max(0, Math.min(1, value));

/** Features available both in an edited SRT and in an unedited candidate transcript. */
export function reelFeatures(input: string, durationMs: number): number[] {
  const text = input.replace(/(?:^|\n)[^\n—]{1,40} — /g, " ").trim();
  const words = text.match(/[\p{L}\p{N}’']+/gu) ?? [];
  const count = Math.max(1, words.length);
  const firstQuestion = text.indexOf("?");
  const facts = text.match(/\b(?:\d+(?:[.,]\d+)?|hundred|thousand|twice|dozen)\b/gi) ?? [];
  const turns = text.match(/[.!?]+(?=\s|$)/g) ?? [];
  const fillers = text.match(/\b(?:um|uh|you know|kind of|sort of)\b/gi) ?? [];
  return [
    firstQuestion < 0 ? 0 : 1 - firstQuestion / Math.max(1,text.length),
    clamp(facts.length * 22 / count),
    clamp(turns.length * 5 / count),
    clamp(words.length / Math.max(1, durationMs / 1000) / 4),
    clamp(fillers.length * 12 / count),
    clamp(durationMs / 60000),
  ];
}

/** Class-balanced L2-regularized logistic regression trained on explicit editor ratings. */
export function fitReelPreference(examples: ReelExample[]) {
  const valid = examples.filter(e => e && (e.rating==="more" || e.rating==="less") &&
    Array.isArray(e.features) && e.features.length===dimensions &&
    e.features.every(n=>Number.isFinite(n) && n>=0 && n<=1));
  const positives=valid.filter(e=>e.rating==="more").length;
  const negatives=valid.length-positives;
  if (!positives || !negatives) return undefined;
  const weights=new Array<number>(dimensions).fill(0);
  // Balanced centering makes the intercept independent of the number of rejections.
  const center=weights.map((_,i)=>valid.reduce((sum,e)=>sum+e.features[i]/(2*(e.rating==="more"?positives:negatives)),0));
  for (let step=0; step<100; step++) {
    const gradient=weights.map(w=>0.07*w);
    for (const example of valid) {
      const accepted=example.rating==="more";
      const logit=weights.reduce((sum,w,i)=>sum+w*(example.features[i]-center[i]),0);
      const residual=(1/(1+Math.exp(-logit))-Number(accepted))/(2*(accepted?positives:negatives));
      for(let i=0;i<dimensions;i++) gradient[i]+=residual*(example.features[i]-center[i]);
    }
    if(Math.max(...gradient.map(Math.abs))<0.00005) break;
    for(let i=0;i<dimensions;i++) weights[i]-=gradient[i];
  }
  return {positives,negatives,weights,center};
}

export function scoreReelPreference(features: number[], model: ReturnType<typeof fitReelPreference>) {
  if (!model) return 0;
  return features.reduce((sum,value,i) => sum + (value-model.center[i]) * model.weights[i], 0);
}
