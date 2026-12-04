import {record,rows,digest,jobId,ticks,string} from "./studio-ai-production";
export const PART_SIZE=8*1024*1024;
export const AI_UPLOAD_BACKEND="https://whataboutit-ai.whataboutit-collab.workers.dev";
export type AiUploadState={name:string;bytes:number;sha256:string;kind:"audio"|"video";id?:string;sent:number;status:"selected"|"uploading"|"complete"|"aborted"};
export type UploadPin={id:string;bytes:number;sha256:string};
export function inspectUpload(pin:UploadPin,value:unknown){
 const u=record(value),integrity=record(u.integrity);
 if(!jobId(pin.id)||u.id!==pin.id||u.bytes!==pin.bytes||integrity.expected_sha256!==pin.sha256||!["uploading","complete"].includes(string(u.status))||!Array.isArray(u.parts))throw new Error("Upload does not match the selected file.");
 if(u.status==="complete"&&(!string(u.revision)||!string(u.object_key)||integrity.sha256!==pin.sha256||!integrity.verified_at))throw new Error("Completed upload is missing its integrity receipt.");
 const count=Math.ceil(pin.bytes/PART_SIZE),parts=new Map<number,number>();
 for(const p of rows(u.parts)){if(!ticks(p.partNumber)||p.partNumber<1||p.partNumber>count||p.bytes!==Math.min(PART_SIZE,pin.bytes-(p.partNumber-1)*PART_SIZE)||parts.has(p.partNumber))throw new Error("Invalid committed part receipt.");parts.set(p.partNumber,p.bytes as number);}
 return {complete:u.status==="complete",parts,count,sent:u.status==="complete"?pin.bytes:[...parts.values()].reduce((a,b)=>a+b,0)};
}
export function uploadTicket(pin:UploadPin,part:number,bytes:number,value:unknown){
 const t=record(value),url=AI_UPLOAD_BACKEND+"/v1/media/uploads/"+pin.id+"/parts/"+part;
 if(!jobId(pin.id)||!digest(pin.sha256)||!ticks(part)||part<1||t.url!==url||t.method!=="PUT"||t.expected_bytes!==bytes||typeof t.authorization!=="string"||!t.authorization.startsWith("Bearer ")||t.authorization.length>8192)throw new Error("Invalid exact-part authorization.");
 return {url,authorization:t.authorization};
}
export function completeUpload(pin:UploadPin,value:unknown){
 const v=record(value),integrity=record(v.integrity);
 if(v.id!==pin.id||v.bytes!==pin.bytes||(v.sha256??integrity.sha256)!==pin.sha256||!string(v.revision)||!string(v.key)||!(v.readback_verified===true||integrity.verified_at))throw new Error("Whole-original readback receipt missing.");
}
