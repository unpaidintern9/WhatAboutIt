import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { getEpisodesRoot } from "./config-service";
import { durableJson } from "./durable-file";
import { parseTimedCaptionDocument } from "../shared/captions";
import { pictureFinishFromEdit, reelFeatures, type ReelExample, type ReelRating } from "../shared/reel-preference";
import type { SavedSocialClip } from "../shared/export";

function directory() {
  const library = path.resolve(getEpisodesRoot());
  const key = createHash("sha256").update(process.platform==="win32" ? library.toLowerCase() : library).digest("hex").slice(0,16);
  return path.join(path.dirname(library), "Reel preferences", key);
}

export function reelExampleKey(episodeId: string, range: SavedSocialClip["sourceRange"]) {
  if (!range) return "";
  return createHash("sha256").update(JSON.stringify([episodeId, range.startMs, range.endMs])).digest("hex");
}

export async function readReelExamples(): Promise<Map<string, ReelExample>> {
  const examples = new Map<string, ReelExample>();
  const entries = await fs.readdir(directory()).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const name of entries.filter(name => /^[a-f0-9]{64}\.json$/.test(name))) {
    const row = await fs.readFile(path.join(directory(), name), "utf8").then(s => JSON.parse(s)).catch(() => undefined);
    if (row?.version === 1 && (row.rating === "more" || row.rating === "less") && Array.isArray(row.features))
      examples.set(name.slice(0,-5), row);
  }
  return examples;
}

export async function writeReelExample(episodeId: string, clip: SavedSocialClip, rating: ReelRating | null) {
  const key = reelExampleKey(episodeId, clip.sourceRange);
  if (!key || (rating !== null && rating !== "more" && rating !== "less")) throw Error("Choose a saved source passage.");
  const file = path.join(directory(), key + ".json");
  if (rating === null) { await fs.rm(file, { force: true }); return; }
  const captions = path.join(clip.outputFolder,"captions.srt");
  const stat = await fs.lstat(captions).catch(() => undefined);
  if (!stat?.isFile() || stat.size > 1_000_000) throw Error("Choose a reel with saved captions to teach highlight selection.");
  const cues = parseTimedCaptionDocument(await fs.readFile(captions,"utf8"));
  if (!cues.length) throw Error("This reel has no timed captions.");
  const features = reelFeatures(cues.map(c => c.text).join("\n"), cues.at(-1)!.endMs);
  await fs.mkdir(directory(),{recursive:true});
  const finish = rating === "more" ? await fs.readFile(path.join(clip.outputFolder,"edit-decision-list.json"),"utf8")
    .then(text=>pictureFinishFromEdit(JSON.parse(text))).catch(()=>undefined) : undefined;
  await durableJson(file,{version:1, rating, features, finish});
}
