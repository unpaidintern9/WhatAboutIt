import {describe,expect,it} from "vitest";
import {parseEditorialEvidence,parseProductionEvidence} from "./studio-ai-evidence";
describe("editorial evidence",()=>{
 it("distinguishes proposed, eligible, reused and new render counts",()=>{const v=parseEditorialEvidence({requested_count:5,returned_count:3,production_eligible_count:1,new_render_actions:0,reused_clip_count:1,shortfall:2,shortfall_reason:"not grounded"});expect(v).toMatchObject({requested:5,proposed:3,eligible:1,newRender:0,reused:1,shortfall:2,reason:"not grounded"});});
 it("does not invent unavailable measurements or accepted pacing",()=>{expect(parseProductionEvidence({}).audio).toEqual([]);expect(parseProductionEvidence({pacing_review:{status:"REVIEW_UNRESOLVED_RETAIN_ORIGINAL"},audio_quality_acceptance:{actual_integrated_lufs:-16.2,actual_true_peak_dbtp:-1.1}})).toMatchObject({audio:["-16.20 LUFS","-1.10 dBTP"],audioAccepted:false,pacing:{unresolved:true}});});
});
