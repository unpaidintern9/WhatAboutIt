import { describe, expect, it } from "vitest";
import { aiContext, AI_GATEWAY, validAiReference, validStudioEpisode } from "./studio-ai";
describe("Studio AI integration contract",()=>{
  it("pins the existing HTTPS gateway",()=>{expect(AI_GATEWAY).toBe("https://whataboutit-ai-gateway.whataboutit-collab.workers.dev");});
  it("rejects untrusted path references",()=>{expect(validStudioEpisode("../other")).toBe(false);expect(validAiReference("https://example.com")).toBe(false);expect(validStudioEpisode("episode-123")).toBe(true);});
  it("sends only the selected Studio identifier, never file paths or local media",()=>{expect(aiContext("episode-123",false,[]).project).toEqual({episode_id:null,studio_episode_id:"episode-123",audio_upload_ids:[],job_ids:[]});});
  it("retains inherited project context only without an explicit selection",()=>{expect(aiContext(undefined,true,[]).project).toEqual({});expect(aiContext("episode-123",true,[]).project).toMatchObject({studio_episode_id:"episode-123"});});
  it("omits unmatched responses from recovered conversations",()=>{expect(aiContext(undefined,true,[{role:"assistant",text:"old reply"}]).history).toEqual([]);});
  it("bounds chat history and preserves role ordering",()=>{const history=Array.from({length:10},(_,i)=>({role:i%2===0?"user" as const:"assistant" as const,text:"a".repeat(2500)}));const result=aiContext(undefined,false,history);expect(result.history).toHaveLength(6);expect(result.history[0].content).toHaveLength(2000);});
});
