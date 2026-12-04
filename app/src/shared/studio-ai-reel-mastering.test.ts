import {describe,it,expect} from "vitest";
import {masteringFilter,parseReelLoudness,validateAudioTreatment} from "./studio-ai-reel";
import {createAudioTreatment} from "./studio-audio-treatment-filters";
describe("native reel audio enhancement",()=>{
 it("reuses exact editor denoise, compressor and EQ controls",()=>{const t={audioPreset:"clean" as const,noiseReduction:20,noiseGateDb:-80,deEsser:0,compression:30,eqLowDb:2,eqMidDb:0,eqHighDb:0};expect(createAudioTreatment(validateAudioTreatment(t))).toContain("afftdn=nr=13.00");expect(createAudioTreatment(t)).toContain("acompressor=");expect(createAudioTreatment(t)).toContain("equalizer=f=120");expect(()=>validateAudioTreatment({...t,noiseReduction:200})).toThrow();});
 it("validates actual EBU measurement instead of treating filter choice as acceptance",()=>{const target={targetLufs:-16,truePeakDb:-1.5};expect(masteringFilter(target)).toContain("loudnorm=I=-16.00");expect(parseReelLoudness('{"input_i":"-16.3","input_tp":"-2.1"}',target)?.withinTolerance).toBe(true);expect(parseReelLoudness('{"input_i":"-22","input_tp":"-0.2"}',target)?.withinTolerance).toBe(false);expect(parseReelLoudness('{"input_i":"-inf","input_tp":"-inf"}',target)).toBeUndefined();});
});
