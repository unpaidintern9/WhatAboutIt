import fs from "node:fs/promises";
import path from "node:path";

type Sample = {
  startMs: number;
  endMs: number;
  reference: number[];
  target: number[];
};
function rgb(v: unknown): v is number[] {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    v.every(
      (x) => typeof x === "number" && Number.isFinite(x) && x > 0 && x < 255,
    )
  );
}
function sample(v: Sample) {
  return (
    v &&
    Number.isSafeInteger(v.startMs) &&
    Number.isSafeInteger(v.endMs) &&
    v.startMs >= 0 &&
    v.endMs > v.startMs &&
    rgb(v.reference) &&
    rgb(v.target)
  );
}
/** A calibration belongs to a specific camera file and an observed interval. */
export async function readReelLighting(
  folder: string,
  inputs: { filePath: string; track: { sourceAssetId?: string } }[],
) {
  const result = new Map<string, Sample[]>();
  const file = path.join(folder, "Session", "reel-lighting.json");
  const stat = await fs.stat(file).catch(() => undefined);
  if (!stat?.isFile() || stat.size > 128_000) return result;
  const data = await fs
    .readFile(file, "utf8")
    .then((text) => JSON.parse(text))
    .catch(() => undefined);
  if (data?.version !== 1) return result;
  for (const { track, filePath } of inputs) {
    const id = track.sourceAssetId;
    if (!id) continue;
    const camera = data.cameras?.[id];
    if (
      !Array.isArray(camera?.samples) ||
      camera.samples.length > 100 ||
      !camera.samples.every(sample)
    )
      continue;
    const source = await fs.stat(filePath).catch(() => undefined);
    if (
      source?.isFile() &&
      source.size === camera.bytes &&
      Math.abs(source.mtimeMs - camera.mtimeMs) < 2
    )
      result.set(id, camera.samples);
  }
  return result;
}
export function matchedLight(
  samples: Sample[] | undefined,
  time: number,
): string[] {
  const s = samples?.find((s) => s.startMs <= time && time < s.endMs);
  if (!s) return [];
  const channels = s.reference.map((base, i) => {
    const x = base / 255;
    const lift =
      Math.max(-0.065, Math.min(0.065, (s.target[i] - base) / 255)) /
      (4 * x * (1 - x));
    const knots = [0, 0.22, 0.5, 0.72, 1].map(
      (v) =>
        v.toFixed(3) +
        "/" +
        Math.max(0, Math.min(1, v + lift * 4 * v * (1 - v))).toFixed(4),
    );
    return "rgb"[i] + "='" + knots.join(" ") + "'";
  });
  return ["curves=" + channels.join(":")];
}
