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
   // Sample the center of each half in the middle stacked interval. Actual decoded colors prove two distinct feeds.
   const pixel=async(time:string,x:number,y:number)=>{const dst=path.join(folder,"pixel-"+time+"-"+y+".raw");await runFfmpeg(["-y","-v","error","-ss",time,"-i",output,"-frames:v","1","-vf","crop=2:2:"+x+":"+y+",format=rgb24","-f","rawvideo",dst],tools);return fs.readFile(dst);};
   const top=await pixel("1.5",540,400),bottom=await pixel("1.5",540,1300),wide=await pixel("2.5",540,400);
   expect(top[0]).toBeGreaterThan(180);expect(top[2]).toBeLessThan(60);expect(bottom[2]).toBeGreaterThan(180);expect(bottom[0]).toBeLessThan(60);expect(wide[1]).toBeGreaterThan(90);
   await runFfmpeg(["-v","error","-i",output,"-map","0:v:0","-map","0:a:0","-f","null","-"],tools);
   for(const source of sources)expect(createHash("sha256").update(await fs.readFile(files[source.id])).digest("hex")).toBe(source.sha256);
  }finally{await fs.rm(folder,{recursive:true,force:true});}
 },120000);
});
