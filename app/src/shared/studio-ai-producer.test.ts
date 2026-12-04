import {describe,expect,it} from "vitest";
import {parseProducerExtras,resolvedArtifacts,safePlaybackGrant,groundedSpan} from "./studio-ai-producer";
import {parsePlan} from "./studio-ai-production";
const job="12345678-1234-1234-1234-123456789abc",sha="a".repeat(64),origin="https://example.test";
const artifact={job_id:job,duration_seconds:30,artifact:{url:"/v1/jobs/"+job+"/artifacts/media",key:"jobs/"+job+"/media",bytes:200,sha256:sha,content_type:"video/mp4"},owner_approved:false,quality_status:"EDITORIAL_REVIEW_REQUIRED"};
describe("Sprint 24 producer boundary",()=>{
 it("accepts zero-action dialogue without production approval",()=>{expect(parseProducerExtras({producer_intent:{intent:"brainstorm"}})?.intent).toBe("brainstorm");expect(parsePlan({producer_intent:{intent:"brainstorm"},plan_hash:sha,plan:{actions:[{tool_id:"tool"}],estimated_usd:1}},true,5)).toBeUndefined();});
 it("rejects discussion authorization and missing tool identity",()=>{expect(parsePlan({plan_hash:sha,plan:{authorization:"discussion_only_never_execution",actions:[{tool_id:"tool"}],estimated_usd:1}},true,5)).toBeUndefined();expect(parsePlan({plan_hash:sha,plan:{actions:[{}],estimated_usd:1}},true,5)).toBeUndefined();});
 it("validates exact artifact path and preserves existing export status",()=>{expect(resolvedArtifacts([artifact,artifact])).toHaveLength(1);expect(resolvedArtifacts([{...artifact,artifact:{...artifact.artifact,url:"https://external.test/media"}}])).toEqual([]);expect(resolvedArtifacts([{...artifact,owner_approved:true}])).toEqual([]);});
 it("validates quotes and bounded source intervals",()=>{expect(groundedSpan({start_id:"w1",end_id:"w2",start_ticks:0,end_ticks:90000,exact_quote:"Words"})).toBeTruthy();expect(groundedSpan({start_id:"w1",end_id:"w2",start_ticks:0,end_ticks:90000000,exact_quote:"Words"})).toBeUndefined();});
 it("rejects foreign playback origins and expired tickets",()=>{expect(safePlaybackGrant(job,{url:origin+"/gateway/playback?ticket=x",expires_at:100,range_supported:true},origin,"video",0).jobId).toBe(job);expect(()=>safePlaybackGrant(job,{url:"https://other.test/gateway/playback?ticket=x",expires_at:100,range_supported:true},origin,"video",0)).toThrow();expect(()=>safePlaybackGrant(job,{url:origin+"/gateway/playback?ticket=x",expires_at:100,range_supported:true},origin,"video",101000)).toThrow();});
});
