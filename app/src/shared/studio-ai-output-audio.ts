import type {ReelAudioAssessment} from "./studio-ai-reel-types";
/** Sample-level FFmpeg measurement of decoded output. Not integrated loudness, true peak or listening acceptance. */
export function parseReelAudio(log:string):ReelAudioAssessment{
 const last=(re:RegExp)=>Array.from(log.matchAll(re)).at(-1)?.[1];
 const samples=Number(last(/n_samples:\s*(\d+)/g)),mean=Number(last(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/g)),peak=Number(last(/max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/g));
 if(!Number.isSafeInteger(samples)||samples<=0||!Number.isFinite(mean)||!Number.isFinite(peak)||mean>peak||peak>0||mean<-120||peak<-120)return {measurement:"unavailable",flags:["measurement-unavailable"]};
 const flags:ReelAudioAssessment["flags"]=[];
 if(mean< -35||peak< -20)flags.push("quiet-mix");
 if(peak>=-.1)flags.push("peak-near-full-scale");
 return {measurement:"sample-dbfs",meanDbfs:mean,peakDbfs:peak,samples,flags};
}
export function compareReelAudio(actual:ReelAudioAssessment,previous?:ReelAudioAssessment):ReelAudioAssessment{
 if(actual.measurement!=="sample-dbfs"||previous?.measurement!=="sample-dbfs"||actual.meanDbfs===undefined||previous.meanDbfs===undefined||actual.meanDbfs>previous.meanDbfs-3)return actual;
 return {...actual,flags:[...new Set([...actual.flags,"revision-quieter" as const])]};
}
