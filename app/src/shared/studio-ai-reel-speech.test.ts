import {describe,it,expect} from "vitest";
import {planReelShots} from "./studio-ai-reel";
import type {ReelRequest,ReelSpeechEvidence} from "./studio-ai-reel-types";
const r:ReelRequest={episodeId:"ep",expectedIdentity:"saved",startMs:0,endMs:10000,cameraA:"a",cameraB:"b",micA:"m1",micB:"m2",wideCamera:"wide",mode:"auto",syncConfirmed:true,captions:false,speechAware:true};
describe("speech-aware local camera direction",()=>{
 it("does not follow an active non-speech microphone",()=>{const speech:ReelSpeechEvidence={method:"isolated-whisper-speech-v1",model:"fixture",intervalsA:[{startMs:0,endMs:10000}],intervalsB:[]};expect(planReelShots(r,Array(20).fill(-24),Array(20).fill(-12),speech).map(s=>s.layout)).toEqual(["speaker-a"]);expect(()=>planReelShots(r,Array(20).fill(-24),Array(20).fill(-12))).toThrow();});
 it("does not call overlapping evidence a single speaker",()=>{const speech:ReelSpeechEvidence={method:"isolated-whisper-speech-v1",model:"fixture",intervalsA:[{startMs:0,endMs:10000}],intervalsB:[{startMs:0,endMs:10000}]};expect(planReelShots(r,Array(20).fill(-20),Array(20).fill(-20),speech).map(s=>s.layout)).toEqual(["stack"]);});
});
