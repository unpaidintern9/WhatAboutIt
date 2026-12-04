import {describe,expect,it} from "vitest";
import {PART_SIZE,AI_UPLOAD_BACKEND,inspectUpload,uploadTicket,completeUpload} from "./studio-ai-upload";
const pin={id:"12345678-1234-1234-1234-123456789abc",bytes:PART_SIZE+1,sha256:"a".repeat(64)};
describe("exact source multipart upload",()=>{
 it("resumes only identical file and committed part bytes",()=>{const u={id:pin.id,bytes:pin.bytes,status:"uploading",integrity:{expected_sha256:pin.sha256},parts:[{partNumber:1,bytes:PART_SIZE}]};expect(inspectUpload(pin,u).sent).toBe(PART_SIZE);expect(()=>inspectUpload({...pin,sha256:"b".repeat(64)},u)).toThrow();expect(()=>inspectUpload(pin,{...u,parts:[{partNumber:1,bytes:5}]})).toThrow();});
 it("holds foreign part URLs and incorrect ticket bytes",()=>{const url=AI_UPLOAD_BACKEND+"/v1/media/uploads/"+pin.id+"/parts/2";const v={url,method:"PUT",expected_bytes:1,authorization:"Bearer fixture"};expect(uploadTicket(pin,2,1,v).url).toBe(url);expect(()=>uploadTicket(pin,2,1,{...v,url:"https://other.test/part"})).toThrow();expect(()=>uploadTicket(pin,2,2,v)).toThrow();});
 it("requires whole-original readback evidence",()=>{expect(()=>completeUpload(pin,{id:pin.id,bytes:pin.bytes,sha256:pin.sha256,revision:"r",key:"k"})).toThrow();expect(()=>completeUpload(pin,{id:pin.id,bytes:pin.bytes,sha256:pin.sha256,revision:"r",key:"k",readback_verified:true})).not.toThrow();});
});
