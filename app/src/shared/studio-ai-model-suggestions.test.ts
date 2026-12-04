import {describe,it,expect} from "vitest";
import {buildLocalModelContext,parseLocalModelSuggestion} from "./studio-ai-model-suggestions";
import {createTimelineDraft} from "./timeline";
import type {StudioDraft} from "./studio-ai-v26-types";
const nonce="12345678-1234-1234-1234-123456789abc";
const d={...createTimelineDraft({episodeId:"private-id",durationMs:20000,deviceDefaults:{cameras:{},microphones:{}}}),captions:[{id:"private-cue",startMs:1000,endMs:3000,text:"yes yes"}]};
const a:StudioDraft={schema_version:"whataboutit.studio-draft.v1",episode_id:"private-id",source_revision:"x",draft_revision:String(d.version),timebase:{numerator:1,denominator:90000},duration_ticks:1800000,assets:[],mappings:{speaker_cameras:{},speaker_microphones:{},wide_camera:null,provenance:"fixture"},available_capabilities:["cut"],recording_state:"idle",resources:{free_bytes:0,memory_bytes:0,export_available:false}};
const c=buildLocalModelContext(d,a,"Remove that part",nonce,{startMs:1000,endMs:3000});
const reply=(ops:unknown[],n=nonce)=>JSON.stringify({schema:"studio.local-suggestion.v1",nonce:n,operations:ops});
describe("bounded model suggestions",()=>{
 it("uses exact source evidence, excludes episode identifiers and preserves repeated speech",()=>{expect(c.prompt).not.toContain("private-id");expect(c.prompt).not.toContain("private-cue");expect(c.prompt).toContain("yes yes");expect(parseLocalModelSuggestion(reply([{kind:"cut",ref:"cue-1",reason:"Review repeated phrase"}]),c)).toEqual([{kind:"cut",start_ticks:90000,end_ticks:270000,reason:"Review repeated phrase",evidence_reference:"cue-1"}]);});
 it("rejects foreign request, invented cue, unapproved fields and prose",()=>{for(const s of [reply([{kind:"cut",ref:"cue-9",reason:"bad"}]),reply([{kind:"cut",ref:"selection",reason:"bad"}],"foreign"),reply([{kind:"cut",ref:"selection",reason:"bad",start_ticks:1}]),"I edited it",reply([])])expect(()=>parseLocalModelSuggestion(s,c)).toThrow();});
 it("does not share partial cues",()=>{expect(()=>buildLocalModelContext(d,a,"review",nonce,{startMs:2000,endMs:3000})).toThrow();});
 it("allows only attested aliases and bounded treatment",()=>{const v={...c,tracks:[{ref:"track-1",assetId:"mic",label:"Guest",kind:"microphone" as const,value:1}]};expect(parseLocalModelSuggestion(reply([{kind:"microphone-gain",ref:"track-1",value:1.2,reason:"adjust gain"}]),v)[0]).toMatchObject({asset_id:"mic",gain:1.2,start_ticks:0,end_ticks:1800000});expect(()=>parseLocalModelSuggestion(reply([{kind:"microphone-gain",ref:"track-1",value:3,reason:"bad"}]),v)).toThrow();});
});
