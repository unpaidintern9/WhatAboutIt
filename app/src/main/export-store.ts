import { readReelExamples, reelExampleKey, writeReelExample } from "./reel-preference-store";
import {readReelLighting,matchedLight} from "./reel-lighting";
import {showReelCaptions} from "../shared/show-reel-style";
import { applyRatedFinish, type ReelRating } from "../shared/reel-preference";
import { detectPortraitPosition } from "./studio-ai-face-detector";
import { captionWithSpeaker, speakerAt, type MicrophoneLevels } from "../shared/local-transcription";
import { pictureFilters } from "../shared/studio-picture-treatment";
import { escapeReelFilterPath, reelAss } from "../shared/studio-ai-reel";
import { createEditorInterchange, type InterchangeSource } from "../shared/editor-interchange";
import { compatibleVideoArgs, detectVideoEncoder, portraitHardwareArgs } from "./video-encoder";
import { durableJson } from "./durable-file";
import type { SavedSocialClip } from "../shared/export";
import { deriveActivitySegments, parseRmsLevels } from "./audio-activity-analysis";
import { preferredAudioFile, localEditingSource } from "./audio-source";
import { microphoneSlots } from "../shared/audio-tracks";
import path from "node:path";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { shell } from "electron";
import type { ExportJob, ExportRequest } from "../shared/export";
import { compactTimelineDraftForPersistence, isTimelineTrackAvailableAt, resolveTimelineTrackAt, type TimelineDraft, type TimelineEditOperation, type TimelineTrack } from "../shared/timeline";
import type { CameraSlotKey, MicrophoneSlotKey } from "../shared/types";
import type { ReviewMediaTreatmentPreview } from "../shared/review-media";
import { createAudioTreatment } from "./audio-treatment-filters";
import { validClipSubtitles, completeExportJob, createExportJob, createExportSummary, failExportJob, cancelExportJob } from "../shared/export";
import { getEpisodesRoot } from "./config-service";
import { detectMediaTools, getMediaDurationMs, requireMediaTools, runFfmpeg, runFfmpegWithProgress, runFfprobe, validatePlayableMedia } from "./ffmpeg-tools";
import { logger } from "./logger";
import { loadImportedOriginalPaths, mediaFilePlaybackUrl } from "./review-media-store";

type ExportProgressReporter = (job: ExportJob) => void;

const activeExports = new Map<string, { jobId: string; controller: AbortController }>();
const pendingExportEpisodes = new Set<string>();
const fallbackCameraMicrophones: Record<CameraSlotKey, MicrophoneSlotKey> = {
  camera1: "morganMic",
  camera2: "guestMic",
  camera3: "extraMic"
};
const microphoneFileNames = Object.fromEntries(microphoneSlots.map(({key, assetId}) => [key, `${assetId}.m4a`])) as Record<MicrophoneSlotKey, string>;

function exportFolder(episodeId: string) {
  return path.join(getEpisodesRoot(), episodeId, "Exports");
}

