import type { ClipSubtitle } from "./export";

export const showReelPreferences = [
  {
    category: "brand-style",
    value: {
      tone: "Natural picture, conversational editing",
      note: "Option D captions: white Georgia Bold dialogue, blush script speaker names, hot-pink italics on the spoken payoff. Match camera lighting. Preserve skin texture. Skip face retouching, smoothing and added sharpening. Export portrait 2160x3840 from originals and identify upscales.",
    },
  },
  {
    category: "workflow",
    value: {
      note: "Pick a self-contained hook and a complete, surprising or useful payoff. Open on the speaker. Follow the isolated mics for camera cuts and caption names. Center the speaker at the same size with a little less headroom. Briefly show a listener only for a strong line with a verified visible reaction.",
    },
  },
] as const;
const clean = (s: string) => s.replace(/[{}\\\r\n]/g, " ").trim();
const clock = (ms: number) => {
  const ticks = Math.round(ms / 10);
  return (
    Math.floor(ticks / 360000) +
    ":" +
    String(Math.floor(ticks / 6000) % 60).padStart(2, "0") +
    ":" +
    String(Math.floor(ticks / 100) % 60).padStart(2, "0") +
    "." +
    String(ticks % 100).padStart(2, "0")
  );
};
const tokenize = (text: string) =>
  [...text.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu)].map((m) => ({
    word: m[0].toLowerCase().replace(/’/g, "'"),
    start: m.index!,
    end: m.index! + m[0].length,
  }));

/** Only emphasize the verified payoff when its words occur uniquely in this cut. */
export function showReelCaptions(cues: ClipSubtitle[], payoff?: string) {
  const lines = cues.map((c) => {
    const text = clean(c.text),
      match = /^(.{1,60}?) — (.+)$/u.exec(text);
    return { speaker: match?.[1] ?? "", dialogue: match?.[2] ?? text };
  });
  const words = lines.flatMap((line, i) =>
    tokenize(line.dialogue).map((t) => ({ ...t, i })),
  );
  const quote = tokenize(
    typeof payoff === "string" ? payoff.slice(0, 160) : "",
  );
  const matches =
    quote.length >= 2 && quote.length <= 14
      ? words.flatMap((w, i) =>
          w.word === quote[0].word &&
          quote.every((q, j) => words[i + j]?.word === q.word)
            ? [i]
            : [],
        )
      : [];
  const spans = new Map<number, { start: number; end: number }>();
  if (matches.length === 1)
    for (const w of words.slice(matches[0], matches[0] + quote.length)) {
      const span = spans.get(w.i);
      spans.set(w.i, { start: span?.start ?? w.start, end: w.end });
    }
  const events = lines.map(({ speaker, dialogue }, i) => {
    const span = spans.get(i);
    const end = span
      ? span.end + (/^[.,!?…]+/.exec(dialogue.slice(span.end))?.[0].length ?? 0)
      : 0;
    const text = span
      ? dialogue.slice(0, span.start) +
        "{\\i1\\1c&H8E32FF&}" +
        dialogue.slice(span.start, end) +
        "{\\i0\\1c&HFFFFFF&}" +
        dialogue.slice(end)
      : dialogue;
    const name = speaker
      ? "{\\fnSegoe Script\\fs39\\1c&HC49EFF&\\bord1.7}" +
        speaker +
        "\\N{\\rBrand}"
      : "";
    return (
      "Dialogue: 0," +
      clock(cues[i].startMs) +
      "," +
      clock(cues[i].endMs) +
      ",Brand,,0,0,0,," +
      name +
      text
    );
  });
  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    "PlayResX: 1080",
    "PlayResY: 1920",
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    "Style: Brand,Georgia,56,&H00FFFFFF,&H00FFFFFF,&H00180B19,&H60180B19,-1,0,0,0,100,100,0,0,1,2.2,1,2,90,90,238,1",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...events,
    "",
  ].join("\n");
}
