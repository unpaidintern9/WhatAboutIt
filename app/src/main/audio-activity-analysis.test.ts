import { describe, expect, it } from "vitest";
import { createSilenceAnalysisArguments, deriveActivitySegments, parseEbur128Levels, parseSilenceSegments } from "./audio-activity-analysis";

describe("audio activity analysis", () => {
  it("parses real ebur128 frame log lines", () => {
    const levels = parseEbur128Levels(["[Parsed_ebur128_0] t: 0.500 TARGET:-23 LUFS M: -31.2 S:-120.7", "[Parsed_ebur128_0] t: 1.500 TARGET:-23 LUFS M: -18.4 S: -29.0"].join("\n"));

    expect(levels).toEqual([
      { timestampMs: 500, db: -31.2 },
      { timestampMs: 1500, db: -18.4 }
    ]);
  });

  it("switches cameras only after a microphone stays strongest", () => {
    const sourceA = {
      cameraTrackId: "camera-camera1",
      microphoneTrackId: "mic-morganMic"
    };
    const sourceB = {
      cameraTrackId: "camera-camera2",
      microphoneTrackId: "mic-guestMic"
    };
    const segments = deriveActivitySegments([
      {
        source: sourceA,
        levels: [0, 1000, 2000, 3000].map((timestampMs) => ({
          timestampMs,
          db: timestampMs < 2000 ? -12 : -35
        }))
      },
      {
        source: sourceB,
        levels: [0, 1000, 2000, 3000].map((timestampMs) => ({
          timestampMs,
          db: timestampMs < 2000 ? -38 : -10
        }))
      }
    ]);

    expect(segments.map((segment) => segment.cameraTrackId)).toEqual(["camera-camera1", "camera-camera2"]);
    expect(segments[1].startMs).toBe(2000);
  });

  it("holds the shot through bleed and isolated interruptions", () => {
    const readings = [[-20,-20,-35,-25,-35,-35],[-23,-23,-15,-25,-10,-10]].map((volumes,i)=>({
      source:{cameraTrackId:"camera"+i,microphoneTrackId:"mic"+i},
      levels:volumes.map((db,t)=>({db,timestampMs:500*t}))
    }));
    const segments=deriveActivitySegments(readings,500,4);
    expect(segments.map(s=>s.cameraTrackId)).toEqual(["camera1"]);
    expect(deriveActivitySegments(readings.map(r=>({...r,levels:r.levels.map(l=>({...l,db:-60}))})),500,4)).toEqual([]);
  });

  it("parses complete silence ranges from ffmpeg output", () => {
    expect(parseSilenceSegments(["[silencedetect] silence_start: 4.2", "[silencedetect] silence_end: 7.6 | silence_duration: 3.4", "[silencedetect] silence_start: 15", "[silencedetect] silence_end: 17.5 | silence_duration: 2.5"].join("\n"))).toEqual([
      { startMs: 4200, endMs: 7600 },
      { startMs: 15000, endMs: 17500 }
    ]);
  });

  it("mixes every saved microphone before declaring the whole conversation silent", () => {
    const argumentsList = createSilenceAnalysisArguments(["morgan-mic.m4a", "guest-mic.m4a", "extra-mic.m4a"]);

    expect(argumentsList).toEqual(expect.arrayContaining(["-i", "morgan-mic.m4a", "-i", "guest-mic.m4a", "-i", "extra-mic.m4a", "-filter_complex"]));
    expect(argumentsList.join(" ")).toContain("[0:a][1:a][2:a]amix=inputs=3");
    expect(argumentsList.join(" ")).toContain("silencedetect=noise=-42dB:d=0.8");
  });
});
