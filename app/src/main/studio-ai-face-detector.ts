import {app} from "electron";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import {frameCamera} from "../shared/vendor/studio-sprint27/framing-controller.mjs";
import type {ReelFaceTrack} from "../shared/studio-ai-reel-types";
import {runFfmpeg,type MediaTools} from "./ffmpeg-tools";
import {idle} from "./studio-ai-local-v26";
const exec=promisify(execFile);
type Observation={timestamp_ticks:number;faces:{x_min:number;y_min:number;x_max:number;y_max:number;geometry_quality:number}[]};
/** Native Windows built-in face geometry, no identification, network, model acquisition or arbitrary scripts.
 * Only the dedicated fixed helper and FFmpeg-created frames are passed to the OS process. */
async function readFaceSamples(file:string,startMs:number,durationMs:number,folder:string,tools:MediaTools,signal:AbortSignal,samplesPerSecond:number){
 idle(signal);
 if(process.platform!=="win32"||!Number.isSafeInteger(startMs)||startMs<0||!Number.isSafeInteger(durationMs)||durationMs<2000||durationMs>60000)throw Error("Local face tracking requires Windows and a 2–60 second source interval.");
 await fs.mkdir(folder);
 await runFfmpeg(["-y","-v","error","-ss",(startMs/1000).toFixed(3),"-i",file,"-t",(durationMs/1000).toFixed(3),"-map","0:v:0","-an","-vf","fps="+samplesPerSecond+":start_time=0,scale=960:960:force_original_aspect_ratio=decrease,setsar=1","-start_number","0",path.join(folder,"frame-%06d.png")],tools,signal);
 idle(signal);
 const script=app.isPackaged?path.join(process.resourcesPath,"studio-face-detector.ps1"):path.resolve(__dirname,"../../build/studio-face-detector.ps1");
 const exe=path.join(process.env.SystemRoot??"C:\\Windows","System32","WindowsPowerShell","v1.0","powershell.exe");
 const r=await exec(exe,["-NoProfile","-NonInteractive","-File",script,"-FrameFolder",folder],{windowsHide:true,shell:false,signal,timeout:120000,maxBuffer:1024*1024}).catch(e=>{idle(signal);throw Error("Windows face detection unavailable or blocked by local policy. Disable automatic face centering or enable the approved runtime. "+(e instanceof Error?e.message.slice(0,180):""));});
 idle(signal);
 return JSON.parse(r.stdout) as {schema:string;frames:{width:number;height:number;faces:{x:number;width:number}[]}[]};
}
export async function detectReelFaces(file:string,startMs:number,durationMs:number,cameraId:string,folder:string,tools:MediaTools,signal:AbortSignal):Promise<ReelFaceTrack>{
 return trackFromWindowsSamples(await readFaceSamples(file,startMs,durationMs,folder,tools,signal,2),cameraId,durationMs);
}

export async function detectPortraitPosition(file:string,startMs:number,durationMs:number,folder:string,tools:MediaTools,signal:AbortSignal){
 const sampleMs=Math.min(durationMs,60000);
 const sample=await readFaceSamples(file,startMs+Math.floor((durationMs-sampleMs)/2),sampleMs,folder,tools,signal,Math.max(.6,3/(sampleMs/1000)));
 if(sample.schema!=="studio.windows-face-samples.v1"||!sample.frames.length)return undefined;
 const centers=sample.frames.flatMap(({width,height,faces})=>{
   if(faces.length!==1||width<=0||height<=0)return [];
   const face=faces[0],cropWidth=Math.min(width,height*9/16);
   if(!Number.isFinite(face.x)||!Number.isFinite(face.width)||face.width<=0||face.x<0||face.x+face.width>width||cropWidth===width)return [];
   return [200*((face.x+face.width/2)-cropWidth/2)/(width-cropWidth)-100];
 }).sort((a,b)=>a-b);
 if(centers.length<Math.max(2,sample.frames.length/2))return undefined;
 const mid=Math.floor(centers.length/2);
 const position=centers.length%2?centers[mid]:(centers[mid-1]+centers[mid])/2;
 return Math.max(-100,Math.min(100,position));
}
export function trackFromWindowsSamples(value:unknown,cameraId:string,durationMs:number):ReelFaceTrack{
 const v=value as {schema?:unknown;frames?:{index:number;width:number;height:number;faces:{x:number;y:number;width:number;height:number}[]}[]};
 if(v?.schema!=="studio.windows-face-samples.v1"||!Array.isArray(v.frames)||!v.frames.length||v.frames.length>120||Math.abs(v.frames.length-durationMs/500)>1.01)throw Error("Incomplete sampled face observations.");
 const width=v.frames[0].width,height=v.frames[0].height;
 if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<64||height<64||width>960||height>960)throw Error("Invalid face sample geometry.");
 const observations:Observation[]=v.frames.map((f,i)=>{
  if(f.index!==i||f.width!==width||f.height!==height||!Array.isArray(f.faces)||f.faces.length>16||f.faces.some(b=>![b.x,b.y,b.width,b.height].every(Number.isFinite)||b.x<0||b.y<0||b.width<=0||b.height<=0||b.x+b.width>width||b.y+b.height>height))throw Error("Malformed local face observations.");
  // More than one visible face is ambiguous. Never associate an identity from audio or guess which face is the host.
  const faces=f.faces.length===1?f.faces.map(b=>({x_min:b.x/width,y_min:b.y/height,x_max:(b.x+b.width)/width,y_max:(b.y+b.height)/height,geometry_quality:1})):[];
  return {timestamp_ticks:i*45000,faces};
 });
 const admitted=observations.filter(o=>o.faces.length===1).length;
 if(admitted/observations.length<.5)throw Error("Not enough unambiguous single-face observations to center this camera. Review the shot or use manual framing.");
 const trajectory=frameCamera(observations,{width,height,camera:cameraId,profile:{aspect:"9:16",zoom:1}},null,{start_ticks:0,end_ticks:durationMs*90,fps:30});
 const frames=trajectory.frames;
 if(frames.length!==durationMs*30/1000)throw Error("Incomplete framing trajectory.");
 const points=frames.filter((_,i)=>i%30===0||i===frames.length-1).map(f=>({atMs:Math.round(f.timestamp_ticks/90),x:(f.crop.x+f.crop.width/2)/width,y:(f.crop.y+f.crop.height/2)/height}));
 points.push({...points.at(-1)!,atMs:durationMs});
 if(points.some(p=>![p.x,p.y].every(n=>Number.isFinite(n)&&n>=0&&n<=1)))throw Error("Invalid face framing trajectory.");
 return {cameraId,method:"windows-face-geometry-v1",sampleCount:observations.length,singleFaceSamples:admitted,points};
}
