import { runCaptureYieldingWork } from "./media-work-scheduler";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import ffmpegInstaller from "@ffmpeg-installer/ffmpeg";
import ffprobeInstaller from "@ffprobe-installer/ffprobe";
import type { MediaToolsStatus } from "../shared/export";

const execFileAsync = promisify(execFile);

// Node can open a long Windows path that the bundled FFmpeg binaries cannot
// open in ordinary DOS notation. Only transform standalone filesystem paths.
export function mediaToolPath(arg: string) {
  return process.platform === "win32" && arg.length >= 248 && /^(?:[A-Za-z]:[\\/]|\\\\)/.test(arg)
    ? path.toNamespacedPath(arg) : arg;
}

export interface MediaTools {
  ffmpegPath: string;
  ffprobePath: string;
  ffmpegVersion: string;
  ffprobeVersion: string;
}

export interface FfmpegRunResult {
  stdout: string;
  stderr: string;
}

export interface FfmpegProgressOptions {
  durationMs: number;
  onProgress?: (progress: number) => void;
  signal?: AbortSignal;
}

export interface MediaValidationRequirements {
  video?: boolean;
  audio?: boolean;
  decode?: boolean;
  signal?: AbortSignal;
}

function firstLine(input: string) {
  return input.split(/\r?\n/).find(Boolean)?.trim() ?? "Version unavailable";
}

async function canExecute(filePath: string) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export function resolveBundledToolPath(bundledPath: string) {
  return bundledPath.replace(/([\\/])app\.asar([\\/])/, "$1app.asar.unpacked$2");
}

function configuredToolPath(envName: string, bundledPath: string) {
  const override = process.env[envName]?.trim();
  if (override) return override;
  return resolveBundledToolPath(bundledPath);
}

export async function detectMediaTools(): Promise<MediaToolsStatus> {
  const ffmpegPath = configuredToolPath("WHAT_ABOUT_IT_FFMPEG_PATH", ffmpegInstaller.path);
  const ffprobePath = configuredToolPath("WHAT_ABOUT_IT_FFPROBE_PATH", ffprobeInstaller.path);

  if (process.env.WHAT_ABOUT_IT_DISABLE_BUNDLED_MEDIA_TOOLS === "1") {
    return {
      ready: false,
      message: "Media tools need setup before export"
    };
  }

  const [ffmpegExists, ffprobeExists] = await Promise.all([canExecute(ffmpegPath), canExecute(ffprobePath)]);
  if (!ffmpegExists || !ffprobeExists) {
    return {
      ready: false,
      message: "Media tools need setup before export"
    };
  }

  try {
    const [ffmpegVersion, ffprobeVersion] = await Promise.all([
      execFileAsync(ffmpegPath, ["-version"]),
      execFileAsync(ffprobePath, ["-version"])
    ]);

    return {
      ready: true,
      message: "Media tools are ready",
      ffmpegPath,
      ffprobePath,
      ffmpegVersion: firstLine(ffmpegVersion.stdout),
      ffprobeVersion: firstLine(ffprobeVersion.stdout)
    };
  } catch {
    return {
      ready: false,
      message: "Media tools need setup before export"
    };
  }
}

export async function requireMediaTools(): Promise<MediaTools> {
  const status = await detectMediaTools();
  if (!status.ready || !status.ffmpegPath || !status.ffprobePath) {
    throw new Error(status.message);
  }

  return {
    ffmpegPath: status.ffmpegPath,
    ffprobePath: status.ffprobePath,
    ffmpegVersion: status.ffmpegVersion ?? "Version unavailable",
    ffprobeVersion: status.ffprobeVersion ?? "Version unavailable"
  };
}

export async function runFfmpeg(args: string[], tools?: MediaTools, signal?: AbortSignal): Promise<FfmpegRunResult> {
  return runFfmpegWithProgress(args, { durationMs: 0, signal }, tools);
}

