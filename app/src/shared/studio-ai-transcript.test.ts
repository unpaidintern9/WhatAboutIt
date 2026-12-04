import {describe,expect,it} from "vitest";
import {mapVerifiedPage,transcriptParents,mergeVerifiedTranscript} from "./studio-ai-transcript";
const id="a".repeat(32),sha="b".repeat(64);
const receipt={sha256:sha,bytes:100};
const parent={episode_id:id,status:"succeeded",source_start_ticks:90000,duration_ticks:180000,clock_mappings:[{track_id:"audio-1",clock_mode:"linear",offset_ticks:-90000}]};
const analysis={duration_ticks:270000,parents:[parent],segments:[{episode_id:id,index:0,start_ticks:90000,end_ticks:270000,transcript:{receipt}}]};
const page={segment_index:0,track_id:"audio-1",receipt,transcript:{inference_executed:false,source_mapping:{index:0,scale:1,clock:{numerator:1,denominator:1,offset_ticks:-90000},master_start_ticks:0,master_end_ticks:180000},intervals:[{id:"w1",start_ticks:0,end_ticks:90000,text:"Exact words"}]}};
describe("verified transcript pages",()=>{
 it("maps exact parent receipt and linear clock to original source",()=>{expect(transcriptParents(analysis)).toHaveLength(1);const v=mapVerifiedPage(analysis,id,page)!;expect(v.rows[0]).toMatchObject({startTicks:90000,endTicks:180000,text:"Exact words"});expect(v.reused).toBe(true);expect(mergeVerifiedTranscript(v.rows,v.rows)).toHaveLength(1);});
 it("rejects changed receipt and mismatched time mapping",()=>{expect(mapVerifiedPage(analysis,id,{...page,receipt:{...receipt,bytes:101}})).toBeUndefined();expect(mapVerifiedPage(analysis,id,{...page,transcript:{...page.transcript,source_mapping:{...page.transcript.source_mapping,scale:2}}})).toBeUndefined();});
});
