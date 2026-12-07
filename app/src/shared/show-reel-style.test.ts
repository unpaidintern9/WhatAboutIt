import { describe, expect, it } from "vitest";
import { showReelCaptions } from "./show-reel-style";

const cue = (text: string, index = 0) => ({
  text,
  startMs: index * 1000,
  endMs: (index + 1) * 1000,
});
describe("show reel captions", () => {
  it("emphasizes a uniquely spoken payoff across adjacent caption cards", () => {
    const script = showReelCaptions(
      [cue("Susan — What a date"), cue("Susan — in bed!", 1)],
      "date in bed",
    );
    expect(script).toContain("Segoe Script");
    expect(script).toContain("Susan\\N");
    expect(script).toContain("\\1c&H8E32FF&}date{");
    expect(script).toContain("\\1c&H8E32FF&}in bed!{");
  });
  it("leaves ambiguous or missing payoffs white and keeps unlabeled speakers unnamed", () => {
    const cues = [cue("Good grief! Good grief!")];
    for (const payoff of ["good grief", "wrong words"]) {
      const script = showReelCaptions(cues, payoff);
      expect(script).not.toContain("8E32FF");
      expect(script).not.toContain("Segoe Script");
    }
  });
});
