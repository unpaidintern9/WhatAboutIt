import {dialog} from "electron";
import {open,stat} from "node:fs/promises";
import {createHash} from "node:crypto";
import path from "node:path";
import {PART_SIZE,inspectUpload,uploadTicket,completeUpload,type AiUploadState,type UploadPin} from "../shared/studio-ai-upload";
import {jobId} from "../shared/studio-ai-production";
import {mediaWorkStatus} from "./media-work-scheduler";
type Json=Record<string,unknown>;
type Request=(path:string,body?:Json)=>Promise<Json>;
type Fetch=(url:string,init:RequestInit)=>Promise<Response>;
const identity=(s:{size:number;mtimeMs:number;ctimeMs:number;ino:number;dev:number})=>[s.size,s.mtimeMs,s.ctimeMs,s.ino,s.dev].join(":");
function guard(){const w=mediaWorkStatus();if(w.capturing>0||w.finalizing>0)throw new Error("Transfer paused while Studio records or saves.");}
export class StudioAiUpload {
 private selection?:{path:string;identity:string};
 private state?:AiUploadState;
 constructor(private readonly request:Request,private readonly fetchPart:Fetch,private readonly lifetime:AbortSignal){}
 snapshot(){return this.state?{...this.state}:undefined;}
 clear(){this.selection=undefined;this.state=undefined;}
 private check(){this.lifetime.throwIfAborted();guard();}
 async select(){
  this.check();if(this.state?.status==="uploading")throw new Error("Finish or abort the selected upload before choosing a new file.");
  const picked=await dialog.showOpenDialog({title:"Choose a recording for optional AI upload",properties:["openFile"],filters:[{name:"Audio or video",extensions:["wav","mp3","m4a","aac","flac","aiff","mp4","mov","mkv","webm","m4v"]}]});
  if(picked.canceled||!picked.filePaths[0])return;
  const selected=picked.filePaths[0],ext=path.extname(selected).toLowerCase(),kind=[".wav",".mp3",".m4a",".aac",".flac",".aiff"].includes(ext)?"audio":"video";
  if(![".wav",".mp3",".m4a",".aac",".flac",".aiff",".mp4",".mov",".mkv",".webm",".m4v"].includes(ext))throw new Error("Choose a supported media file.");
  const file=await open(selected,"r");
  try{
   const before=await file.stat();if(!before.isFile()||!Number.isSafeInteger(before.size)||before.size<1)throw new Error("Choose a nonempty media file.");
   const hash=createHash("sha256"),chunk=new Uint8Array(PART_SIZE);
   for(let offset=0;offset<before.size;){this.check();const n=Math.min(PART_SIZE,before.size-offset),r=await file.read(chunk,0,n,offset);if(r.bytesRead!==n)throw new Error("File changed while hashing.");hash.update(chunk.subarray(0,n));offset+=n;}
   if(identity(await file.stat())!==identity(before)||identity(await stat(selected))!==identity(before))throw new Error("File changed while hashing.");
   this.selection={path:selected,identity:identity(before)};
   this.state={name:path.basename(selected),bytes:before.size,sha256:hash.digest("hex"),kind,sent:0,status:"selected"};
  }finally{await file.close();}
 }
 async begin(resumeId?:string){
  this.check();const s=this.state;if(!s||!this.selection||s.status==="aborted")throw new Error("Choose the original file first.");
  if(s.status==="complete")return;
  if(resumeId!==undefined&&!jobId(resumeId))throw new Error("Invalid upload reference.");
  if(s.id&&resumeId&&s.id!==resumeId)throw new Error("Cannot replace an active upload reference.");
  if(identity(await stat(this.selection.path))!==this.selection.identity)throw new Error("Selected original changed. Choose it again.");
  if(!s.id){
   if(resumeId)s.id=resumeId;
   else {const r=await this.request("/v1/media/uploads",{bytes:s.bytes,sha256:s.sha256});if(!jobId(r.id))throw new Error("Upload reservation did not return a valid reference.");s.id=r.id;}
  }
  const current=inspectUpload({id:s.id,bytes:s.bytes,sha256:s.sha256},await this.request("/v1/media/uploads/"+s.id));
  s.sent=current.sent;s.status=current.complete?"complete":"uploading";
 }
 async next(){
  this.check();const s=this.state,sel=this.selection;if(!s?.id||!sel||s.status!=="uploading")throw new Error("Start or resume the selected upload first.");
  const pin={id:s.id,bytes:s.bytes,sha256:s.sha256};
  const current=inspectUpload(pin,await this.request("/v1/media/uploads/"+s.id));s.sent=current.sent;
  if(current.complete){s.status="complete";return;}
  const file=await open(sel.path,"r");try{
   if(identity(await file.stat())!==sel.identity||identity(await stat(sel.path))!==sel.identity)throw new Error("Selected original changed. Transfer held.");
   let part=1;while(part<=current.count&&current.parts.has(part))part++;
   if(part>current.count){this.check();completeUpload(pin,await this.request("/v1/media/uploads/"+s.id+"/complete",{}));s.sent=s.bytes;s.status="complete";return;}
   const offset=(part-1)*PART_SIZE,n=Math.min(PART_SIZE,s.bytes-offset),chunk=new Uint8Array(n);
   const read=await file.read(chunk,0,n,offset);if(read.bytesRead!==n||identity(await file.stat())!==sel.identity)throw new Error("Original changed during transfer.");
   this.check();
   const ticket=uploadTicket(pin,part,n,await this.request("/gateway/upload-ticket",{upload_id:s.id,part_number:part}));
   this.check();
   const response=await this.fetchPart(ticket.url,{method:"PUT",headers:{authorization:ticket.authorization,"content-type":"application/octet-stream"},body:chunk,credentials:"omit",redirect:"error",signal:AbortSignal.any([this.lifetime,AbortSignal.timeout(120000)])});
   await response.body?.cancel().catch(()=>undefined);
   if(!response.ok)throw new Error("Upload part failed (HTTP "+response.status+"). Resume from committed parts.");
   s.sent=Math.min(s.bytes,current.sent+n);
  }finally{await file.close();}
 }
 async verify(id:string):Promise<UploadPin>{
  const s=this.state;if(!s?.id||id!==s.id||s.kind!=="audio"||s.status!=="complete")throw new Error("Select a verified completed audio upload.");
  const pin={id:s.id,bytes:s.bytes,sha256:s.sha256};
  if(!inspectUpload(pin,await this.request("/v1/media/uploads/"+id)).complete)throw new Error("Upload integrity is not complete.");
  return pin;
 }
 async abort(){const s=this.state;if(!s?.id||s.status!=="uploading")throw new Error("No active upload.");await this.request("/v1/media/uploads/"+s.id+"/abort",{});s.status="aborted";this.selection=undefined;}
}
