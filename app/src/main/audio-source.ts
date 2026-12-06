import { existsSync } from "node:fs";
import path from "node:path";

/** Prefer lossless recordings while keeping every older episode readable. */
export function preferredAudioFile(folder: string, name: string) {
  const base = name.replace(/\.(m4a|flac|wav)$/i, "");
  for (const extension of ["flac", "wav", "m4a"]) {
    const file = path.join(folder, "Audio", `${base}.${extension}`);
    if (existsSync(file)) return file;
  }
  return path.join(folder, "Audio", `${base}.m4a`);
}

/** Canonical local review files are a fallback only for review, editing and transcription. */
export function localEditingSource(folder: string, assetId: string, original: string) {
  if (existsSync(original)) return original;
  if (!/^(?:program|camera-[123]|(?:morgan|guest|extra)-mic|mic-[4-8])$/.test(assetId)) return original;
  const extension = assetId === "program" || assetId.startsWith("camera-") ? "mp4" : "m4a";
  const proxy = path.join(folder, "Session", "Proxies", assetId + "-review." + extension);
  return existsSync(proxy) ? proxy : original;
}
