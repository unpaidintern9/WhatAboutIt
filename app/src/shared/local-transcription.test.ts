import { describe, expect, it } from "vitest";
import { parseWhisperJson } from "./local-transcription";

describe("local Whisper transcription", () => {
  it("turns verified Whisper JSON offsets into editable caption cues", () => {
    expect(parseWhisperJson({
      transcription: [
        { offsets: { from: 1250, to: 3440 }, text: "  Welcome   to the show. " },
        { offsets: { from: 3440, to: 6510 }, text: "Today we have a guest." }
      ] }, "episode-a"))
      .toEqual([
        { id: "episode-a-1", startMs: 1250, endMs: 3440, text: "Welcome to the show." },
        { id: "episode-a-2", startMs: 3440, endMs: 6510, text: "Today we have a guest." }
      ]);
  });

  it("splits a Whisper cue at an observed microphone handoff",()=>{
    const tokens=[{text:" A",offsets:{from:0,to:500}},{text:" B",offsets:{from:500,to:1000}}];
    const result=parseWhisperJson({transcription:[{text:"A B",offsets:{from:0,to:1000},tokens}]},"cut",[
      {name:"Susan",db:[-18,-19,-19,-20,-20,-45,-46,-48,-48,-48]},
      {name:"Morgan",db:[-47,-49,-48,-49,-48,-20,-19,-19,-18,-18]}
    ]);
    expect(result.map(c=>[c.text,c.speaker,c.startMs,c.endMs])).toEqual([["A","Susan",0,500],["B","Morgan",500,1000]]);
  });
  it("keeps text unattributed for an even microphone mix",()=>{
    const c=parseWhisperJson({transcription:[{text:"Right.",offsets:{from:0,to:400}}]},"clip",[
      {name:"Susan",db:[-24,-25,-23,-22]},{name:"Morgan",db:[-25,-23,-24,-22]}]);
    expect(c[0].text).toBe("Right.");expect(c[0].speaker).toBeUndefined();
  });

  it("accepts timestamp strings and ignores invalid or empty segments", () => {
    expect(parseWhisperJson({
      transcription: [
        { timestamps: { from: "00:00:02,500", to: "00:00:04,000" }, text: " Usable " },
        { offsets: { from: 5000, to: 4000 }, text: "Backwards" },
        { offsets: { from: 5000, to: 6000 }, text: " " }
      ] }))
      .toEqual([{ id: "caption-whisper-1", startMs: 2500, endMs: 4000, text: "Usable" }]);
  });
});
