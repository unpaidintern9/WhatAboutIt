import {describe,expect,it} from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {createHash} from "node:crypto";
import {requireMediaTools,runFfmpeg,runFfprobe} from "./ffmpeg-tools";
import {reelRenderArgs,reelAss} from "../shared/studio-ai-reel";
import type {ReelPlan,ReelSource} from "../shared/studio-ai-reel-types";
describe("real synchronized portrait reel",()=>{
 it("renders independent top/bottom sources, switches layouts, burns captions and preserves continuous audio",async()=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),"wai-reel-fixture-"));
  try{
   const tools=await requireMediaTools(),files:Record<string,string>={},sources:ReelSource[]=[];
   for(const [id,color] of [["a","red"],["b","blue"],["wide","green"]]){
    const f=path.join(folder,id+".mp4");await runFfmpeg(["-y","-v","error","-f","lavfi","-i","color=c="+color+":s=320x240:r=30:d=4","-c:v","libx264","-pix_fmt","yuv420p",f],tools);files[id]=f;
    const data=await fs.readFile(f);sources.push({id,kind:"video",durationMs:4000,offsetMs:0,focusX:.5,focusY:.5,bytes:data.length,sha256:createHash("sha256").update(data).digest("hex")});
   }
   for(const [id,freq] of [["m1","440"],["m2","660"]]){
    const f=path.join(folder,id+".wav");await runFfmpeg(["-y","-v","error","-f","lavfi","-i","sine=frequency="+freq+":sample_rate=48000:duration=4","-c:a","pcm_s16le",f],tools);files[id]=f;
    const data=await fs.readFile(f);sources.push({id,kind:"audio",durationMs:4000,offsetMs:0,focusX:.5,focusY:.5,bytes:data.length,sha256:createHash("sha256").update(data).digest("hex")});
   }
   const plan:ReelPlan={id:"fixture",episodeId:"ep",draftVersion:1,sourceRevision:"source",startMs:500,endMs:3500,cameraA:"a",cameraB:"b",wideCamera:"wide",micA:"m1",micB:"m2",mode:"auto",sourceChecks:sources,shots:[{startMs:0,endMs:1000,layout:"speaker-a",reason:"Fixture"},{startMs:1000,endMs:2000,layout:"stack",reason:"Fixture"},{startMs:2000,endMs:3000,layout:"wide",reason:"Fixture"}],captions:[{startMs:200,endMs:2800,text:"Both speakers"}],captionTiming:"centisecond-nearest",audio:"continuous-two-microphone-mix",width:1080,height:1920,fps:30,qualityStatus:"EDITORIAL_REVIEW_REQUIRED",planHash:"fixture",expiresAt:0};
   const ass=path.join(folder,"caption proof.ass"),output=path.join(folder,"out.mp4");await fs.writeFile(ass,reelAss(plan.captions));await runFfmpeg(reelRenderArgs(plan,files,ass,output),tools);
   const p=JSON.parse((await runFfprobe(["-v","error","-show_streams","-show_format","-of","json",output],tools)).stdout) as {streams:{codec_type:string;width?:number;height?:number;nb_frames?:string;avg_frame_rate?:string;duration?:string}[];format:{duration:string}};
   const video=p.streams.find(s=>s.codec_type==="video"),audio=p.streams.find(s=>s.codec_type==="audio");expect(video).toMatchObject({width:1080,height:1920,nb_frames:"90",avg_frame_rate:"30/1"});expect(Math.abs(Number(audio?.duration)-3)).toBeLessThan(.07);expect(Math.abs(Number(p.format.duration)-3)).toBeLessThan(.07);
   // Decode exact frame indices from the beginning, not input-side keyframe seeking.
   // This checks the actual source and layout at both switch boundaries and in each shot.
   const pixel=async(file:string,frame:number,x:number,y:number,label:string)=>{
    const dst=path.join(folder,"pixel-"+label+".raw");
    await runFfmpeg(["-y","-v","error","-i",file,"-vf","select=eq(n\\,"+frame+"),crop=2:2:"+x+":"+y+",format=rgb24","-frames:v","1","-f","rawvideo",dst],tools);
    const bytes=await fs.readFile(dst);expect(bytes.length,label+" decoded RGB bytes").toBe(12);
    return [bytes[0],bytes[1],bytes[2]];
   };
   const assertColor=(p:number[],color:"red"|"blue"|"green",label:string)=>{
    const channel=color==="red"?0:color==="green"?1:2;
    expect(p[channel],label+" RGB "+p.join(",")).toBeGreaterThan(color==="green"?90:180);
    for(const i of [0,1,2])if(i!==channel)expect(p[i],label+" RGB "+p.join(",")).toBeLessThan(60);
   };
   assertColor(await pixel(files.wide,75,100,100,"wide-original"),"green","Original wide input");
   for(const frame of [0,15,29])assertColor(await pixel(output,frame,540,400,"focus-"+frame),"red","Focus A frame "+frame);
   for(const frame of [30,45,59]){
    assertColor(await pixel(output,frame,540,400,"top-"+frame),"red","Stack top frame "+frame);
    assertColor(await pixel(output,frame,540,1300,"bottom-"+frame),"blue","Stack bottom frame "+frame);
   }
   for(const frame of [60,75,89])assertColor(await pixel(output,frame,540,400,"wide-"+frame),"green","Wide frame "+frame);
   await runFfmpeg(["-v","error","-i",output,"-map","0:v:0","-map","0:a:0","-f","null","-"],tools);
   for(const source of sources)expect(createHash("sha256").update(await fs.readFile(files[source.id])).digest("hex")).toBe(source.sha256);
  }finally{await fs.rm(folder,{recursive:true,force:true});}
 },120000);
});
