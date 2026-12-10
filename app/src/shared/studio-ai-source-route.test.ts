import {describe,expect,it} from "vitest";
import {cloudEpisodeContext,localReelIntent} from "./studio-ai-source-route";

describe("Studio AI source routing",()=>{
  const local={id:"local-episode",title:"Local recording"};
  const cloud={id:"cloud-episode",title:"Cloud recording"};
  it("does not attach an unverified local episode to a cloud request",()=>{
    expect(cloudEpisodeContext(local,undefined,undefined)).toBeUndefined();
    expect(cloudEpisodeContext(local,undefined,"another-episode")).toBeUndefined();
  });
  it("uses only an explicit or positively verified cloud episode",()=>{
    expect(cloudEpisodeContext(cloud,cloud,undefined)).toBe(cloud);
    expect(cloudEpisodeContext(cloud,undefined,cloud.id)).toBe(cloud);
  });
  it("routes local reel creation while leaving ordinary discussion alone",()=>{
    expect(localReelIntent("Create a reel from this episode")).toBe(true);
    expect(localReelIntent("Find the best highlights")).toBe(true);
    expect(localReelIntent("Propose a reel from supported source material and let me review the plan before rendering.")).toBe(true);
    expect(localReelIntent("I need a reel from this recording")).toBe(true);
    expect(localReelIntent("What is a reel?")).toBe(false);
  });
});
