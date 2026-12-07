import { preferredAudioFile } from "./audio-source";
import { microphoneSlots } from "../shared/audio-tracks";
import fs from "node:fs/promises";
import path from "node:path";
import type { AutoEditActivitySegment, AutoEditSilenceSegment } from "../shared/auto-edit";
import type { CameraSlotKey, MicrophoneSlotKey } from "../shared/types";
import { runFfmpeg } from "./ffmpeg-tools";

const cameraTrackIds: Record<CameraSlotKey, string> = {
  camera1: "camera-camera1",
  camera2: "camera-camera2",
  camera3: "camera-camera3"
};
const microphoneTrackIds = Object.fromEntries(microphoneSlots.map(({key}) => [key, `mic-${key}`])) as Record<MicrophoneSlotKey, string>;
const microphoneFiles = Object.fromEntries(microphoneSlots.map(({key, assetId}) => [key, `${assetId}.m4a`])) as Record<MicrophoneSlotKey, string>;

interface DeviceMapFile {
  cameraMicrophones?: Partial<Record<CameraSlotKey, MicrophoneSlotKey>>;
}

interface ActivitySource {
  cameraTrackId: string;
  microphoneTrackId: string;
  filePath: string;
}

export async function analyzeEpisodeAudioActivity(episodeFolder: string): Promise<AutoEditActivitySegment[]> {
  const routes = await loadRoutes(episodeFolder);
  const sources: ActivitySource[] = [];
  for (const cameraSlot of ["camera1", "camera2", "camera3"] as CameraSlotKey[]) {
    const microphoneSlot = routes[cameraSlot];
    if (!microphoneSlot) continue;
    const filePath = preferredAudioFile(episodeFolder, microphoneFiles[microphoneSlot]);
    try {
      await fs.access(filePath);
      sources.push({
        cameraTrackId: cameraTrackIds[cameraSlot],
        microphoneTrackId: microphoneTrackIds[microphoneSlot],
        filePath
      });
    } catch {
      // Auto Edit only makes a camera claim when the routed mic was actually saved.
    }
  }
  if (sources.length === 0) return [];

  const readings = await Promise.all(
    sources.map(async (source) => {
      const result = await runFfmpeg(["-loglevel", "verbose", "-nostats", "-i", source.filePath, "-filter:a", "ebur128=framelog=verbose", "-f", "null", "-"]);
      return { source, levels: parseEbur128Levels(result.stderr) };
    })
  );
  return deriveActivitySegments(readings);
}

export async function analyzeEpisodeSilence(episodeFolder: string): Promise<AutoEditSilenceSegment[]> {
  const microphoneSources = await existingAudioSources((Object.keys(microphoneFiles) as MicrophoneSlotKey[]).map((slot) => preferredAudioFile(episodeFolder, microphoneFiles[slot])));
  const sources = microphoneSources.length > 0 ? microphoneSources : await existingAudioSources([path.join(episodeFolder, "Program", "program.webm")]);
  if (sources.length === 0) return [];
  const result = await runFfmpeg(createSilenceAnalysisArguments(sources));
  return parseSilenceSegments(result.stderr);
}

export function createSilenceAnalysisArguments(sources: string[]) {
  const inputArguments = sources.flatMap((source) => ["-i", source]);
  const silenceFilter = "silencedetect=noise=-42dB:d=0.8";
  if (sources.length === 1) return ["-hide_banner", ...inputArguments, "-af", silenceFilter, "-f", "null", "-"];

  const inputLabels = sources.map((_, index) => `[${index}:a]`).join("");
  return ["-hide_banner", ...inputArguments, "-filter_complex", `${inputLabels}amix=inputs=${sources.length}:duration=longest:dropout_transition=0,volume=${sources.length},${silenceFilter}`, "-f", "null", "-"];
}

export function parseSilenceSegments(output: string): AutoEditSilenceSegment[] {
  const events = [...output.matchAll(/silence_(start|end):\s*([\d.]+)/g)]
    .map((match) => ({
      type: match[1],
      timestampMs: Math.round(Number(match[2]) * 1000)
    }))
    .filter((event) => Number.isFinite(event.timestampMs));
  const segments: AutoEditSilenceSegment[] = [];
  let startMs: number | undefined;
  for (const event of events) {
    if (event.type === "start") startMs = event.timestampMs;
    if (event.type === "end" && startMs !== undefined && event.timestampMs > startMs) {
      segments.push({ startMs, endMs: event.timestampMs });
      startMs = undefined;
    }
  }
  return segments;
}

