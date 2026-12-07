import type { DiagnosticsBundleRequest, DiagnosticsBundleResult } from "./hardware-test";

export type { DiagnosticsBundleRequest, DiagnosticsBundleResult };

export interface LiveLogInfo {
  folderPath: string;
  filePath: string;
  runId?: string;
  fallback?: boolean;
  droppedEntries?: number;
  loggingWarning?: string;
}

export interface RuntimeLogEntry {
  level: "info" | "warning" | "error" | "debug";
  source: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface StorageStatus {
  availableBytes?: number;
  message: "Storage check ready" | "Storage check unavailable";
}

export interface RecordingDriveCheck {
  folder: string;
  checkedAt: string;
  testedBytes: number;
  durationMs: number;
  writeBytesPerSecond: number;
  availableBytes: number;
}

export function recordingCaptureBytesPerSecond(cameraCount: number, microphoneCount: number, quality?: "balanced" | "high") {
  return (Math.max(1, cameraCount) * (quality === "balanced" ? 8_000_000 : 16_000_000) + microphoneCount * 48000 * 24) / 8;
}

export interface RecordingStorageAssessment {
  ready: boolean;
  recommendedBytes: number;
  caution?: string;
  availableBytes?: number;
  estimatedMinutes: number;
  message: string;
}

export function assessRecordingStorage(input: {
  status?: StorageStatus;
  cameraCount: number;
  microphoneCount: number;
  estimatedMinutes: number;
  captureQuality?: "balanced" | "high";
}): RecordingStorageAssessment {
  const estimatedMinutes = Math.max(5, input.estimatedMinutes);
  const bitsPerCamera = input.captureQuality === "balanced" ? 8_000_000 : 16_000_000;
  const programBitsPerSecond = input.cameraCount === 0 ? bitsPerCamera : 0;
  const cameraBitsPerSecond = input.cameraCount * bitsPerCamera;
  const microphoneBitsPerSecond = input.microphoneCount * 48000 * 24;
  const captureBytes = ((programBitsPerSecond + cameraBitsPerSecond + microphoneBitsPerSecond) / 8) * estimatedMinutes * 60;
  const recommendedBytes = Math.max(120 * 1024 ** 3, Math.ceil(captureBytes * 3 + 2 * 1024 ** 3));
  const availableBytes = input.status?.availableBytes;
  const ready = availableBytes !== undefined && availableBytes > 0;
  const recommendedGb = Math.ceil(recommendedBytes / 1024 ** 3);
  const freeSpace = ready && availableBytes < 1024 ** 3 ? "Less than 1 GB free" : `${Math.floor((availableBytes ?? 0) / 1024 ** 3)} GB free`;
  const caution = ready && availableBytes < recommendedBytes
    ? `${freeSpace}. Studio recommends ${recommendedGb} GB for this ${estimatedMinutes}-minute episode.`
    : undefined;

  return {
    ready,
    recommendedBytes,
    caution,
    availableBytes,
    estimatedMinutes,
    message: availableBytes === undefined
      ? "Storage could not be verified. Check the recording drive before starting."
      : ready
        ? caution ?? `${freeSpace} · storage ready for recording`
        : "The recording drive is full. Free space or choose another recording drive."
  };
}
