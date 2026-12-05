import{digest}from'./episode-plan.mjs';
import{validateStudioExecutorPlan}from'./studio-editing-contract.mjs';
const same=async(a,b)=>(await digest(a))===(await digest(b));
/** Shared backend/native boundary. No model prose, local I/O or execution authority. */
export async function validateLocalProposal(p,binding){
 const fail=()=>{throw Error('LOCAL_PROPOSAL_BINDING');};
 if(!p||p.schema_version!=='whataboutit.local-proposal.v1'||p.execution_authorized!==false||p.native_approval_required!==true||p.cloud_media_access!==false)fail();
 for(const k of['owner','project_id','local_episode_id','context_revision'])if(p[k]!==binding[k])fail();
 const d=binding.draft;if(!d||p.source_revision!==d.source_revision||p.expected_draft_revision!==d.draft_revision)fail();
 const assets=d.assets.map(({asset_id,sha256,source_revision})=>({asset_id,sha256,source_revision}));if(!await same(p.asset_identities,assets))fail();
 const checked=validateStudioExecutorPlan(p.plan,d,{profile:'studio-v26'});
 if(!await same(checked.effective_production,p.plan.effective_production)||await digest(p.plan)!==p.plan_hash)fail();
 const identity={owner:p.owner,project_id:p.project_id,local_episode_id:p.local_episode_id,context_revision:p.context_revision,source_revision:p.source_revision,expected_draft_revision:p.expected_draft_revision,asset_identities:p.asset_identities,plan_hash:p.plan_hash};
 if(await digest(identity)!==p.proposal_hash)fail();
 return{plan:structuredClone(p.plan),timing:checked.timing,execution_authorized:false};
}