export async function runFfmpegWithProgress(
  args: string[],
  options: FfmpegProgressOptions,
  tools?: MediaTools
): Promise<FfmpegRunResult> {
  const resolvedTools = tools ?? (await requireMediaTools());

  let reportedProgress = 0;
  return runCaptureYieldingWork((attemptSignal) => new Promise<FfmpegRunResult>((resolve, reject) => {
    const child = spawn(resolvedTools.ffmpegPath, ["-threads", "2", "-filter_threads", "1", "-filter_complex_threads", "1", "-progress", "pipe:1", "-nostats", ...args.slice(0, -1).map(mediaToolPath), "-threads", "2", ...args.slice(-1).map(mediaToolPath)], {
      windowsHide: true
    });
    let stdout = "";
    let stderr = "";
    let progressBuffer = "";
    let aborted = false;

    const abort = () => {
      aborted = true;
      child.kill();
    };
    attemptSignal.addEventListener("abort", abort, { once: true });
    if (attemptSignal.aborted) abort();

    child.stdout.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      stdout = (stdout + text).slice(-1024 * 1024);
      progressBuffer += text;
      const lines = progressBuffer.split(/\r?\n/);
      progressBuffer = lines.pop() ?? "";
      for (const line of lines) {
        const [key, rawValue] = line.split("=", 2);
        if (key !== "out_time_us" && key !== "out_time_ms") continue;
        const encodedMicroseconds = Number(rawValue);
        if (!Number.isFinite(encodedMicroseconds) || options.durationMs <= 0) continue;
        reportedProgress = Math.max(reportedProgress, Math.min(99, Math.max(0, (encodedMicroseconds / 1000 / options.durationMs) * 100)));
        options.onProgress?.(reportedProgress);
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2 * 1024 * 1024);
      if (stderr.length > 1024 * 1024 * 8) stderr = stderr.slice(-1024 * 1024 * 8);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      attemptSignal.removeEventListener("abort", abort);
      if (aborted) {
        const error = new Error("Export was canceled");
        error.name = "AbortError";
        reject(error);
      } else if (code === 0) {
        options.onProgress?.(100);
        resolve({ stdout, stderr });
      } else {
        reject(new Error(stderr.trim() || `FFmpeg exited with code ${code ?? "unknown"}`));
      }
    });
  }), options.signal);
}

export async function runFfprobe(args: string[], tools?: MediaTools): Promise<FfmpegRunResult> {
  const resolvedTools = tools ?? (await requireMediaTools());
  const result = await execFileAsync(resolvedTools.ffprobePath, args.map(mediaToolPath), { maxBuffer: 1024 * 1024 * 8 });
  return { stdout: result.stdout, stderr: result.stderr };
}

export async function getMediaDurationMs(filePath: string, tools?: MediaTools) {
  const result = await runFfprobe(["-v", "error", "-show_entries", "format=duration", "-of", "json", filePath], tools);
  const parsed = JSON.parse(result.stdout) as { format?: { duration?: string } };
  const durationMs = Number(parsed.format?.duration ?? 0) * 1000;
  return Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
}

export async function getMediaStreamStartMs(
  filePath: string,
  codecType: "audio" | "video" = "audio",
  tools?: MediaTools
) {
  const result = await runFfprobe(
    ["-v", "error", "-show_entries", "stream=codec_type,start_time", "-of", "json", filePath],
    tools
  );
  const parsed = JSON.parse(result.stdout) as {
    streams?: Array<{ codec_type?: string; start_time?: string }>;
  };
  const startSeconds = Number(parsed.streams?.find((stream) => stream.codec_type === codecType)?.start_time ?? 0);
  return Number.isFinite(startSeconds) ? Math.max(0, Math.round(startSeconds * 1000)) : 0;
}

export async function validatePlayableMedia(
  filePath: string,
  tools?: MediaTools,
  requirements: MediaValidationRequirements = {}
) {
  const result = await runFfprobe(
    ["-v", "error", "-show_entries", "format=duration,size", "-show_streams", "-of", "json", filePath],
    tools
  );
  const parsed = JSON.parse(result.stdout) as {
    streams?: Array<{ codec_type?: string }>;
    format?: { duration?: string; size?: string };
  };
  const duration = Number(parsed.format?.duration ?? 0);
  const size = Number(parsed.format?.size ?? 0);
  const hasStreams = Boolean(parsed.streams?.length);
  const hasVideo = Boolean(parsed.streams?.some((stream) => stream.codec_type === "video"));
  const hasAudio = Boolean(parsed.streams?.some((stream) => stream.codec_type === "audio"));
  const hasMedia = (Number.isFinite(duration) && duration > 0) || (hasStreams && Number.isFinite(size) && size > 0);
  if (!hasMedia || (requirements.video && !hasVideo) || (requirements.audio && !hasAudio)) return false;
  if (!requirements.decode) return true;

  const maps = [requirements.video ? ["-map", "0:v:0"] : [], requirements.audio ? ["-map", "0:a:0"] : []].flat();
  try {
    await runFfmpeg(["-v", "error", "-i", filePath, ...maps, "-t", "3", "-f", "null", "-"], tools, requirements.signal);
    return true;
  } catch {
    requirements.signal?.throwIfAborted();
    return false;
  }
}
