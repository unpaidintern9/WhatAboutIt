import {describe,expect,it} from "vitest";
import {parseProducerExtras,parseRelationships} from "./studio-ai-producer";
import {parseCaptionEditorial,directionSuffix,cameraCapabilities,renderDirectionEvidence} from "./studio-ai-v26-direction";
import {parsePlan} from "./studio-ai-production";
const sha="a".repeat(64),turn="b".repeat(32);
const span=(start:number,text:string)=>({start_id:"s"+start,end_id:"e"+start,start_ticks:start,end_ticks:start+90000,exact_quote:text});
const relationship={kind:"context-dependency",a:span(0,"That thing we mentioned"),b:span(180000,"A specific earlier explanation"),reasoning:"Possible connection",uncertainty:"Review required",status:"EDITORIAL_REVIEW_REQUIRED",owner_approved:false,reaction_cue_authorized:false};
describe("Sprint 26 producer presentation",()=>{
 it("treats production advice as discussion only",()=>{const v={producer_intent:{intent:"production-advice"},plan_hash:sha,plan:{actions:[{tool_id:"render"}],estimated_usd:1}};expect(parseProducerExtras(v)?.intent).toBe("production-advice");expect(parsePlan(v,true,2)).toBeUndefined();});
 it("retains earlier suggestion and unsupported memory outcome",()=>{expect(parseProducerExtras({discussion_selection:{source_turn_id:turn,ordinal:2,text:"Earlier idea"},memory_update:{kind:"preference_not_saved",approved:false,message:"Not saved"}})).toMatchObject({discussion:{turnId:turn,ordinal:2,text:"Earlier idea"},preferenceOutcome:"Not saved"});});
 it("downgrades unanchored dependency and holds non-review relationships",()=>{const e={source_revision:"r",source_artifact_sha256:sha,relationships:[relationship]};expect(parseRelationships(e)[0].kind).toBe("thematic-link");expect(parseRelationships({...e,relationships:[{...relationship,owner_approved:true}]})).toEqual([]);expect(parseRelationships({...e,relationships:[{...relationship,dependency_evidence:{dependent_reference:"That thing",required_context:"earlier explanation"}}]})[0].kind).toBe("context-dependency");});
 it("uses live camera capability and edit-only controls",()=>{expect(cameraCapabilities({}).maxSourceSeconds).toBe(90);expect(cameraCapabilities({camera_direction:{policy_revision:"conversation-v2",wide_styles:["balanced","more","speaker-focus"]},representative_production:{normalized_finalization_max_source_seconds:120}})).toEqual({supported:true,maxSourceSeconds:120});expect(directionSuffix({wide_preference:"more"})).toContain("For this edit only");expect(directionSuffix({wide_preference:"more"})).toContain("do not save a standing preference");});
 it("distinguishes exact caption duplicates from repeated words at different times",()=>{const cue={start_ticks:0,end_ticks:90000,text:"yes yes"};expect(renderDirectionEvidence({captions:[cue,cue,{...cue,start_ticks:90000,end_ticks:180000}]}).captions).toMatchObject({valid:3,duplicateExact:1});});
});

describe("backend caption editorial evidence",()=>{
 it("surfaces review-only output ranges and rejects correction claims",()=>{
 const v={schema_version:1,clock:"output_ticks_90000",status:"EDITORIAL_REVIEW_REQUIRED",concerns:[{kind:"repeated_word_requires_source_listening",start_ticks:90000,end_ticks:180000,automatic_correction:false}],additional_concerns:0,listening_performed:false,word_accuracy_verified:false,source_quotations_modified:false,automatic_word_removal:false};
 expect(parseCaptionEditorial(v)?.concerns).toEqual([{kind:"repeated_word_requires_source_listening",startTicks:90000,endTicks:180000}]);
 expect(parseCaptionEditorial({...v,automatic_word_removal:true})).toBeUndefined();
 expect(parseCaptionEditorial({...v,concerns:[{...v.concerns[0],automatic_correction:true}]})).toBeUndefined();
 expect(parseCaptionEditorial({...v,clock:"source_ticks"})).toBeUndefined();
 });
});
