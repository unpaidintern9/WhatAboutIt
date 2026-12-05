/** Additive engineering policy, from engineering-policy-cumulative-web-studio-v1.
 * Server admission is authoritative. Historical counts are accounting, never permission. */
export type EngineeringInferencePolicy={
 suspended:boolean; applies_to_requester:boolean;
 authorization_status:"active"|"expired"|"revoked"|"not_authorized";
 grant_id:string|null; expires_at:string|null; counter_namespace:string;
 historical_attempts:number; historical_limit:number; count_is_admission_blocker:boolean;
 usage_history_preserved:true; spending_and_rate_limits_apply:true; requester_identity_unchanged:true;
};
export type StudioPolicyState={conversationAvailable:boolean;mediaAvailable:boolean;mediaPaused?:boolean;relationship:"own_grant"|"authorized_engineering_sponsorship"|"legacy"|"unknown";engineering?:EngineeringInferencePolicy;reason:string};
const obj=(v:unknown):Record<string,unknown>=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:{};
const bounded=(v:unknown):v is string=>typeof v==="string"&&v.length>0&&v.length<=512;
const nonnegative=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
export function parseEngineeringInference(input:unknown):EngineeringInferencePolicy|undefined{
 const v=obj(input);
 if(typeof v.suspended!=="boolean"||typeof v.applies_to_requester!=="boolean"||typeof v.count_is_admission_blocker!=="boolean"||!["active","expired","revoked","not_authorized"].includes(String(v.authorization_status))||!(v.grant_id===null||bounded(v.grant_id))||!(v.expires_at===null||bounded(v.expires_at)&&Number.isFinite(Date.parse(v.expires_at)))||!bounded(v.counter_namespace)||!nonnegative(v.historical_attempts)||!nonnegative(v.historical_limit)||v.usage_history_preserved!==true||v.spending_and_rate_limits_apply!==true||v.requester_identity_unchanged!==true)return undefined;
 return {suspended:v.suspended,applies_to_requester:v.applies_to_requester,authorization_status:v.authorization_status as EngineeringInferencePolicy["authorization_status"],grant_id:v.grant_id,expires_at:v.expires_at,counter_namespace:v.counter_namespace,historical_attempts:v.historical_attempts,historical_limit:v.historical_limit,count_is_admission_blocker:v.count_is_admission_blocker,usage_history_preserved:true,spending_and_rate_limits_apply:true,requester_identity_unchanged:true};
}
export function deriveStudioPolicy(capabilities:unknown,policy:unknown,now=Date.now()):StudioPolicyState{
 const caps=obj(capabilities),p=obj(policy),grant=obj(p.owner_trial),raw=grant.budget_relationship,relationship=raw==="own_grant"||raw==="authorized_engineering_sponsorship"?raw:raw===undefined?"legacy":"unknown";
 const engineering=parseEngineeringInference(p.engineering_inference);
 const declaredEngineering=p.engineering_inference!==undefined&&p.engineering_inference!==null;
 const engineeringActive=!!engineering&&engineering.applies_to_requester&&engineering.authorization_status==="active"&&!!engineering.grant_id&&!!engineering.expires_at&&Date.parse(engineering.expires_at)>now;
 const engineeringBlocked=(declaredEngineering&&!engineering)||!!engineering?.applies_to_requester&&!engineeringActive;
 const registry=obj(caps.tool_contract),chat=Array.isArray(registry.tools)?registry.tools.map(obj).find(x=>x.tool_id==="whataboutit.chat"):undefined;
 const open=caps.processing_window_open===true;
 const conversationAvailable=open&&chat?.available!==false&&chat?.enabled!==false&&!engineeringBlocked&&relationship!=="unknown"&&(relationship!=="authorized_engineering_sponsorship"||engineeringActive);
 const own=relationship==="own_grant"||relationship==="legacy";
 const activeGrant=grant.state==="approved"&&typeof grant.expires_at==="string"&&Date.parse(grant.expires_at)>now;
 const mediaPaused=obj(p.media_execution_pause).active===true||caps.media_execution_paused===true;
 const mediaAvailable=!mediaPaused&&open&&own&&activeGrant&&!engineeringBlocked&&grant.assistant_execution_available!==false&&p.assistant_execution_available!==false&&caps.assistant_execution_available!==false;
 return {conversationAvailable,mediaAvailable,mediaPaused,relationship,engineering,reason:mediaPaused?"AI media execution is paused. Discussion and reversible local draft proposals remain available.":!open?"Server processing window is closed.":engineeringBlocked?"Engineering authorization unavailable or expired.":relationship==="authorized_engineering_sponsorship"?"Engineering sponsorship permits conversation only; cloud media needs an owner grant.":!mediaAvailable?"Cloud media admission unavailable; read-only results and local tools are independent.":"Server admission still applies to every request."};
}
/** Honor Retry-After even when longer than 120 seconds. Chunk very long timers. */
export function retryDeadline(header:string|null,now=Date.now()){
 const raw=header?.trim();let delay=10000;
 if(raw){const n=/^\d+$/.test(raw)?Number(raw)*1000:Date.parse(raw)-now;if(Number.isFinite(n)&&n>=0)delay=n;}
 return now+Math.min(Number.MAX_SAFE_INTEGER-now,Math.max(3000,delay));
}
export function retryDelay(deadline:number,now=Date.now()):number|undefined{
 return deadline>now?Math.min(2147483647,Math.ceil(deadline-now)):undefined;
}
