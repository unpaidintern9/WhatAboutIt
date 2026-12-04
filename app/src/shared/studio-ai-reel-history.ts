/** Persisted local export metadata is not signed authority. Recovery must verify the actual file before returning a receipt. */
import type {ReelPlan,ReelReceipt,ReelRequest} from "./studio-ai-reel-types";
import {validateReelRequest,validateReelCoverage} from "./studio-ai-reel";
const record=(v:unknown):Record<string,unknown>=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:{};
const sha=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
export const localReelId=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
export function storeReelReceipt(scopeHash:string,plan:ReelPlan,receipt:ReelReceipt){
 if(!sha(scopeHash))throw Error("Invalid local receipt scope.");
 const stored:Partial<ReelReceipt>={...receipt};delete stored.playbackUrl;
 return {schema:"whataboutit.local-reel-receipt.v2",scopeHash,plan,receipt:stored};
}
export function recoverReelMetadata(input:unknown,scopeHash:string,episodeId:string,id:string,digest:(v:unknown)=>string){
 const x=record(input),p=record(x.plan),r=record(x.receipt);
 if(x.schema!=="whataboutit.local-reel-receipt.v2"||!sha(scopeHash)||x.scopeHash!==scopeHash||!localReelId(id)||p.id!==id||r.id!==id||p.episodeId!==episodeId||r.episodeId!==episodeId||!sha(p.planHash)||r.planHash!==p.planHash||!sha(p.sourceRevision)||!sha(r.sha256))throw Error("Local receipt scope or identity mismatch.");
 if(!Number.isSafeInteger(p.draftVersion)||Number(p.draftVersion)<1||!Number.isSafeInteger(p.expiresAt)||!Array.isArray(p.sourceChecks)||p.sourceChecks.length<4||p.sourceChecks.length>5||!Array.isArray(p.shots)||!p.shots.length||p.shots.length>128||!Array.isArray(p.captions)||p.captions.length>500)throw Error("Invalid local receipt metadata.");
 const plan=p as unknown as ReelPlan,{planHash,expiresAt,...body}=plan;
 if(!Number.isSafeInteger(expiresAt)||digest(body)!==planHash)throw Error("Local plan digest mismatch.");
 const req:ReelRequest={episodeId,expectedIdentity:"",startMs:plan.startMs,endMs:plan.endMs,cameraA:plan.cameraA,cameraB:plan.cameraB,micA:plan.micA,micB:plan.micB,wideCamera:plan.wideCamera,mode:plan.mode,syncConfirmed:true,captions:plan.captions.length>0,captionSize:plan.captionSize,sourceBasis:plan.sourceBasis,speechAware:!!plan.speechEvidence,faceCenter:!!plan.faceTracks?.length,priorReelId:plan.priorReelId};
 const ids=validateReelRequest(req,plan.endMs);validateReelCoverage(req,plan.sourceChecks);
 if(ids.length!==plan.sourceChecks.length||new Set(plan.sourceChecks.map(s=>s.id)).size!==ids.length)throw Error("Duplicate source metadata.");
 const duration=plan.endMs-plan.startMs;
 if(plan.shots[0].startMs!==0||plan.shots.at(-1)?.endMs!==duration||plan.shots.some((s,i)=>!["speaker-a","speaker-b","stack","wide"].includes(s.layout)||s.layout==="wide"&&!plan.wideCamera||!Number.isSafeInteger(s.startMs)||!Number.isSafeInteger(s.endMs)||s.startMs%100||s.endMs%100||s.endMs<=s.startMs||i>0&&s.startMs!==plan.shots[i-1].endMs))throw Error("Invalid saved shot coverage.");
 if(plan.captions.some((c,i)=>!Number.isSafeInteger(c.startMs)||!Number.isSafeInteger(c.endMs)||c.startMs<0||c.endMs>duration||c.endMs<=c.startMs||typeof c.text!=="string"||!c.text.trim()||c.text.length>160||i>0&&c.startMs<plan.captions[i-1].endMs))throw Error("Invalid saved captions.");
 if(plan.width!==1080||plan.height!==1920||plan.fps!==30||plan.audio!=="continuous-two-microphone-mix"||plan.qualityStatus!=="EDITORIAL_REVIEW_REQUIRED"||r.technicalStatus!=="TECHNICALLY_VERIFIED"||r.ownerApproved!==false||r.qualityStatus!=="EDITORIAL_REVIEW_REQUIRED"||r.durationMs!==duration||r.width!==1080||r.height!==1920||r.fps!==30||r.audio!==plan.audio||r.shotCount!==plan.shots.length||r.captionCount!==plan.captions.length||!Number.isSafeInteger(r.bytes)||Number(r.bytes)<=0||r.priorReelId!==plan.priorReelId)throw Error("Invalid saved output claims.");
 const receipt:Omit<ReelReceipt,"playbackUrl">={id,episodeId,planHash,sha256:r.sha256,bytes:Number(r.bytes),width:1080,height:1920,fps:30,durationMs:duration,qualityStatus:"EDITORIAL_REVIEW_REQUIRED",technicalStatus:"TECHNICALLY_VERIFIED",ownerApproved:false,audio:plan.audio,shotCount:plan.shots.length,captionCount:plan.captions.length,revisionSource:{draftVersion:plan.draftVersion,sourceRevision:plan.sourceRevision,startMs:plan.startMs,endMs:plan.endMs,cameraA:plan.cameraA,cameraB:plan.cameraB,micA:plan.micA,micB:plan.micB,wideCamera:plan.wideCamera,mode:plan.mode,captions:req.captions,captionSize:plan.captionSize,enhanceAudio:!!plan.mastering,sourceBasis:plan.sourceBasis,speechAware:!!plan.speechEvidence,faceCenter:!!plan.faceTracks?.length},...(plan.priorReelId?{priorReelId:plan.priorReelId}:{})};
 return {plan,receipt};
}
