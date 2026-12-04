import {describe,it,expect} from "vitest";
import {editingDiagnostics} from "./studio-ai-diagnostics";
import {createTimelineDraft} from "./timeline";
import type {ReviewMediaInventory} from "./review-media";
describe("sanitized local editing support",()=>{
 it("exposes only readiness and save facts and never paths or speech",()=>{
 const draft={...createTimelineDraft({episodeId:"private-episode",durationMs:30000,deviceDefaults:{cameras:{},microphones:{}}}),captions:[{id:"cue",text:"private speech",startMs:0,endMs:1000}]};
 const media:ReviewMediaInventory={episodeId:"private-episode",episodeFolder:"private-folder",loadedAt:"fixture",hasPlayableProgram:true,message:"private-message",program:{id:"program",kind:"program",label:"private-title",relativePath:"private-file",filePath:"private-path",status:"ready",message:"private-error"},cameras:[],audio:[]};
 const report=editingDiagnostics({appVersion:"0.2.100",episodeId:"private-episode",draft,media,loading:false,disabled:false,saved:false,saveFailed:true,signedIn:true,mode:"quick",outcome:"private-detail"});
 expect(report).toMatchObject({appVersion:"0.2.100",currentContext:true,saveStatus:"failed",readyProgram:1,captionCount:1,lastOutcome:"unknown"});expect(JSON.stringify(report)).not.toContain("private");
 });
 it("does not disclose another episode's counts",()=>{const draft=createTimelineDraft({episodeId:"other",durationMs:30000,deviceDefaults:{cameras:{},microphones:{}}});const r=editingDiagnostics({episodeId:"current",draft,loading:false,disabled:false,signedIn:false,mode:"quick",outcome:"idle"});expect(r.currentContext).toBe(false);expect(r.draftRevision).toBeUndefined();expect(r.readyCameras).toBe(0);});
});
