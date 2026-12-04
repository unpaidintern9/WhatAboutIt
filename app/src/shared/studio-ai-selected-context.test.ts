import {describe,it,expect} from "vitest";
import {createTimelineDraft,setTimelineRange} from "./timeline";
import {selectedTranscriptQuestion} from "./studio-ai-selected-context";
describe("explicit selected transcript context",()=>{
 const draft={...createTimelineDraft({episodeId:"private-episode",durationMs:20000,deviceDefaults:{cameras:{},microphones:{}}}),captions:[{id:"one",startMs:1000,endMs:3000,text:"yes yes"},{id:"two",startMs:5000,endMs:6000,text:"outside speech"}]};
 it("shares only complete selected text with exact timing and no episode identity",()=>{const p=selectedTranscriptQuestion(setTimelineRange(draft,1000,3000,"program"),"Is this a good opening?");expect(p).toContain('"start_ms":1000');expect(p).toContain("yes yes");expect(p).not.toContain("outside speech");expect(p).not.toContain("private-episode");expect(p).toContain("review-only");});
 it("rejects partial, missing and oversized selections",()=>{expect(()=>selectedTranscriptQuestion(setTimelineRange(draft,1500,3000,"program"),"Review")).toThrow();expect(()=>selectedTranscriptQuestion(setTimelineRange(draft,7000,9000,"program"),"Review")).toThrow();expect(()=>selectedTranscriptQuestion(setTimelineRange(draft,1000,3000,"program"),"x".repeat(801))).toThrow();});
});