function safeFileName(value: string) {
  const printable = Array.from(value).filter((character) => character.charCodeAt(0) >= 32).join("");
  const cleaned = printable.replace(/[<>:"/\\|?*]/g, "-").replace(/\s+/g, " ").trim();
  return cleaned || "episode";
}

async function nextAvailableDirectoryPath(parentFolder: string, name: string) {
  await fs.mkdir(parentFolder, { recursive: true });
  for (let version = 1; ; version += 1) {
    const folderName = version === 1 ? name : `${name} ${version}`;
    const folderPath = path.join(parentFolder, folderName);
    try {
      await fs.mkdir(folderPath);
      return folderPath;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

async function requestExportFolder(request: ExportRequest) {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  if (request.type !== "editor-handoff") {
    const label = request.type === "social-clip-placeholder" ? "Social Clip" : request.type;
    return nextAvailableDirectoryPath(exportFolder(request.episodeId), timestamp + " " + label);
  }
  if (!request.destinationFolderPath) throw new Error("Choose where to save the editor handoff package.");
  return nextAvailableDirectoryPath(request.destinationFolderPath,
    `What About It - ${safeFileName(request.episodeId).slice(0, 64)} - Editor Handoff - ${timestamp}`);
}

function programFolder(episodeId: string) {
  return path.join(getEpisodesRoot(), episodeId, "Program");
}

function episodeFolder(episodeId: string) {
  return path.join(getEpisodesRoot(), episodeId);
}

async function writeExportArtifacts(job: ExportJob) {
  await fs.mkdir(job.outputFolder, { recursive: true });
  await fs.writeFile(path.join(job.outputFolder, "export-job.json"), JSON.stringify(job, null, 2), "utf8");
  await fs.writeFile(
    path.join(job.outputFolder, "export-log.txt"),
    [
      "What About It? Studio export log",
      `Job: ${job.id}`,
      `Status: ${job.status}`,
      `Message: ${job.message}`,
      "Your original recording stays safe."
    ].join("\n"),
    "utf8"
  );
  await fs.writeFile(
    path.join(job.outputFolder, "export-summary.json"),
    JSON.stringify(createExportSummary(job), null, 2),
    "utf8"
  );
}

async function hasProgramRecording(episodeId: string, allowReviewCopy = false) {
  return Boolean(await findProgramRecording(episodeId, allowReviewCopy));
}

async function findProgramRecording(episodeId: string, allowReviewCopy = false) {
  const originals = await loadImportedOriginalPaths(episodeId);
  try {
    await fs.access(path.join(episodeFolder(episodeId), "Session", "program-from-camera-1.json"));
    if (originals["camera-1"]) return originals["camera-1"];
  } catch {
    // A recorded Program file is preferred unless Camera 1 created the fallback.
  }
  try {
    const original = path.join(programFolder(episodeId), "program.webm");
    const recording = allowReviewCopy ? localEditingSource(episodeFolder(episodeId),"program",original) : original;
    await fs.access(recording);
    return recording;
  } catch {
    return null;
  }
}

function outputFileName(type: ExportRequest["type"]) {
  if (type === "audio-only") return "what-about-it-audio-only.m4a";
  if (type === "archive-master") return "what-about-it-archive-master.mkv";
  if (type === "social-clip-placeholder") return "what-about-it-social-clip.mp4";
  if (type === "editor-handoff") return path.join("01 Reference Edit", "what-about-it-reference-edit.mp4");
  return "what-about-it-full-episode-video.mp4";
}

export async function nextAvailableExportPath(folder: string, relativeFileName: string) {
  const parsed = path.parse(relativeFileName);
  for (let version = 1; ; version += 1) {
    const fileName = version === 1
      ? relativeFileName
      : path.join(parsed.dir, `${parsed.name}-${version}${parsed.ext}`);
    if (!(await fileExists(path.join(folder, fileName)))) return { fileName, outputPath: path.join(folder, fileName) };
  }
}

async function hasEnoughSpaceForExport(folder: string, sourceFile: string, request: ExportRequest, durationMs: number) {
  try {
    const volume = await fs.statfs(folder);
    const availableBytes = Number(volume.bavail) * Number(volume.bsize);
    const sourceBytes = (await fs.stat(sourceFile)).size;
    const seconds = Math.max(1, durationMs / 1000);
    const selection=request.draft.selection;
    const clipSeconds=selection?.endTimestampMs===undefined?seconds:Math.min(seconds, Math.max(1, (selection.endTimestampMs-selection.timestampMs)/1000));
    const primaryEstimate = request.type === "social-clip-placeholder"
      ? clipSeconds * (request.portrait4k ? 5_000_000 : 2_000_000) * (request.masteringMode === "measured" ? 2 : 1)
      : request.type === "audio-only"
      ? seconds * 48_000
      : request.type === "archive-master"
        ? Math.max(sourceBytes * 2.5, seconds * 5_000_000)
        : request.type === "editor-handoff"
          ? Math.max(sourceBytes * 6, seconds * 12_000_000)
        : Math.max(sourceBytes * 1.25, seconds * 2_000_000);
    const cameraMasterEstimate = request.type === "full-episode-video" && !request.practice && request.includeCameraMasters !== false ? sourceBytes * 3 : 0;
    const audioMasterEstimate = (request.type === "full-episode-video" || request.type === "archive-master") && !request.practice && request.includeAudioMasters !== false ? sourceBytes : 0;
    let editorSourceEstimate = 0;
    if (request.type === "editor-handoff" && !request.practice) {
      for (const source of await editorSources(request)) {
        const probe = await runFfprobe(["-v", "error", "-show_streams", "-show_format", "-of", "json", source.sourceFile]);
        const media = JSON.parse(probe.stdout) as { format?: { duration?: string }; streams?: Array<{ codec_type: string; width?: number; height?: number; avg_frame_rate?: string; channels?: number }> };
        const duration = Number(media.format?.duration) || seconds;
        const video = media.streams?.find((stream) => stream.codec_type === "video");
        const [numerator, denominator] = (video?.avg_frame_rate ?? "30/1").split("/").map(Number);
        const fps = numerator / denominator || 30;
        const pixels = (video?.width ?? 1920) * (video?.height ?? 1080);
        const channels = media.streams?.find((stream) => stream.codec_type === "audio")?.channels ?? 2;
        // Conservative source-sized estimates, including high-resolution ProRes.
        editorSourceEstimate += duration * (source.kind === "audio" ? 48000 * 3 * channels
          : pixels * fps * (request.editorVideoPreset === "prores" ? 0.75 : 0.08) + 48000 * 3 * channels);
      }
    }
    const requiredBytes = Math.ceil(primaryEstimate + cameraMasterEstimate + audioMasterEstimate + editorSourceEstimate + 1024 * 1024 * 1024);
    return availableBytes >= requiredBytes;
  } catch (error) {
    await logger.warning("ExportService", "Could not complete the export disk-space preflight.", { error: String(error) });
    return true;
  }
}

function qualityArgs(type: ExportRequest["type"], preset: ExportRequest["qualityPreset"], includeVideoFilter = true) {
  if (type === "audio-only") {
    return ["-vn", "-ar", "48000", "-ac", "2", "-c:a", "aac", "-b:a", preset === "high" || preset === "archive" ? "320k" : "192k"];
  }

  if (type === "archive-master") {
    return [...(includeVideoFilter ? ["-vf", videoOutputFilter(preset, type)] : []), "-r", "30", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "slow", "-crf", "12", "-ar", "48000", "-ac", "2", "-c:a", "pcm_s24le"];
  }

  const crf = type === "editor-handoff" ? "16" : preset === "high" ? "16" : preset === "archive" ? "14" : "20";
  const speed = type === "editor-handoff" || preset === "high" || preset === "archive" ? "slow" : "veryfast";
  const audioBitrate = type === "editor-handoff" || preset !== "standard" ? "320k" : "192k";
  return [
    ...(includeVideoFilter ? ["-vf", videoOutputFilter(preset, type)] : []),
    "-r", "30", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", speed, "-crf", crf,
    "-ar", "48000", "-ac", "2", "-c:a", "aac", "-b:a", audioBitrate
  ];
}

function outputSize(preset: ExportRequest["qualityPreset"], type?: ExportRequest["type"]) {
  if (type === "social-clip-placeholder") return { width: 1080, height: 1920 };
  if (type === "editor-handoff") return { width: 1920, height: 1080 };
  return preset === "high" || preset === "archive" ? { width: 1920, height: 1080 } : { width: 1280, height: 720 };
}

function videoOutputFilter(preset: ExportRequest["qualityPreset"], type?: ExportRequest["type"]) {
  const size = outputSize(preset, type);
  return type === "social-clip-placeholder"
    ? `scale=${size.width}:${size.height}:force_original_aspect_ratio=increase,crop=${size.width}:${size.height},setsar=1,fps=30`
    : `scale=${size.width}:${size.height}:force_original_aspect_ratio=decrease,pad=${size.width}:${size.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30`;
}

async function createPracticeSource(episodeId: string) {
  const folder = programFolder(episodeId);
  const output = path.join(folder, "practice-export-source.mp4");
  await fs.mkdir(folder, { recursive: true });

  try {
    await fs.access(output);
    return output;
  } catch {
    await runFfmpeg([
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc=size=1280x720:rate=30",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=880:sample_rate=48000",
      "-t",
      "2",
      "-pix_fmt",
      "yuv420p",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-c:a",
      "aac",
      "-shortest",
      output
    ]);
    return output;
  }
}

async function fileExists(filePath: string) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function renderExport(input: {
  request: ExportRequest;
  sourceFile: string;
  audioFile?: string;
  audioSyncOffsetMs?: number;
  outputPath: string;
  durationMs: number;
  signal: AbortSignal;
  onProgress: (progress: number) => void;
}) {
  const inputArgs = ["-y", "-fflags", "+genpts", "-i", input.sourceFile];
  if (input.audioFile) inputArgs.push("-i", input.audioFile);
  const needsSyncedAudio = Boolean(input.audioFile && input.audioSyncOffsetMs);
  const mapArgs = input.request.type === "audio-only"
    ? ["-map", "0:a:0"]
    : needsSyncedAudio
      ? ["-map", "0:v:0", "-map", "[syncedaudio]"]
    : input.audioFile
      ? ["-map", "0:v:0", "-map", "1:a:0"]
      : ["-map", "0:v:0", "-map", "0:a:0"];
  const containerArgs = input.outputPath.endsWith(".mp4") ? ["-movflags", "+faststart"] : [];

  await runFfmpegWithProgress(
    [
      ...inputArgs,
      ...(needsSyncedAudio
        ? ["-filter_complex", `[1:a:0]${createAudioSyncFilter(input.audioSyncOffsetMs ?? 0)}aresample=48000:async=1:first_pts=0[syncedaudio]`]
        : []),
      ...mapArgs,
      ...qualityArgs(input.request.type, input.request.qualityPreset),
      ...containerArgs,
      input.outputPath
    ],
    { durationMs: input.durationMs, signal: input.signal, onProgress: input.onProgress }
  );
}

interface DraftInput {
  track: TimelineTrack;
  filePath: string;
  inputIndex: number;
}

async function renderDraftExport(input: {
  request: ExportRequest;
  sourceFile: string;
  outputPath: string;
  durationMs: number;
  signal: AbortSignal;
  onProgress: (progress: number) => void;
}) {
  const { request } = input;
  const selection = request.type === "social-clip-placeholder" ? request.draft.selection : undefined;
  // Preserve source-clock edit expressions while avoiding decoding the entire interview before a short clip.
  const seekable = !!selection?.endTimestampMs && request.draft.tracks.every(track => !track.syncOffsetMs);
  const seekMs = seekable ? Math.max(0, selection!.timestampMs - 2000) : 0;
  const readWindow = seekable ? ["-ss", seconds(seekMs), "-t", seconds(selection!.endTimestampMs! - seekMs + 1000)] : [];
  const inputArgs = ["-y", ...(seekable ? ["-copyts", "-start_at_zero"] : []), "-fflags", "+genpts", ...readWindow, "-i", input.sourceFile];
  const cameraInputs: DraftInput[] = [];
  const audioInputs: DraftInput[] = [];
  const originalSources = await loadImportedOriginalPaths(request.episodeId);
  let inputIndex = 1;

  for (const track of request.draft.tracks) {
    if (!track.sourceAssetId) continue;
    const filePath = sourcePathForTrack(request.episodeId, track, originalSources, request.type !== "archive-master" && request.type !== "editor-handoff");
    if (!filePath || !(await fileExists(filePath))) continue;
    if (track.kind === "camera" && track.includedInProgram) cameraInputs.push({ track, filePath, inputIndex });
    if (track.kind === "microphone") audioInputs.push({ track, filePath, inputIndex });
    if (track.kind !== "camera" && track.kind !== "microphone") continue;
    inputArgs.push(...readWindow, "-i", filePath);
    inputIndex += 1;
  }

  const showStyle=request.type==="social-clip-placeholder" && (request.showReelStyle ?? request.aiRankedPassage)===true;
  const lighting=showStyle ? await readReelLighting(episodeFolder(request.episodeId),cameraInputs) : undefined;
  const hasDraftDecisions = request.draft.cameraDecisions.length > 0
    || request.draft.editLog.length > 0
    || (request.draft.titles?.length ?? 0) > 0
    || request.draft.tracks.some(hasTrackAdjustments)
    // A clean, no-edit episode still needs the draft renderer when isolated
    // microphones exist. Otherwise the simple path exports only the Program
    // file's guide audio and silently leaves guest/extra voices out.
    || audioInputs.length > 0
    || request.type === "social-clip-placeholder";
  if (!hasDraftDecisions) return false;

  const filters: string[] = [];
  const captionCues=request.type === "social-clip-placeholder" && request.burnSocialCaptions ? exportCaptionCues(request) : [];
  const captionPath=captionCues.length ? path.join(path.dirname(input.outputPath), ".captions-"+randomUUID()+".ass") : undefined;
  const selectedClipRange = request.type === "social-clip-placeholder" && request.draft.selection?.endTimestampMs !== undefined
    ? { startMs: request.draft.selection.timestampMs, endMs: request.draft.selection.endTimestampMs }
    : undefined;
  const globalEdits = [
    ...editsForTrack(request.draft.editLog, "program"),
    ...(selectedClipRange
      ? [
          { id: "social-clip-in", type: "trim-before" as const, label: "Social clip start", timestampMs: selectedClipRange.startMs, targetTrackId: "program", createdAt: request.draft.updatedAt },
          { id: "social-clip-out", type: "trim-after" as const, label: "Social clip end", timestampMs: selectedClipRange.endMs, targetTrackId: "program", createdAt: request.draft.updatedAt }
        ]
      : [])
  ];
  const cameraEditPoints = request.draft.editLog.flatMap((edit) => {
    const target = request.draft.tracks.find((track) => track.id === edit.targetTrackId);
    return target?.kind === "camera"
      ? [edit.timestampMs, ...(edit.endTimestampMs === undefined ? [] : [edit.endTimestampMs])]
      : [];
  });
  const keepRanges = createVideoRanges(
    request.draft.durationMs || input.durationMs,
    globalEdits,
    [...request.draft.cameraDecisions.map((decision) => decision.startMs), ...cameraEditPoints, ...Array.from(lighting?.values() ?? []).flatMap(samples => samples.flatMap(sample => [sample.startMs, sample.endMs])), ...(request.draft.keyframes ?? []).map((point) => point.timestampMs)]
  );
  const editedDurationMs = keepRanges.reduce((total, range) => total + range.endMs - range.startMs, 0);
  const cameraByTrack = new Map(cameraInputs.map((item) => [item.track.id, item]));
  const programTrack = request.draft.tracks.find((track) => track.id === "program");
  const portrait4k = request.type === "social-clip-placeholder" && request.portrait4k === true;
  const size = portrait4k ? { width:2160, height:3840 } : outputSize(request.qualityPreset, request.type);

  if (request.type !== "audio-only") {
    const segments = keepRanges.map((range) => {
      const decision = [...request.draft.cameraDecisions].reverse().find((item) => item.startMs <= range.startMs);
      const camera = decision ? cameraByTrack.get(decision.cameraTrackId) : undefined;
      const midpoint = range.startMs + (range.endMs - range.startMs) / 2;
      const chosenCamera = camera && isTimelineTrackAvailableAt(request.draft, camera.track.id, midpoint) ? camera : undefined;
      const chosen = chosenCamera?.inputIndex ?? 0;
      const chosenTrack = resolveTimelineTrackAt(request.draft, chosenCamera?.track ?? programTrack, midpoint);
      const syncOffsetMs = chosenTrack?.syncOffsetMs ?? 0;
      const focusX = (((chosenTrack?.positionX ?? 0) + 100) / 200).toFixed(3);
      const focusY = (((chosenTrack?.positionY ?? 0) + 100) / 200).toFixed(3);
      // Crop before the 4K resize so only on-screen source pixels are sharpened and scaled.
      const correction=showStyle?matchedLight(lighting?.get(chosenTrack?.sourceAssetId??""),midpoint):[];
      const detailTrack={...chosenTrack,sharpness:Math.min(100,(chosenTrack?.sharpness??0)+30)};
      const zoom=Math.max(1,(chosenTrack?.zoom??100)/100);
      const cropFilter = portrait4k
        ? [`crop=w='min(iw,ih*9/16/sar)':h='min(ih,iw*sar*16/9)':x=(iw-ow)*${focusX}:y=(ih-oh)*${focusY}`,
           ...(zoom>1?[`crop=iw/${zoom}:ih/${zoom}`]:[]), ...(showStyle?correction:pictureFilters(detailTrack)),
           "scale=2160:3840:flags=lanczos+accurate_rnd"].join(",")
        : request.type === "social-clip-placeholder"
        ? `scale=${size.width}:${size.height}:force_original_aspect_ratio=increase,crop=${size.width}:${size.height}:(iw-ow)*${focusX}:(ih-oh)*${focusY}`
        : chosenTrack?.cropMode === "fill"
          ? `scale=${size.width}:${size.height}:force_original_aspect_ratio=increase,crop=${size.width}:${size.height}`
        : `scale=${size.width}:${size.height}:force_original_aspect_ratio=decrease,pad=${size.width}:${size.height}:(ow-iw)/2:(oh-ih)/2`;
      const treatment = portrait4k ? "" : createVideoTreatment(request.type === "social-clip-placeholder" && chosenTrack ? { ...chosenTrack, positionX: 0, positionY: 0 } : chosenTrack, size);
      return { range, chosen, chosenTrack, syncOffsetMs, cropFilter, pictureFilters:(!portrait4k&&correction.length?correction.join(",")+",":"")+treatment };
    });
    if (segments.length === 0) throw new Error("The draft removed every video section.");

    const transitionInto = segments.map((segment, index) => {
      const previous = segments[index - 1];
      if (!previous || request.draft.cameraTransition !== "fade" || previous.range.endMs !== segment.range.startMs) return 0;
      const requested = Math.min(
        request.draft.cameraTransitionMs,
        (previous.range.endMs - previous.range.startMs) / 3,
        (segment.range.endMs - segment.range.startMs) / 3
      );
      return Math.max(0, Math.min(requested, segment.range.startMs + segment.syncOffsetMs));
    });
    const outputParts: string[] = [];
    // Preserve the exact subject scale and horizontal crop. Only the newly revealed
    // strip at the very bottom is extended; subtitles are applied after framing.
    const headroom = request.type === "social-clip-placeholder" && Number.isFinite(request.headroomReduction)
      ? Math.round(size.height * Math.min(6,Math.max(0,request.headroomReduction!)) / 200) * 2 : 0;
    const verticalShift = headroom
      ? `crop=iw:ih-${headroom}:0:${headroom},pad=iw:ih+${headroom}:0:0,fillborders=bottom=${headroom}:mode=mirror,` : "";
    const addVideoSlice = (segment: (typeof segments)[number], startMs: number, endMs: number, label: string) => {
      filters.push(
        `[${segment.chosen}:v:0]trim=start=${seconds(startMs + segment.syncOffsetMs)}:end=${seconds(endMs + segment.syncOffsetMs)},setpts=PTS-STARTPTS,` +
        `${segment.cropFilter},${segment.pictureFilters}${verticalShift}setsar=1,fps=30,trim=duration=${seconds(endMs-startMs)},setpts=PTS-STARTPTS[${label}]`
      );
    };
    for (const [index, segment] of segments.entries()) {
      const outgoingTransitionMs = transitionInto[index + 1] ?? 0;
      const mainEndMs = segment.range.endMs - outgoingTransitionMs;
      if (mainEndMs > segment.range.startMs) {
        const mainLabel = `draftvm${index}`;
        addVideoSlice(segment, segment.range.startMs, mainEndMs, mainLabel);
        outputParts.push(`[${mainLabel}]`);
      }
      if (outgoingTransitionMs > 0) {
        const next = segments[index + 1];
        const outgoingLabel = `draftvto${index}`;
        const incomingLabel = `draftvti${index}`;
        const blendedLabel = `draftvt${index}`;
        addVideoSlice(segment, segment.range.endMs - outgoingTransitionMs, segment.range.endMs, outgoingLabel);
        addVideoSlice(next, next.range.startMs - outgoingTransitionMs, next.range.startMs, incomingLabel);
        filters.push(
          `[${outgoingLabel}][${incomingLabel}]blend=all_expr='A*(1-T/${seconds(outgoingTransitionMs)})+B*(T/${seconds(outgoingTransitionMs)})':shortest=1[${blendedLabel}]`
        );
        outputParts.push(`[${blendedLabel}]`);
      }
    }
    const titleOverlays = (request.draft.titles ?? []).filter((title) => title.text.trim() && title.endMs > title.startMs);
    const baseVideoLabel = titleOverlays.length > 0 ? "draftvbase" : "vout";
    filters.push(outputParts.length === 1
      ? `${outputParts[0]}null[${baseVideoLabel}]`
      : `${outputParts.join("")}concat=n=${outputParts.length}:v=1:a=0[${baseVideoLabel}]`);
    let currentVideoLabel = baseVideoLabel;
    titleOverlays.forEach((title, index) => {
      const startSeconds = seconds(editedTimelineTimeAt(title.startMs, keepRanges));
      const endSeconds = seconds(editedTimelineTimeAt(title.endMs, keepRanges));
      if (Number(endSeconds) <= Number(startSeconds)) return;
      const nextLabel = index === titleOverlays.length - 1 ? "vout" : `draftvtitle${index}`;
      const y = title.position === "center" ? "(h-text_h)/2" : "h-text_h-h*0.18";
      filters.push(
        `[${currentVideoLabel}]drawtext=text='${escapeDrawText(title.text)}':expansion=none:fontcolor=white:fontsize=${title.size * (portrait4k ? 2 : 1)}:` +
        `box=1:boxcolor=black@0.38:boxborderw=18:x=(w-text_w)/2:y=${y}:enable='between(t,${startSeconds},${endSeconds})'[${nextLabel}]`
      );
      currentVideoLabel = nextLabel;
    });
    if (titleOverlays.length > 0 && currentVideoLabel !== "vout") filters.push(`[${currentVideoLabel}]null[vout]`);
  }

  const audioLabels: string[] = [];
  const enabledAudioInputs = audioInputs.filter((item) => item.track.includedInProgram && !item.track.muted);
  const anySolo = enabledAudioInputs.some((item) => item.track.solo);
  const activeAudioInputs = anySolo ? enabledAudioInputs.filter((item) => item.track.solo) : enabledAudioInputs;
  const allSeparateMicrophonesMuted = audioInputs.length > 0 && activeAudioInputs.length === 0;
  const audioSources = activeAudioInputs.length > 0
    ? activeAudioInputs.map((item) => ({ inputIndex: item.inputIndex, track: item.track }))
    : [{ inputIndex: 0, track: request.draft.tracks.find((track) => track.id === "program") }];
  for (const [index, source] of audioSources.entries()) {
    const label = `drafta${index}`;
    const trackEdits = editsForTrack(request.draft.editLog, source.track?.id ?? "program");
    const volume = allSeparateMicrophonesMuted ? 0 : createVolumeAutomationExpression(request.draft, source.track, (source.track?.volume ?? 100) / 100);
    const muteExpression = createMuteExpression(trackEdits, 1);
    const keepExpression = createKeepExpression(globalEdits);
    const syncFilter = createAudioSyncFilter(source.track?.syncOffsetMs ?? 0);
    const treatment = createAudioTreatment(source.track);
    const panFilter = createPanFilter(source.track?.pan ?? 0);
    const fadeFilter = createFadeFilter(source.track, request.draft.durationMs || input.durationMs);
    filters.push(
      `[${source.inputIndex}:a:0]${syncFilter}${treatment}volume='(${muteExpression})*(${volume})':eval=frame,` +
      `${keepExpression ? `aselect='${keepExpression}',` : ""}asetpts=N/SR/TB,aresample=48000:async=1:first_pts=0,` +
      `aformat=sample_fmts=fltp:channel_layouts=stereo,${panFilter}${fadeFilter}${createLimiterFilter(source.track)}[${label}]`
    );
    audioLabels.push(`[${label}]`);
  }
  const loudnessTarget = Math.max(-24, Math.min(-12, request.draft.loudnessTargetLufs ?? -16));
  const truePeak = Math.max(-3, Math.min(-0.5, request.draft.truePeakDb ?? -1.5));
  const loudnessFinish = request.masteringMode === "measured"
    ? "aresample=48000"
    : `loudnorm=I=${loudnessTarget}:LRA=11:TP=${truePeak},aresample=48000`;
  filters.push(audioLabels.length === 1
    ? `${audioLabels[0]}${loudnessFinish}[aout]`
    : `${audioLabels.join("")}amix=inputs=${audioLabels.length}:duration=longest,alimiter=limit=0.95,${loudnessFinish}[aout]`);

  if(captionPath)filters.push("[vout]ass=filename="+escapeReelFilterPath(captionPath)+"[captioned]");
  const mapArgs = request.type === "audio-only" ? ["-map", "[aout]"] : ["-map", captionPath?"[captioned]":"[vout]", "-map", "[aout]"];
  const containerArgs = input.outputPath.endsWith(".mp4") ? ["-movflags", "+faststart"] : [];
  try {
    if(captionPath){
      const safeCues=captionCues.map(cue=>({...cue,text:cue.text.replace(/[{}\\]/g, character=>({"{" :"｛","}":"｝","\\":"＼"})[character]??character)}));
      await fs.writeFile(captionPath,showStyle?showReelCaptions(captionCues,request.captionPayoff):reelAss(safeCues,"compact"),"utf8");
    }
    const quality = qualityArgs(request.type, request.qualityPreset, false);
    const hardware = portrait4k && request.qualityPreset === "high" ? await portraitHardwareArgs() : undefined;
    const software = [...quality, ...(portrait4k ? ["-threads:v","4","-preset","fast","-x264-params","rc-lookahead=12"] : [])];
    const encode = (codec: string[]) => runFfmpegWithProgress([
      ...inputArgs, ...(portrait4k ? ["-filter_complex_threads","2"] : []), "-filter_complex", filters.join(";"),
      ...mapArgs, ...codec, "-t", seconds(editedDurationMs), ...containerArgs, input.outputPath
    ], { durationMs: editedDurationMs, signal: input.signal, onProgress: input.onProgress });
    if (hardware) {
      try {
        await encode(["-r", "30", ...hardware, ...quality.slice(quality.indexOf("-ar"))]);
      } catch (error) {
        if (input.signal.aborted) throw error;
        await logger.warning("ExportService", "Portrait hardware encode failed. Retrying in software.");
        await encode(software);
      }
    } else {
      await encode(software);
    }
  } finally {
    if(captionPath)await fs.rm(captionPath,{force:true}).catch(()=>undefined);
  }
  return true;
}

function sourcePathForTrack(episodeId: string, track: TimelineTrack, originalSources: Awaited<ReturnType<typeof loadImportedOriginalPaths>> = {}, allowReviewCopy = false) {
  const original = track.sourceAssetId ? originalSources[track.sourceAssetId as keyof typeof originalSources] : undefined;
  if (original) return original;
  if (track.kind === "camera" && /^camera-[123]$/.test(track.sourceAssetId ?? "")) {
    const native = path.join(episodeFolder(episodeId), "Cameras", `${track.sourceAssetId}.webm`);
    return allowReviewCopy ? localEditingSource(episodeFolder(episodeId),track.sourceAssetId!,native) : native;
  }
  const audioFiles: Record<string, string> = Object.fromEntries(microphoneSlots.map(({ assetId }) => [assetId, `${assetId}.m4a`]));
  const audioFile = track.sourceAssetId ? audioFiles[track.sourceAssetId] : undefined;
  if (!audioFile) return undefined;
  const native = preferredAudioFile(episodeFolder(episodeId), audioFile);
  return allowReviewCopy ? localEditingSource(episodeFolder(episodeId),track.sourceAssetId!,native) : native;
}

class SpeakerEvidenceMissing extends Error {}

async function analyzeClipSpeakers(request: ExportRequest, signal: AbortSignal): Promise<ExportRequest> {
  const routes = request.speakerRoutes ?? [];
  const range = request.draft.selection;
  if (!range?.endTimestampMs || (routes.length>0 && routes.length < 2) || routes.length > 3 ||
      new Set(routes.map(r => r.cameraId)).size !== routes.length ||
      new Set(routes.map(r => r.microphoneId)).size !== routes.length) throw new SpeakerEvidenceMissing();
  const originals = await loadImportedOriginalPaths(request.episodeId);
  const startMs = range.timestampMs;
  const duration = range.endTimestampMs - startMs;
  const names=request.captionSpeakers??{};
  const eligible=request.draft.tracks.filter(t=>t.kind==="microphone" && t.includedInProgram && !t.muted);
  const ids=eligible.filter(t=>routes.some(route=>route.microphoneId===t.id) || typeof names[t.id]==="string").map(t=>t.id);
  if(routes.some(route=>!ids.includes(route.microphoneId)))throw new SpeakerEvidenceMissing();
  const readings = await Promise.all(ids.map(async microphoneId => {
    const cameraId=routes.find(route=>route.microphoneId===microphoneId)?.cameraId;
    const mic = request.draft.tracks.find(t => t.id === microphoneId && t.kind === "microphone" && t.includedInProgram && !t.muted);
    const camera = request.draft.tracks.find(t => t.id === cameraId && t.kind === "camera" && t.includedInProgram);
    const audioFile = mic && sourcePathForTrack(request.episodeId, mic, originals,true);
    const videoFile = camera && sourcePathForTrack(request.episodeId, camera, originals,true);
    if (!audioFile || !await fileExists(audioFile) || (cameraId && (!videoFile || !await fileExists(videoFile)))) {
      if(cameraId)throw new SpeakerEvidenceMissing();
      return {source:{cameraTrackId:"",microphoneTrackId:microphoneId},levels:[]};
    }
    const offsetStart = startMs + (mic?.syncOffsetMs ?? 0);
    const sourceStart = Math.max(0, offsetStart);
    const delay = sourceStart - offsetStart;
    const levels: {timestampMs:number; db:number}[] = [];
    for (let elapsed = delay; elapsed < duration; elapsed += 60000) {
      signal.throwIfAborted();
      const result = await runFfmpeg(["-nostats", "-loglevel", "verbose", "-ss", seconds(sourceStart + elapsed - delay),
        "-i", audioFile, "-t", seconds(Math.min(60000, duration - elapsed)), "-af", "aresample=16000,asetnsamples=n=1600,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level", "-f", "null", "-"], undefined, signal);
      levels.push(...parseRmsLevels(result.stderr).map((db,index) => ({ db, timestampMs: elapsed + index * 100 })));
    }
    return { source: { cameraTrackId: cameraId??"", microphoneTrackId: microphoneId }, levels };
  }));
  let draft=request.draft;
  if(routes.length){
    const segments=deriveActivitySegments(readings.filter(r=>r.source.cameraTrackId),200,3).filter(s=>s.startMs<duration);
    if(!segments.length)throw new SpeakerEvidenceMissing();
    draft={...draft,cameraDecisions:segments.map((s,i)=>({id:"clip-speaker-"+i,startMs:startMs+(i?s.startMs:0),cameraTrackId:s.cameraTrackId,source:"auto",reason:"Speaker activity on "+s.microphoneTrackId}))};
  }
  if(!request.captionSpeakers)return {...request,draft};
  // Attribute on the source clock, even when the camera is showing a listener.
  const mics:MicrophoneLevels[]=readings.filter(r=>r.levels.length>0).map(r=>{
    const label=names[r.source.microphoneTrackId];
    const db:number[]=[];
    for(const l of r.levels)db[Math.floor(l.timestampMs/100)]=l.db;
    return {name:typeof label==="string"?label.trim().slice(0,40):"",db};
  });
  if(mics.length<2)return {...request,draft};
  const edits=editsForTrack(draft.editLog,"program");
  const keeps=createVideoRanges(draft.durationMs,edits,[]).map(r=>({startMs:Math.max(startMs,r.startMs),endMs:Math.min(range.endTimestampMs!,r.endMs)})).filter(r=>r.endMs>r.startMs);
  let outputOffset=0;
  const clock=keeps.map(r=>{const entry={...r,outputStart:outputOffset,outputEnd:outputOffset+r.endMs-r.startMs};outputOffset=entry.outputEnd;return entry;});
  const subs=exportCaptionCues(request).map(cue=>{
    // Existing explicit attribution may come from reviewed transcript or imported subtitles.
    if(/^[^\r\n—]{1,40} — /.test(cue.text))return cue;
    const spans=clock.filter(k=>k.outputEnd>cue.startMs && k.outputStart<cue.endMs);
    const speakers=spans.map(k=>speakerAt(k.startMs-startMs+Math.max(0,cue.startMs-k.outputStart),k.startMs-startMs+Math.min(k.outputEnd,cue.endMs)-k.outputStart,mics));
    const speaker=speakers[0];
    return speaker && speakers.every(s=>s===speaker) ? {...cue,text:captionWithSpeaker({...cue,speaker})} : cue;
  });
  return {...request,draft,...(subs.length?{socialSubtitles:subs}:{})};
}

function editsForTrack(edits: TimelineEditOperation[], trackId: string) {
  return edits.filter((edit) => (edit.targetTrackId ?? "program") === trackId);
}

function hasTrackAdjustments(track: TimelineTrack) {
  return !track.includedInProgram
    || track.muted
    || track.solo
    || track.volume !== 100
    || track.pan !== 0
    || track.fadeInMs > 0
    || track.fadeOutMs > 0
    || track.syncOffsetMs !== 0
    || track.audioPreset !== "natural"
    || track.noiseReduction !== 0
    || track.noiseGateDb !== -80
    || track.deEsser !== 0
    || track.compression !== 0
    || track.eqLowDb !== 0
    || track.eqMidDb !== 0
    || track.eqHighDb !== 0
    || track.cropMode !== "fit"
    || track.brightness !== 0
    || track.contrast !== 100
    || track.saturation !== 100
    || track.temperature !== 0
    || track.tint !== 0
    || track.sharpness !== 0
    || track.denoise !== 0
    || track.zoom !== 100
    || track.positionX !== 0
    || track.positionY !== 0;
}

export async function renderTrackTreatmentPreview(input: { episodeId: string; draft: ExportRequest["draft"]; trackId: string; timestampMs: number }): Promise<ReviewMediaTreatmentPreview> {
  const track = input.draft.tracks.find((candidate) => candidate.id === input.trackId);
  if (!track || (track.kind !== "camera" && track.kind !== "microphone")) throw new Error("Choose a camera or microphone track to preview its effects.");
  const originals = await loadImportedOriginalPaths(input.episodeId);
  const sourceFile = sourcePathForTrack(input.episodeId, track, originals,true);
  if (!sourceFile || !(await fileExists(sourceFile))) throw new Error(`${track.label} does not have a media file to preview.`);
  const sourceDurationMs = await getMediaDurationMs(sourceFile);
  const startMs = Math.max(0, Math.min(sourceDurationMs - 500, input.timestampMs - 2000));
  const durationMs = Math.max(500, Math.min(10000, sourceDurationMs - startMs));
  const previewFolder = path.join(episodeFolder(input.episodeId), "Session", "Review");
  const safeTrackId = track.id.replace(/[^a-z0-9-]+/gi, "-");
  const kind = track.kind === "camera" ? "video" as const : "audio" as const;
  const previewPrefix = `treatment-preview-${safeTrackId}-`;
  const outputPath = path.join(previewFolder, `${previewPrefix}${randomUUID()}.${kind === "video" ? "webm" : "m4a"}`);
  await fs.mkdir(previewFolder, { recursive: true });
  if (kind === "video") {
    const size = { width: 1280, height: 720 };
    const crop = track.cropMode === "fill"
      ? `scale=${size.width}:${size.height}:force_original_aspect_ratio=increase,crop=${size.width}:${size.height},`
      : `scale=${size.width}:${size.height}:force_original_aspect_ratio=decrease,pad=${size.width}:${size.height}:(ow-iw)/2:(oh-ih)/2,`;
    await runFfmpeg([
      "-y", "-ss", seconds(startMs), "-i", sourceFile, "-t", seconds(durationMs), "-an",
      "-vf", `${crop}${createVideoTreatment(track, size)}setsar=1,fps=30`,
      "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-crf", "32", "-b:v", "0", outputPath
    ]);
  } else {
    const volume = Math.max(0, Math.min(3, track.volume / 100));
    const loudnessTarget = Math.max(-24, Math.min(-12, input.draft.loudnessTargetLufs ?? -16));
    const truePeak = Math.max(-3, Math.min(-0.5, input.draft.truePeakDb ?? -1.5));
    const filters = `${createAudioTreatment(track)}volume=${track.muted ? 0 : volume.toFixed(3)},${createPanFilter(track.pan)}${createLimiterFilter(track)},loudnorm=I=${loudnessTarget}:LRA=11:TP=${truePeak}`;
    await runFfmpeg(["-y", "-ss", seconds(startMs), "-i", sourceFile, "-t", seconds(durationMs), "-vn", "-filter:a", filters, "-c:a", "aac", "-b:a", "192k", outputPath]);
  }
  if (!(await validatePlayableMedia(outputPath, undefined, kind === "video" ? { video: true, decode: true } : { audio: true, decode: true }))) {
    throw new Error("The effect preview could not be decoded.");
  }
  const oldPreviews = (await fs.readdir(previewFolder, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.startsWith(previewPrefix) && entry.name !== path.basename(outputPath))
    .sort((left, right) => right.name.localeCompare(left.name));
  for (const oldPreview of oldPreviews.slice(4)) {
    await fs.rm(path.join(previewFolder, oldPreview.name), { force: true }).catch(() => undefined);
  }
  return {
    trackId: track.id,
    kind,
    playbackUrl: `${mediaFilePlaybackUrl(outputPath)}?version=${Date.now()}`,
    durationMs
  };
}

function createVideoRanges(durationMs: number, globalEdits: TimelineEditOperation[], decisionPoints: number[]) {
  const trimStart = Math.max(0, ...globalEdits.filter((edit) => edit.type === "trim-before").map((edit) => edit.timestampMs));
  const trimEnd = Math.min(durationMs, ...globalEdits.filter((edit) => edit.type === "trim-after").map((edit) => edit.timestampMs), durationMs);
  const cuts = globalEdits.filter((edit) => edit.type === "delete-section").map((edit) => ({
    startMs: edit.timestampMs,
    endMs: Math.min(durationMs, edit.endTimestampMs ?? edit.timestampMs + 15000)
  }));
  const boundaries = new Set([trimStart, trimEnd, ...decisionPoints, ...cuts.flatMap((cut) => [cut.startMs, cut.endMs])]);
  const ordered = [...boundaries].filter((value) => value >= trimStart && value <= trimEnd).sort((a, b) => a - b);
  return ordered.slice(0, -1).map((startMs, index) => ({ startMs, endMs: ordered[index + 1] }))
    .filter((range) => range.endMs > range.startMs && !cuts.some((cut) => range.startMs >= cut.startMs && range.endMs <= cut.endMs));
}

function createMuteExpression(edits: TimelineEditOperation[], volume: number) {
  const muted: string[] = [];
  for (const edit of edits) {
    if (edit.type === "trim-before") muted.push(`lt(t,${seconds(edit.timestampMs)})`);
    if (edit.type === "trim-after") muted.push(`gte(t,${seconds(edit.timestampMs)})`);
    if (edit.type === "delete-section") muted.push(`between(t,${seconds(edit.timestampMs)},${seconds(edit.endTimestampMs ?? edit.timestampMs + 15000)})`);
  }
  return muted.length > 0 ? `if(${muted.join("+")},0,${volume.toFixed(3)})` : volume.toFixed(3);
}

function createVolumeAutomationExpression(draft: TimelineDraft, track: TimelineTrack | undefined, fallback: number) {
  const boundedFallback = Math.max(0, Math.min(3, fallback));
  if (!track) return boundedFallback.toFixed(4);
  const points = (draft.keyframes ?? [])
    .filter((point) => point.trackId === track.id && point.property === "volume")
    .sort((left, right) => left.timestampMs - right.timestampMs);
  if (points.length === 0) return boundedFallback.toFixed(4);
  const gain = (value: number) => Math.max(0, Math.min(3, value / 100)).toFixed(4);
  let expression = gain(points.at(-1)!.value);
  for (let index = points.length - 2; index >= 0; index -= 1) {
    const left = points[index];
    const right = points[index + 1];
    const start = seconds(left.timestampMs);
    const end = seconds(right.timestampMs);
    const interpolation = `${gain(left.value)}+(${gain(right.value)}-${gain(left.value)})*(t-${start})/(${end}-${start})`;
    expression = `if(lt(t,${end}),${interpolation},${expression})`;
  }
  return `if(lt(t,${seconds(points[0].timestampMs)}),${gain(points[0].value)},${expression})`;
}

function createKeepExpression(edits: TimelineEditOperation[]) {
  const removed: string[] = [];
  for (const edit of edits) {
    if (edit.type === "trim-before") removed.push(`lt(t,${seconds(edit.timestampMs)})`);
    if (edit.type === "trim-after") removed.push(`gte(t,${seconds(edit.timestampMs)})`);
    if (edit.type === "delete-section") removed.push(`between(t,${seconds(edit.timestampMs)},${seconds(edit.endTimestampMs ?? edit.timestampMs + 15000)})`);
  }
  return removed.length > 0 ? `not(${removed.join("+")})` : "";
}

function createAudioSyncFilter(syncOffsetMs: number) {
  if (syncOffsetMs > 0) return `atrim=start=${seconds(syncOffsetMs)},asetpts=PTS-STARTPTS,`;
  if (syncOffsetMs < 0) {
    const delay = Math.abs(Math.round(syncOffsetMs));
    return `adelay=${delay}|${delay},`;
  }
  return "";
}


function createLimiterFilter(track: TimelineTrack | undefined) {
  return track?.limiterEnabled ? ",alimiter=limit=0.95" : "";
}

function createVideoTreatment(track: TimelineTrack | undefined, size: { width: number; height: number }) {
  const zoom = (track?.zoom ?? 100) / 100;
  const scaledWidth = Math.max(size.width, Math.round(size.width * zoom));
  const scaledHeight = Math.max(size.height, Math.round(size.height * zoom));
  const x = (((track?.positionX ?? 0) + 100) / 200).toFixed(3);
  const y = (((track?.positionY ?? 0) + 100) / 200).toFixed(3);
  const filters = [
    `scale=${scaledWidth}:${scaledHeight},crop=${size.width}:${size.height}:(iw-ow)*${x}:(ih-oh)*${y}`,
    ...pictureFilters(track)
  ];
  return `${filters.join(",")},`;
}

function createPanFilter(pan: number) {
  const normalized = Math.max(-1, Math.min(1, pan / 100));
  const left = normalized > 0 ? 1 - normalized : 1;
  const right = normalized < 0 ? 1 + normalized : 1;
  return `pan=stereo|c0=${left.toFixed(3)}*c0|c1=${right.toFixed(3)}*c1`;
}

function createFadeFilter(track: TimelineTrack | undefined, durationMs: number) {
  if (!track) return "";
  const filters: string[] = [];
  if (track.fadeInMs > 0) filters.push(`afade=t=in:st=0:d=${seconds(track.fadeInMs)}`);
  if (track.fadeOutMs > 0) filters.push(`afade=t=out:st=${seconds(Math.max(0, durationMs - track.fadeOutMs))}:d=${seconds(track.fadeOutMs)}`);
  return filters.length > 0 ? `,${filters.join(",")}` : "";
}

function seconds(milliseconds: number) {
  return (Math.max(0, milliseconds) / 1000).toFixed(3);
}

function editedTimelineTimeAt(timestampMs: number, keepRanges: Array<{ startMs: number; endMs: number }>) {
  return keepRanges.reduce((total, range) => {
    if (timestampMs <= range.startMs) return total;
    return total + Math.max(0, Math.min(timestampMs, range.endMs) - range.startMs);
  }, 0);
}

function escapeDrawText(text: string) {
  return text
    .replaceAll("\\", "\\\\")
    .replaceAll("'", "\\'")
    .replaceAll(":", "\\:")
    .replaceAll("%", "\\%")
    .replaceAll("[", "\\[")
    .replaceAll("]", "\\]")
    .replaceAll(",", "\\,")
    .replaceAll(";", "\\;")
    .replaceAll("\n", "\\n");
}

interface LoudnessMeasurement {
  input_i: string;
  input_tp: string;
  input_lra: string;
  input_thresh: string;
  target_offset: string;
}

async function renderMeasuredLoudness(input: {
  sourcePath: string;
  outputPath: string;
  request: ExportRequest;
  durationMs: number;
  signal: AbortSignal;
  onProgress: (progress: number) => void;
}) {
  const targetI = Math.max(-24, Math.min(-12, input.request.draft.loudnessTargetLufs ?? -16));
  const targetTp = Math.max(-3, Math.min(-0.5, input.request.draft.truePeakDb ?? -1.5));
  const processingTp = getCodecSafeTruePeakTarget(targetTp, input.request.type);
  const analysis = await runFfmpeg([
    "-hide_banner", "-i", input.sourcePath, "-map", "0:a:0", "-af",
    `loudnorm=I=${targetI}:LRA=11:TP=${processingTp}:print_format=json`, "-f", "null", "-"
  ]);
  const matches = analysis.stderr.match(/\{[\s\S]*?"target_offset"[\s\S]*?\}/g);
  if (!matches?.length) throw new Error("Measured loudness analysis did not return usable results.");
  const measured = JSON.parse(matches.at(-1) ?? "{}") as LoudnessMeasurement;
  const filter = [
    `loudnorm=I=${targetI}:LRA=11:TP=${processingTp}`,
    `measured_I=${measured.input_i}`,
    `measured_LRA=${measured.input_lra}`,
    `measured_TP=${measured.input_tp}`,
    `measured_thresh=${measured.input_thresh}`,
    `offset=${measured.target_offset}`,
    "linear=true"
  ].join(":");
  const isAudioOnly = input.request.type === "audio-only";
  const mapArgs = isAudioOnly ? ["-map", "0:a:0"] : ["-map", "0:v:0", "-map", "0:a:0", "-c:v", "copy"];
  const audioArgs = input.request.type === "archive-master"
    ? ["-ar", "48000", "-ac", "2", "-c:a", "pcm_s24le"]
    : ["-ar", "48000", "-ac", "2", "-c:a", "aac", "-b:a", input.request.qualityPreset === "standard" ? "192k" : "320k"];
  await runFfmpegWithProgress(
    ["-y", "-i", input.sourcePath, ...mapArgs, "-filter:a", filter, ...audioArgs, ...(input.outputPath.endsWith(".mp4") ? ["-movflags", "+faststart"] : []), input.outputPath],
    { durationMs: input.durationMs, signal: input.signal, onProgress: input.onProgress }
  );
}

export function getCodecSafeTruePeakTarget(targetTp: number, type: ExportRequest["type"]) {
  const clamped = Math.max(-3, Math.min(-0.5, targetTp));
  // AAC reconstruction can overshoot the PCM limiter by more than 1 dB. Give
  // lossy exports enough headroom for the delivered file to honor the UI target.
  return type === "archive-master" ? clamped : Math.max(-4.5, clamped - 1.5);
}

function exportCaptionCues(request: ExportRequest) {
  const selection = request.type === "social-clip-placeholder" && request.draft.selection?.endTimestampMs !== undefined
    ? { startMs: request.draft.selection.timestampMs, endMs: request.draft.selection.endTimestampMs }
    : undefined;
  const edits = [
    ...editsForTrack(request.draft.editLog, "program"),
    ...(selection
      ? [
          { id: "caption-trim-in", type: "trim-before" as const, label: "Caption trim", timestampMs: selection.startMs, targetTrackId: "program", createdAt: request.draft.updatedAt },
          { id: "caption-trim-out", type: "trim-after" as const, label: "Caption trim", timestampMs: selection.endMs, targetTrackId: "program", createdAt: request.draft.updatedAt }
        ]
      : [])
  ];
  const ranges = createVideoRanges(request.draft.durationMs, edits, []);
  const cues: Array<{ startMs: number; endMs: number; text: string }> = [];
  if (selection && request.socialSubtitles) {
    const duration = ranges.reduce((total,r)=>total+r.endMs-r.startMs,0);
    if (!validClipSubtitles(request.socialSubtitles, duration)) throw new Error("Clip subtitles extend beyond the edited video or have overlapping times.");
    return request.socialSubtitles;
  }
  let outputOffsetMs = 0;
  for (const range of ranges) {
    for (const cue of request.draft.captions) {
      const startMs = Math.max(range.startMs, cue.startMs);
      const endMs = Math.min(range.endMs, cue.endMs);
      if (endMs <= startMs || !cue.text.trim()) continue;
      cues.push({
        startMs: outputOffsetMs + startMs - range.startMs,
        endMs: outputOffsetMs + endMs - range.startMs,
        text: captionWithSpeaker(cue).trim()
      });
    }
    outputOffsetMs += range.endMs - range.startMs;
  }
  return cues;
}

function createCaptionSidecar(request: ExportRequest) {
  const cues=exportCaptionCues(request);
  const format = (milliseconds: number) => {
    const total = Math.max(0, Math.round(milliseconds));
    const hours = Math.floor(total / 3_600_000);
    const minutes = Math.floor((total % 3_600_000) / 60_000);
    const seconds = Math.floor((total % 60_000) / 1000);
    const millis = total % 1000;
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")},${String(millis).padStart(3, "0")}`;
  };
  return cues.map((cue, index) => `${index + 1}\n${format(cue.startMs)} --> ${format(cue.endMs)}\n${cue.text}\n`).join("\n");
}

function updateRunningJob(job: ExportJob, progress: number, message: string, report?: ExportProgressReporter): ExportJob {
  const next = {
    ...job,
    status: "running" as const,
    progress: Math.round(Math.min(99, Math.max(0, progress))),
    updatedAt: new Date().toISOString(),
    message
  };
  report?.(next);
  return next;
}

async function createCameraMasters(
  request: ExportRequest,
  running: ExportJob,
  sourceDurationMs: number,
  signal: AbortSignal,
  report?: ExportProgressReporter
) {
  const outputs: string[] = [];
  const originalSources = await loadImportedOriginalPaths(request.episodeId);
  const available: Array<{ cameraSlot: CameraSlotKey; sourceFile: string; audioFile: string; audioSyncOffsetMs: number; relativeOutput: string }> = [];
  let savedRoutes: Partial<Record<CameraSlotKey, MicrophoneSlotKey>>;
  try {
    const deviceMap = JSON.parse(await fs.readFile(path.join(episodeFolder(request.episodeId), "Session", "device-map.json"), "utf8")) as {
      cameraMicrophones?: Partial<Record<CameraSlotKey, MicrophoneSlotKey>>;
    };
    savedRoutes = deviceMap.cameraMicrophones ?? {};
  } catch {
    savedRoutes = {};
  }
  for (const cameraSlot of ["camera1", "camera2", "camera3"] as CameraSlotKey[]) {
    const cameraNumber = cameraSlot.at(-1);
    const sourceFile = originalSources[`camera-${cameraNumber}` as keyof typeof originalSources]
      ?? path.join(episodeFolder(request.episodeId), "Cameras", `camera-${cameraNumber}.webm`);
    const microphoneSlot = savedRoutes[cameraSlot] ?? request.deviceDefaults?.cameraMicrophones?.[cameraSlot] ?? fallbackCameraMicrophones[cameraSlot];
    const audioFile = preferredAudioFile(episodeFolder(request.episodeId), microphoneFileNames[microphoneSlot]);
    if (!(await fileExists(sourceFile)) || !(await fileExists(audioFile))) continue;
    const cameraTrack = request.draft.tracks.find((track) => track.sourceAssetId === `camera-${cameraNumber}`);
    const microphoneAssetId = microphoneFileNames[microphoneSlot].replace(".m4a", "");
    const microphoneTrack = request.draft.tracks.find((track) => track.sourceAssetId === microphoneAssetId);
    available.push({
      cameraSlot,
      sourceFile,
      audioFile,
      audioSyncOffsetMs: (microphoneTrack?.syncOffsetMs ?? 0) - (cameraTrack?.syncOffsetMs ?? 0),
      relativeOutput: path.join("Camera Masters", `camera-${cameraNumber}-with-${microphoneFileNames[microphoneSlot].replace(".m4a", "")}.mp4`)
    });
  }

  for (const [index, item] of available.entries()) {
    const start = 62 + (index / Math.max(1, available.length)) * 18;
    const width = 18 / Math.max(1, available.length);
    const reserved = await nextAvailableExportPath(running.outputFolder, item.relativeOutput);
    const outputPath = reserved.outputPath;
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    const durationMs = (await getMediaDurationMs(item.audioFile)) || sourceDurationMs;
    await renderExport({
      request: { ...request, type: "full-episode-video" },
      sourceFile: item.sourceFile,
      audioFile: item.audioFile,
      audioSyncOffsetMs: item.audioSyncOffsetMs,
      outputPath,
      durationMs,
      signal,
      onProgress: (progress) => updateRunningJob(running, start + (progress / 100) * width, `Building Camera ${item.cameraSlot.at(-1)} with its microphone`, report)
    });
    if (!(await validatePlayableMedia(outputPath, undefined, { video: true, audio: true, decode: true }))) {
      throw new Error(`${item.relativeOutput} could not be decoded with video and audio.`);
    }
    outputs.push(reserved.fileName);
  }
  return outputs;
}

async function createAudioMasters(
  request: ExportRequest,
  running: ExportJob,
  sourceDurationMs: number,
  signal: AbortSignal,
  report?: ExportProgressReporter
) {
  const outputs: string[] = [];
  const originalSources = await loadImportedOriginalPaths(request.episodeId);
  const tracks = request.draft.tracks.filter((track) => track.kind === "microphone" && track.sourceAssetId);
  const available: Array<{ track: TimelineTrack; sourceFile: string; relativeOutput: string }> = [];
  for (const track of tracks) {
    const sourceFile = sourcePathForTrack(request.episodeId, track, originalSources);
    if (!sourceFile || !(await fileExists(sourceFile))) continue;
    available.push({
      track,
      sourceFile,
      relativeOutput: path.join("Audio Masters", `${track.sourceAssetId}-edited.wav`)
    });
  }

  for (const [index, item] of available.entries()) {
    const start = 81 + (index / Math.max(1, available.length)) * 12;
    const width = 12 / Math.max(1, available.length);
    const reserved = await nextAvailableExportPath(running.outputFolder, item.relativeOutput);
    const outputPath = reserved.outputPath;
    const trackEdits = editsForTrack(request.draft.editLog, item.track.id);
    const globalEdits = editsForTrack(request.draft.editLog, "program");
    const volume = createVolumeAutomationExpression(request.draft, item.track, item.track.volume / 100);
    const muteExpression = createMuteExpression(trackEdits, 1);
    const keepExpression = createKeepExpression(globalEdits);
    const filters = [
      createAudioSyncFilter(item.track.syncOffsetMs),
      createAudioTreatment(item.track),
      `volume='(${muteExpression})*(${volume})':eval=frame,`,
      keepExpression ? `aselect='${keepExpression}',` : "",
      "asetpts=N/SR/TB,aresample=48000:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo,",
      createPanFilter(item.track.pan),
      createFadeFilter(item.track, request.draft.durationMs || sourceDurationMs),
      createLimiterFilter(item.track)
    ].join("");
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await runFfmpegWithProgress(
      ["-y", "-fflags", "+genpts", "-i", item.sourceFile, "-filter:a", filters, "-ar", "48000", "-ac", "2", "-c:a", "pcm_s24le", outputPath],
      {
        durationMs: sourceDurationMs,
        signal,
        onProgress: (progress) => updateRunningJob(running, start + (progress / 100) * width, `Building ${item.track.label} audio master`, report)
      }
    );
    if (!(await validatePlayableMedia(outputPath, undefined, { audio: true, decode: true }))) {
      throw new Error(`${item.relativeOutput} could not be decoded.`);
    }
    outputs.push(reserved.fileName);
  }
  return outputs;
}

interface EditorSource {
  assetId: string;
  kind: "video" | "audio";
  label: string;
  sourceFile: string;
  relativeOutput: string;
}

async function editorSources(request: ExportRequest): Promise<EditorSource[]> {
  const originals = await loadImportedOriginalPaths(request.episodeId);
  const videoExtension = request.editorVideoPreset === "prores" ? "mov" : "mp4";
  const sources: EditorSource[] = [];
  const program = await findProgramRecording(request.episodeId);
  if (program) sources.push({ assetId: "program", kind: "video", label: "Program Source", sourceFile: program, relativeOutput: path.join("02 Camera Video", `Program Source.${videoExtension}`) });
  for (const number of [1, 2, 3]) {
    const assetId = `camera-${number}` as keyof typeof originals;
    sources.push({ assetId, kind: "video", label: `Camera ${number}`, sourceFile: originals[assetId] ?? path.join(episodeFolder(request.episodeId), "Cameras", `${assetId}.webm`), relativeOutput: path.join("02 Camera Video", `Camera ${number}.${videoExtension}`) });
  }
  for (const { assetId, label } of microphoneSlots) {
    sources.push({ assetId, kind: "audio", label, sourceFile: originals[assetId as keyof typeof originals] ?? preferredAudioFile(episodeFolder(request.episodeId), assetId), relativeOutput: path.join("03 Isolated Audio", `${label}.wav`) });
  }
  const existing: EditorSource[] = [];
  for (const source of sources) if (await fileExists(source.sourceFile)) existing.push(source);
  return existing;
}

async function createEditorSourceFiles(
  request: ExportRequest,
  running: ExportJob,
  kind: EditorSource["kind"],
  sourceDurationMs: number,
  signal: AbortSignal,
  report?: ExportProgressReporter
) {
  const outputs: string[] = [];
  const available = (await editorSources(request)).filter((source) => source.kind === kind);
  for (const [index, item] of available.entries()) {
    signal.throwIfAborted();
    const start = (kind === "video" ? 62 : 81) + (index / available.length) * (kind === "video" ? 18 : 12);
    const width = (kind === "video" ? 18 : 12) / available.length;
    const outputPath = path.join(running.outputFolder, item.relativeOutput);
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    const durationMs = (await getMediaDurationMs(item.sourceFile)) || sourceDurationMs;
    const encoder = kind === "video" && request.editorVideoPreset !== "prores" ? await detectVideoEncoder() : "libx264";
    const codecArgs = kind === "audio"
      ? ["-map", "0:a:0", "-ar", "48000", "-c:a", "pcm_s24le"]
      : request.editorVideoPreset === "prores"
        ? ["-map", "0:v:0", "-map", "0:a:0?", "-c:v", "prores_ks", "-profile:v", "2", "-pix_fmt", "yuv422p10le", "-ar", "48000", "-c:a", "pcm_s24le"]
        : ["-map", "0:v:0", "-map", "0:a:0?", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-pix_fmt", "yuv420p", ...compatibleVideoArgs(encoder), ...(encoder === "h264_qsv" ? ["-bf", "0"] : []), "-g", "30", "-ar", "48000", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"];
    const encode = (args: string[]) => runFfmpegWithProgress(
      ["-y", "-fflags", "+genpts", "-i", item.sourceFile, ...(kind === "video" ? ["-vsync", "0"] : []), ...args, outputPath],
      { durationMs, signal, onProgress: (progress) => updateRunningJob(running, start + (progress / 100) * width, `Preparing ${item.label} for outside editors`, report) }
    );
    try { await encode(codecArgs); }
    catch (error) {
      if (signal.aborted || encoder === "libx264") throw error;
      await logger.warning("ExportService", "Hardware encode failed; retrying the same source in software.", { encoder, source: item.assetId });
      const codecStart = codecArgs.indexOf("-c:v");
      const codecEnd = codecArgs.indexOf("-g", codecStart);
      await encode([...codecArgs.slice(0, codecStart), ...compatibleVideoArgs("libx264"), ...codecArgs.slice(codecEnd)]);
    }
    if (!(await validatePlayableMedia(outputPath, undefined, { [kind]: true, decode: true }))) throw new Error(`${item.relativeOutput} could not be decoded.`);
    outputs.push(item.relativeOutput);
  }
  return outputs;
}

function csvCell(value: string | number) {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function createSyncMap(request: ExportRequest, sources: EditorSource[]) {
  const rows = request.draft.tracks
    .filter((track) => track.kind === "camera" || track.kind === "microphone")
    .map((track) => {
      const offset = Math.round(track.syncOffsetMs);
      const action = offset > 0 ? `Trim ${offset} ms from the start` : offset < 0 ? `Delay by ${Math.abs(offset)} ms` : "No offset";
      const source = sources.find((item) => item.assetId === track.sourceAssetId);
      return [track.label, track.kind, track.sourceAssetId ?? "", offset, action, source?.relativeOutput.split(path.sep).join("/") ?? "", source ? "included" : "unavailable"].map(csvCell).join(",");
    });
  return ["track,kind,source_asset,sync_offset_ms,editor_action,package_file,status", ...rows].join("\n");
}

function createMarkerCsv(request: ExportRequest) {
  const rows = request.draft.markers.map((marker) => [marker.label, marker.timestampMs, (marker.timestampMs / 1000).toFixed(3), marker.createdAt].map(csvCell).join(","));
  return ["marker,timestamp_ms,timestamp_seconds,created_at", ...rows].join("\n");
}

function editorReadme(request: ExportRequest, cameraOutputs: string[], audioOutputs: string[]) {
  return [
    "WHAT ABOUT IT? - EDITOR HANDOFF",
    "",
    "This folder is designed for Adobe Premiere Pro, DaVinci Resolve, Final Cut Pro, CapCut, and other common editors.",
    request.editorVideoPreset === "prores"
      ? "Source video is ProRes 422 MOV for smoother editing in Premiere, Resolve, and Final Cut. Use Compatible MP4 for CapCut or smaller transfers."
      : "Source video is H.264 MP4 for broad editor compatibility and smaller transfers.",
    "Source videos keep their source resolution and frame rate (odd dimensions are rounded down for MP4). Isolated microphones are 48 kHz, 24-bit WAV with their original channel count.",
    "ProRes conversion does not restore detail or bit depth missing from the original recording.",
    "",
    "START HERE",
    "1. Import everything inside 02 Camera Video and 03 Isolated Audio.",
    "2. Use sync-map.csv to align full-length sources. Camera guide audio is included only when present in the original; video-only cameras cannot use waveform sync.",
    "3. If automatic sync needs help, use 04 Project Notes/sync-map.csv. A positive offset means trim that amount from the source start; a negative offset means delay it.",
    "4. Use 01 Reference Edit/what-about-it-reference-edit.mp4 as the visual and pacing reference.",
    "5. Captions follow the edited reference; markers and source sync offsets use the original recording clock. Full-length sources have no draft cuts, treatments, or loudness mastering baked in.",
    "6. Import 04 Project Notes/Premiere-Resolve.xml in Premiere or Resolve, or Final-Cut.fcpxml in Final Cut, for an editable timeline. Read Timeline Import Notes.txt for supported edits and relinking. CapCut can use the media and reference edit. The Studio JSON retains the full Studio draft.",
    "7. Before copying or uploading, compare files against SHA256SUMS.txt if transfer integrity is in doubt. handoff-manifest.json lists the included files and source timing.",
    "",
    `Episode ID: ${request.episodeId}`,
    `Source videos (including the uncut Program): ${cameraOutputs.length}`,
    `Isolated microphone files: ${audioOutputs.length}`,
    "",
    "The source recordings inside What About It Studio were not changed or deleted by this export."
  ].join("\n");
}

async function copyIfExists(sourcePath: string, destinationPath: string) {
  if (!(await fileExists(sourcePath))) return false;
  await fs.mkdir(path.dirname(destinationPath), { recursive: true });
  await fs.copyFile(sourcePath, destinationPath);
  return true;
}

async function sha256File(filePath: string, signal: AbortSignal) {
  const hash = createHash("sha256");
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(filePath, { signal });
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", resolve);
  });
  return hash.digest("hex");
}

async function packageFiles(folder: string, current = folder): Promise<string[]> {
  const entries = await fs.readdir(current, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const entryPath = path.join(current, entry.name);
    if (entry.isDirectory()) files.push(...await packageFiles(folder, entryPath));
    else if (entry.isFile() && !["SHA256SUMS.txt", "export-job.json", "export-log.txt", "export-summary.json"].includes(entry.name)) files.push(path.relative(folder, entryPath));
  }
  return files.sort((left, right) => left.localeCompare(right));
}

async function writeEditorHandoffNotes(request: ExportRequest, running: ExportJob, cameraOutputs: string[], audioOutputs: string[], signal: AbortSignal) {
  const sources = request.practice ? [] : await editorSources(request);
  const notesFolder = path.join(running.outputFolder, "04 Project Notes");
  await fs.mkdir(notesFolder, { recursive: true });
  await Promise.all([
    fs.writeFile(path.join(running.outputFolder, "README - START HERE.txt"), editorReadme(request, cameraOutputs, audioOutputs), "utf8"),
    fs.writeFile(path.join(notesFolder, "sync-map.csv"), createSyncMap(request, sources), "utf8"),
    fs.writeFile(path.join(notesFolder, "markers.csv"), createMarkerCsv(request), "utf8"),
    copyIfExists(path.join(episodeFolder(request.episodeId), "Session", "sync-metadata.json"), path.join(notesFolder, "recording-sync-metadata.json")),
    copyIfExists(path.join(episodeFolder(request.episodeId), "Session", "capture-manifest.json"), path.join(notesFolder, "recording-capture-manifest.json"))
  ]);
  const mediaFiles = [];
  for (const relativePath of [...cameraOutputs, ...audioOutputs]) {
    signal.throwIfAborted();
    const filePath = path.join(running.outputFolder, relativePath);
    const probe = await runFfprobe(["-v", "error", "-show_entries", "format=duration:stream=codec_type,codec_name,width,height,avg_frame_rate,sample_rate,channels,bits_per_raw_sample", "-of", "json", filePath]);
    const source = sources.find((item) => item.relativeOutput === relativePath);
    const track = request.draft.tracks.find((item) => item.sourceAssetId === source?.assetId);
    mediaFiles.push({ file: relativePath.split(path.sep).join("/"), sourceAssetId: source?.assetId, syncOffsetMs: track?.syncOffsetMs ?? 0, bytes: (await fs.stat(filePath)).size, media: JSON.parse(probe.stdout) });
  }
  const interchangeSources: InterchangeSource[] = mediaFiles.filter((item) => Boolean(item.sourceAssetId)).map((item) => {
    const video = item.media.streams?.find((stream: { codec_type: string }) => stream.codec_type === "video");
    const audio = item.media.streams?.find((stream: { codec_type: string }) => stream.codec_type === "audio");
    return { assetId: item.sourceAssetId!, file: item.file, kind: video ? "video" : "audio", durationMs: Number(item.media.format?.duration ?? 0) * 1000, width: video?.width, height: video?.height, channels: audio?.channels, frameRate: video?.avg_frame_rate };
  });
  const interchange = createEditorInterchange(request.draft, interchangeSources);
  await Promise.all([
    fs.writeFile(path.join(notesFolder, "Premiere-Resolve.xml"), interchange.premiereXml),
    fs.writeFile(path.join(notesFolder, "Final-Cut.fcpxml"), interchange.fcpxml),
    fs.writeFile(path.join(notesFolder, "Timeline Import Notes.txt"), interchange.notes.join("\n"))
  ]);
  await fs.writeFile(path.join(notesFolder, "handoff-manifest.json"), JSON.stringify({ version: 1, episodeId: request.episodeId, videoPreset: request.editorVideoPreset ?? "compatible", referenceTimebase: "edited-timeline", sourceTimebase: "original-recording", files: mediaFiles }, null, 2), "utf8");
  const files = await packageFiles(running.outputFolder);
  const checksums: string[] = [];
  for (const relativePath of files) {
    signal.throwIfAborted();
    checksums.push(`${await sha256File(path.join(running.outputFolder, relativePath), signal)}  ${relativePath.split(path.sep).join("/")}`);
  }
  await fs.writeFile(path.join(running.outputFolder, "SHA256SUMS.txt"), `${checksums.join("\n")}\n`, "utf8");
  return [
    "README - START HERE.txt",
    path.join("04 Project Notes", "sync-map.csv"),
    path.join("04 Project Notes", "markers.csv"),
    path.join("04 Project Notes", "handoff-manifest.json"),
    path.join("04 Project Notes", "Premiere-Resolve.xml"),
    path.join("04 Project Notes", "Final-Cut.fcpxml"),
    path.join("04 Project Notes", "Timeline Import Notes.txt"),
    "SHA256SUMS.txt"
  ];
}

async function createExportUnlocked(request: ExportRequest, report?: ExportProgressReporter): Promise<ExportJob> {
  const folder = await requestExportFolder(request);
  const queued = createExportJob({
    episodeId: request.episodeId,
    type: request.type,
    qualityPreset: request.qualityPreset,
    outputFolder: folder
  });
  report?.(queued);
  let running = updateRunningJob(queued, 4, "Checking your recording", report);
  await writeExportArtifacts(running);

  const mediaTools = await detectMediaTools();
  if (!mediaTools.ready) {
    const failed = failExportJob(running, "media-tools-missing");
    await writeExportArtifacts(failed);
    report?.(failed);
    await logger.warning("ExportService", "Media tools missing for export.", { episodeId: request.episodeId });
    return failed;
  }

  if (request.type === "social-clip-placeholder" && (request.draft.selection?.endTimestampMs === undefined || request.draft.selection.endTimestampMs <= request.draft.selection.timestampMs)) {
    const failed = failExportJob(running, "clip-range-missing");
    await writeExportArtifacts(failed);
    report?.(failed);
    return failed;
  }

  const allowReviewCopy = request.type !== "archive-master" && request.type !== "editor-handoff";
  const canExport = request.practice || (await hasProgramRecording(request.episodeId, allowReviewCopy));
  if (!canExport) {
    const failed = failExportJob(running, "recording-missing");
    await writeExportArtifacts(failed);
    report?.(failed);
    await logger.warning("ExportService", "Recording file missing for export.", { episodeId: request.episodeId });
    return failed;
  }

  const clipTitle = request.type === "social-clip-placeholder" && typeof request.clipTitle === "string" ? request.clipTitle.trim().slice(0,80) : "";
  const clipBase = clipTitle ? safeFileName(clipTitle).replace(/[. ]+$/g,"").replace(/^(con|prn|nul|aux|com[1-9]|lpt[1-9])(?=\.|$)/i,"Clip-$1") : "";
  const reservedOutput = await nextAvailableExportPath(folder, clipBase ? clipBase + ".mp4" : outputFileName(request.type));
  const fileName = reservedOutput.fileName;
  const outputPath = reservedOutput.outputPath;
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  const tools = await requireMediaTools();
  const sourceFile = request.practice ? await createPracticeSource(request.episodeId) : await findProgramRecording(request.episodeId, allowReviewCopy);
  if (!sourceFile) {
    const failed = failExportJob(running, "recording-missing");
    await writeExportArtifacts(failed);
    report?.(failed);
    await logger.warning("ExportService", "Recording file missing for export.", { episodeId: request.episodeId });
    return failed;
  }
  const controller = new AbortController();
  activeExports.set(request.episodeId, { jobId: queued.id, controller });

  try {
    running = updateRunningJob(running, 12, "Preparing video and audio", report);
    const sourceDurationMs = (await getMediaDurationMs(sourceFile, tools)) || request.draft.durationMs || 1000;
    if (!(await hasEnoughSpaceForExport(folder, sourceFile, request, sourceDurationMs))) {
      const failed = failExportJob(running, "not-enough-space");
      await writeExportArtifacts(failed);
      report?.(failed);
      return failed;
    }
    if (request.type==="social-clip-placeholder" && (request.showReelStyle ?? request.aiRankedPassage)===true) {
      const pictureKeys=new Set(["brightness","contrast","saturation","temperature","tint","denoise","sharpness"]);
      request={...request,draft:{...request.draft,tracks:request.draft.tracks.map(t=>t.kind==="camera"?{...t,brightness:0,contrast:100,saturation:100,temperature:0,tint:0,denoise:0,sharpness:0}:t),
        keyframes:request.draft.keyframes.filter(k=>!pictureKeys.has(k.property)||!request.draft.tracks.some(t=>t.id===k.trackId&&t.kind==="camera"))}};
    } else if (request.type === "social-clip-placeholder" && request.aiRankedPassage) {
      request = {...request,draft:applyRatedFinish(request.draft,[...(await readReelExamples()).values()])};
    }
    if (request.type === "social-clip-placeholder" && (request.speakerRoutes?.length || request.captionSpeakers)) {
      running = updateRunningJob(running, 12, "Matching speakers to their cameras", report);
      request = await analyzeClipSpeakers(request, controller.signal);
    }
    if(request.type==="social-clip-placeholder" && request.centerPortraitFaces && request.draft.selection?.endTimestampMs){
      const range=request.draft.selection,duration=range.endTimestampMs!-range.timestampMs;
      const cameras=new Set(request.draft.cameraDecisions.map(d=>d.cameraTrackId));
      if(duration>=2000 && cameras.size){
        running=updateRunningJob(running,14,"Centering speakers from their camera footage",report);
        const tmp=await fs.mkdtemp(path.join(folder,".face-samples-"));
        try{
          const originals=await loadImportedOriginalPaths(request.episodeId);
          const tracks=[...request.draft.tracks];
          for(const [i,t] of tracks.entries()){
            if(t.kind!=="camera"||!cameras.has(t.id))continue;
            const file=sourcePathForTrack(request.episodeId,t,originals,true);
            if(!file)continue;
            const position=await detectPortraitPosition(file,Math.max(0,range.timestampMs+t.syncOffsetMs),duration,path.join(tmp,String(i)),tools,controller.signal);
            if(position!==undefined)tracks[i]={...t,positionX:position};
          }
          request={...request,draft:{...request.draft,tracks}};
        }finally{await fs.rm(tmp,{recursive:true,force:true});}
      }
    }
    const measuredMastering = request.masteringMode === "measured";
    const premasterPath = measuredMastering
      ? path.join(folder, `.${path.basename(outputPath, path.extname(outputPath))}-premaster-${randomUUID()}${path.extname(outputPath)}`)
      : outputPath;
    const renderInput = {
      request,
      sourceFile,
      outputPath: premasterPath,
      durationMs: sourceDurationMs,
      signal: controller.signal,
      onProgress: (progress: number) => {
        running = updateRunningJob(running, 12 + (progress / 100) * (measuredMastering ? 30 : 48), "Exporting your episode", report);
      }
    };
    let renderedDraft = false;
    try {
      renderedDraft = Boolean(!request.practice && await renderDraftExport(renderInput));
      if (!renderedDraft) await renderExport(renderInput);
      if (measuredMastering) {
        running = updateRunningJob(running, 43, "Measuring podcast loudness", report);
        await renderMeasuredLoudness({
          sourcePath: premasterPath,
          outputPath,
          request,
          durationMs: sourceDurationMs,
          signal: controller.signal,
          onProgress: (progress) => {
            running = updateRunningJob(running, 43 + (progress / 100) * 17, "Applying measured loudness", report);
          }
        });
      }
    } finally {
      if (measuredMastering) await fs.rm(premasterPath, { force: true }).catch(() => undefined);
    }
    running = updateRunningJob(running, 61, "Checking playback and sound", report);
    const requirements = request.type === "audio-only"
      ? { audio: true, decode: true }
      : { video: true, audio: true, decode: true };
    const isPlayable = await validatePlayableMedia(outputPath, tools, requirements);
    if (!isPlayable) throw new Error("Export output could not be validated.");
    const cameraOutputs = request.type === "editor-handoff" && !request.practice
      ? await createEditorSourceFiles(request, running, "video", sourceDurationMs, controller.signal, report)
      : request.type === "full-episode-video" && !request.practice && request.includeCameraMasters !== false
        ? await createCameraMasters(request, running, sourceDurationMs, controller.signal, report)
        : [];
    const audioOutputs = request.type === "editor-handoff" && !request.practice
      ? await createEditorSourceFiles(request, running, "audio", sourceDurationMs, controller.signal, report)
      : (request.type === "full-episode-video" || request.type === "archive-master") && !request.practice && request.includeAudioMasters !== false
        ? await createAudioMasters(request, running, sourceDurationMs, controller.signal, report)
        : [];
    running = updateRunningJob(running, 95, "Finishing your export", report);
    const captionSidecar = createCaptionSidecar(request);
    let captionFile: string | undefined;
    if (captionSidecar) {
      const reservedCaptions = await nextAvailableExportPath(folder, request.type === "editor-handoff" ? path.join("04 Project Notes", "captions.srt") : "captions.srt");
      captionFile = reservedCaptions.fileName;
      await fs.mkdir(path.dirname(reservedCaptions.outputPath), { recursive: true });
      await fs.writeFile(reservedCaptions.outputPath, captionSidecar, "utf8");
    }
    const reservedEditDecision = await nextAvailableExportPath(folder, request.type === "editor-handoff" ? path.join("04 Project Notes", "edit-decision-list.json") : "edit-decision-list.json");
    const editDecisionFile = reservedEditDecision.fileName;
    await fs.mkdir(path.dirname(reservedEditDecision.outputPath), { recursive: true });
    await fs.writeFile(reservedEditDecision.outputPath, JSON.stringify(compactTimelineDraftForPersistence(request.draft), null, 2), "utf8");
    const handoffNotes = request.type === "editor-handoff"
      ? await writeEditorHandoffNotes(request, running, cameraOutputs, audioOutputs, controller.signal)
      : [];
    const outputFileNames = [fileName, ...cameraOutputs, ...audioOutputs, ...(captionFile ? [captionFile] : []), editDecisionFile, ...handoffNotes];
    const completeBase = completeExportJob(running, fileName);
    const completionMessage = request.type === "editor-handoff"
      ? `Editor handoff complete with ${cameraOutputs.length} source video${cameraOutputs.length === 1 ? "" : "s"} and ${audioOutputs.length} isolated microphone file${audioOutputs.length === 1 ? "" : "s"}`
      : renderedDraft && request.aiRankedPassage && request.type === "social-clip-placeholder"
      ? "Reel rendered from the passage selected by Studio AI"
      : renderedDraft
      ? `Export complete from your ${request.draft.editMode === "auto" ? "Auto Edit" : "manual"} draft`
      : cameraOutputs.length > 0
        ? `Export complete with ${cameraOutputs.length} camera master${cameraOutputs.length === 1 ? "" : "s"}`
        : completeBase.message;
    const complete = {
      ...completeBase,
      ...(clipTitle ? {clipTitle} : {}),
      ...(request.type==="social-clip-placeholder" && request.draft.selection?.endTimestampMs ? {sourceRange:{startMs:request.draft.selection.timestampMs, endMs:request.draft.selection.endTimestampMs}} : {}),
      outputFileNames,
      message: completionMessage
    };
    await writeExportArtifacts(complete);
    const reviewed = request.type === "social-clip-placeholder" ? { ...complete, playbackUrl: mediaFilePlaybackUrl(outputPath) } : complete;
    report?.(reviewed);
    await logger.info("ExportService", "Created playable local export.", {
      episodeId: request.episodeId,
      outputFileName: fileName,
      cameraOutputs,
      audioOutputs,
      ffmpegVersion: tools.ffmpegVersion,
      ffprobeVersion: tools.ffprobeVersion
    });
    return reviewed;
  } catch (error) {
    const failed = error instanceof Error && error.name === "AbortError"
      ? cancelExportJob(running)
      : failExportJob(running, error instanceof SpeakerEvidenceMissing ? "speaker-evidence-missing" : "needs-attention");
    await writeExportArtifacts(failed);
    report?.(failed);
    await logger.error("ExportService", "FFmpeg export failed.", { episodeId: request.episodeId, error: String(error) });
    return failed;
  } finally {
    const active = activeExports.get(request.episodeId);
    if (active?.jobId === queued.id) activeExports.delete(request.episodeId);
  }
}

export async function createExport(request: ExportRequest, report?: ExportProgressReporter): Promise<ExportJob> {
  if (request.type === "editor-handoff" && !request.destinationFolderPath) {
    const failed = failExportJob(createExportJob({
      episodeId: request.episodeId,
      type: request.type,
      qualityPreset: request.qualityPreset,
      outputFolder: exportFolder(request.episodeId)
    }), "destination-missing");
    report?.(failed);
    return failed;
  }
  if (pendingExportEpisodes.has(request.episodeId)) {
    const failed = failExportJob(createExportJob({
      episodeId: request.episodeId,
      type: request.type,
      qualityPreset: request.qualityPreset,
      outputFolder: exportFolder(request.episodeId)
    }), "export-already-running");
    report?.(failed);
    return failed;
  }
  pendingExportEpisodes.add(request.episodeId);
  try {
    return await createExportUnlocked(request, report);
  } finally {
    pendingExportEpisodes.delete(request.episodeId);
  }
}

export function hasPendingExports() { return pendingExportEpisodes.size > 0; }

export async function cancelExport(episodeId: string, job: ExportJob): Promise<ExportJob> {
  activeExports.get(episodeId)?.controller.abort();
  const canceled = cancelExportJob(job);
  await writeExportArtifacts(canceled);
  await logger.info("ExportService", "Canceled local export job.", { episodeId });
  return canceled;
}

function clipLibraryRoot(episodeId: string) {
  if (typeof episodeId !== "string" || !episodeId || episodeId === "." || episodeId === ".." || /[\\/:\0]/.test(episodeId)) throw Error("Invalid episode.");
  return exportFolder(episodeId);
}

async function savedClip(episodeId: string, folder: string): Promise<SavedSocialClip | undefined> {
  if (!folder || path.basename(folder) !== folder || /[\\/:\0]/.test(folder) || folder === "." || folder === "..") return;
  const root = clipLibraryRoot(episodeId);
  const dir = path.join(root,folder);
  if (!(await fs.lstat(dir)).isDirectory() || path.dirname(await fs.realpath(dir)) !== await fs.realpath(root)) return;
  const job: ExportJob = JSON.parse(await fs.readFile(path.join(dir,"export-job.json"),"utf8"));
  const file = job.outputFileName;
  if (job.episodeId !== episodeId || job.status !== "complete" || job.type !== "social-clip-placeholder" ||
      !file || path.basename(file) !== file || path.extname(file).toLowerCase() !== ".mp4") return;
  const output = path.join(dir,file);
  const stat = await fs.lstat(output);
  if (!stat.isFile() || !stat.size) return;
  let sourceRange = job.sourceRange;
  if (!sourceRange) {
    // Earlier exports keep the original source range only in the accompanying edit decisions.
    const edl = await fs.readFile(path.join(dir,"edit-decision-list.json"),"utf8").then(text=>JSON.parse(text)).catch(()=>undefined);
    if (edl?.selection) sourceRange = {startMs:edl.selection.timestampMs,endMs:edl.selection.endTimestampMs};
  }
  if (!sourceRange || !Number.isSafeInteger(sourceRange.startMs) || !Number.isSafeInteger(sourceRange.endMs) ||
      sourceRange.startMs<0 || sourceRange.endMs<=sourceRange.startMs) sourceRange=undefined;
  const info=await fs.readFile(path.join(dir,"clip-info.json"),"utf8").then(text=>JSON.parse(text)).catch(()=>undefined);
  const title = typeof info?.title==="string" && info.title.trim() ? info.title : job.clipTitle;
  return {folder,outputFolder:dir,createdAt:job.createdAt,title:title || (sourceRange ? "Clip at "+Math.floor(sourceRange.startMs/60000)+":"+String(Math.floor(sourceRange.startMs/1000)%60).padStart(2,"0") : path.basename(file,".mp4")),
    playbackUrl:mediaFilePlaybackUrl(output),sourceRange};
}

export async function listSavedSocialClips(episodeId: string) {
  const root=clipLibraryRoot(episodeId);
  const entries=await fs.readdir(root,{withFileTypes:true}).catch((error:NodeJS.ErrnoException)=>{
    if(error.code==="ENOENT") return [];
    throw error;
  });
  const clips: SavedSocialClip[]=[];
  const examples = await readReelExamples();
  for(const entry of entries) {
    if(!entry.isDirectory()) continue;
    const clip=await savedClip(episodeId,entry.name).catch(()=>undefined);
    if(clip) clips.push({...clip, rating: examples.get(reelExampleKey(episodeId,clip.sourceRange))?.rating});
  }
  return clips.sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
}

export async function rateSavedSocialClip(episodeId: string, folder: string, rating: ReelRating | null) {
  const clip = await savedClip(episodeId,folder);
  if (!clip) throw Error("Choose a saved reel.");
  await writeReelExample(episodeId,clip,rating);
}

export async function renameSavedSocialClip(episodeId:string, folder:string, name:string) {
  const title=typeof name==="string" ? name.trim() : "";
  if(!title || title.length>80 || !await savedClip(episodeId,folder)) throw Error("Choose a saved clip and a name of up to 80 characters.");
  await durableJson(path.join(clipLibraryRoot(episodeId),folder,"clip-info.json"),{title});
  return title;
}

export async function openExportFolder(episodeId: string, outputFolder?: string): Promise<string> {
  const folder = outputFolder ?? exportFolder(episodeId);
  await fs.mkdir(folder, { recursive: true });
  await shell.openPath(folder);
  return folder;
}

export { detectMediaTools };
