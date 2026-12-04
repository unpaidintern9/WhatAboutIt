import {describe,it,expect} from "vitest";
import {parseReelAudio,compareReelAudio} from "./studio-ai-output-audio";
import {reelAss,reviseReelSelection} from "./studio-ai-reel";
import type {ReelRevisionSource} from "./studio-ai-reel-types";
describe("reel output audio and caption revisions",()=>{
 it("measures actual sample level and flags an unexpectedly quieter revision",()=>{const good=parseReelAudio("n_samples: 144000\nmean_volume: -22.5 dB\nmax_volume: -4.1 dB");expect(good).toMatchObject({measurement:"sample-dbfs",meanDbfs:-22.5,peakDbfs:-4.1,flags:[]});const quiet=compareReelAudio(parseReelAudio("n_samples: 144000\nmean_volume: -39.0 dB\nmax_volume: -25.0 dB"),good);expect(quiet.flags).toEqual(["quiet-mix","revision-quieter"]);expect(parseReelAudio("n_samples: 1000\nmean_volume: -12.0 dB\nmax_volume: -0.0 dB").flags).toEqual(["peak-near-full-scale"]);expect(parseReelAudio("no measurement").flags).toEqual(["measurement-unavailable"]);});
 it("changes caption size without changing speech or source timing",()=>{const src:ReelRevisionSource={draftVersion:1,sourceRevision:"source",startMs:1000,endMs:16000,cameraA:"a",cameraB:"b",micA:"m1",micB:"m2",mode:"auto",captions:true};expect(reviseReelSelection("make the captions smaller",src)).toEqual({...src,captionSize:"compact"});const c=[{startMs:0,endMs:1000,text:"yes yes"}];expect(reelAss(c,"compact")).toContain("Style: Brand,Arial,52,");expect(reelAss(c,"compact")).toContain("yes yes");expect(reelAss(c)).toContain("Style: Brand,Arial,64,");});
});
