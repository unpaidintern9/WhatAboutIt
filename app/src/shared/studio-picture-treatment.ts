import type { TimelineTrack } from "./timeline";

export type PictureTreatment = Partial<Pick<TimelineTrack, "brightness" | "contrast" | "saturation" | "temperature" | "tint" | "denoise" | "sharpness">>;

export function pictureFilters(track?: PictureTreatment): string[] {
  const brightness = ((track?.brightness ?? 0) / 100).toFixed(2);
  const contrast = ((track?.contrast ?? 100) / 100).toFixed(2);
  const saturation = ((track?.saturation ?? 100) / 100).toFixed(2);
  const temperature = ((track?.temperature ?? 0) * 0.0015).toFixed(3);
  const tint = ((track?.tint ?? 0) * 0.001).toFixed(3);
  const filters = [`eq=brightness=${brightness}:contrast=${contrast}:saturation=${saturation}`];
  if (track?.temperature || track?.tint) filters.push(`colorbalance=rm=${temperature}:bm=${(-Number(temperature)).toFixed(3)}:gm=${tint}`);
  if ((track?.denoise ?? 0) > 0) {
    const strength = ((track?.denoise ?? 0) / 25).toFixed(2);
    filters.push(`hqdn3d=${strength}:${strength}:${(Number(strength) * 1.5).toFixed(2)}:${(Number(strength) * 1.5).toFixed(2)}`);
  }
  if ((track?.sharpness ?? 0) > 0) filters.push(`unsharp=5:5:${((track?.sharpness ?? 0) * 0.015).toFixed(2)}:5:5:0`);
  return filters;
}