export function parseRmsLevels(report: string): number[] {
  return Array.from(report.matchAll(/lavfi\.astats\.Overall\.RMS_level=([^\s]+)/g), match => {
    const db = Number(match[1]);
    return Number.isFinite(db) ? db : -Infinity;
  });
}

export function parseEbur128Levels(output: string) {
  const levels: Array<{ timestampMs: number; db: number }> = [];
  const pattern = /\bt:\s*([\d.]+).*?\bM:\s*(-?[\d.]+)/g;
  for (const match of output.matchAll(pattern)) {
    const seconds = Number(match[1]);
    const db = Number(match[2]);
    if (Number.isFinite(seconds) && Number.isFinite(db)) levels.push({ timestampMs: Math.round(seconds * 1000), db });
  }
  return levels;
}

export function deriveActivitySegments(
  readings: Array<{
    source: Pick<ActivitySource, "cameraTrackId" | "microphoneTrackId">;
    levels: Array<{ timestampMs: number; db: number }>;
  }>,
  bucketMs = 1000,
  minimumLeadDb = 0
): AutoEditActivitySegment[] {
  const buckets = new Map<number, Array<{ source: ActivitySource; db: number }>>();
  for (const reading of readings) {
    const grouped = new Map<number, number[]>();
    for (const level of reading.levels) {
      const bucket = Math.floor(level.timestampMs / bucketMs) * bucketMs;
      grouped.set(bucket, [...(grouped.get(bucket) ?? []), level.db]);
    }
    for (const [bucket, values] of grouped) {
      const meanPower = values.reduce((sum, value) => sum + 10 ** (value / 10), 0) / values.length;
      const db = 10 * Math.log10(meanPower);
      buckets.set(bucket, [...(buckets.get(bucket) ?? []), { source: { ...reading.source, filePath: "" }, db }]);
    }
  }

  const winners = [...buckets.entries()]
    .sort(([a], [b]) => a - b)
    .flatMap(([startMs, candidates]) => {
      const [winner, runnerUp] = [...candidates].sort((a, b) => b.db - a.db);
      return winner && winner.db > -55 && (!runnerUp || winner.db - runnerUp.db >= minimumLeadDb) ? [{ startMs, ...winner }] : [];
    });
  if (winners.length === 0) return [];

  const segments: AutoEditActivitySegment[] = [];
  let active = winners[0];
  let activeStart = active.startMs;
  for (let index = 1; index < winners.length; index += 1) {
    const current = winners[index];
    const next = winners[index + 1];
    const sustainedSwitch = current.source.cameraTrackId !== active.source.cameraTrackId && next?.source.cameraTrackId === current.source.cameraTrackId && next.startMs === current.startMs + bucketMs;
    if (!sustainedSwitch) continue;
    segments.push({
      startMs: activeStart,
      endMs: current.startMs,
      cameraTrackId: active.source.cameraTrackId,
      microphoneTrackId: active.source.microphoneTrackId,
      averageDb: active.db
    });
    active = current;
    activeStart = current.startMs;
  }
  const last = winners.at(-1)!;
  segments.push({
    startMs: activeStart,
    endMs: last.startMs + bucketMs,
    cameraTrackId: active.source.cameraTrackId,
    microphoneTrackId: active.source.microphoneTrackId,
    averageDb: active.db
  });
  return segments;
}

async function loadRoutes(episodeFolder: string): Promise<Partial<Record<CameraSlotKey, MicrophoneSlotKey>>> {
  try {
    const deviceMap = JSON.parse(await fs.readFile(path.join(episodeFolder, "Session", "device-map.json"), "utf8")) as DeviceMapFile;
    return deviceMap.cameraMicrophones ?? {};
  } catch {
    return {};
  }
}

async function existingAudioSources(paths: string[]) {
  const sources: string[] = [];
  for (const filePath of paths) {
    try {
      await fs.access(filePath);
      sources.push(filePath);
    } catch {
      // Try the next recorded source.
    }
  }
  return sources;
}
