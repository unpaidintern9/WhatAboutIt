import { prepareEpisodeReviewProxies } from "./review-proxy-store";
import { waitForMediaBudget } from "./media-work-scheduler";
import { classifyCollaborationAsset } from "./collaboration-asset-index";
import { cloudAssetPath, isVersionedCloudPath, organizedCloudObjectPath } from "../shared/cloud-assets";
import { app, net, safeStorage } from "electron";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { EpisodeMetadata } from "../shared/types";
import type {
  CloudEpisodeManifest,
  CloudEpisodeSummary,
  CollaborationPresenceMode,
  CollaborationPersonId,
  CollaborationPresenceSnapshot,
  CollaborationRemoteState
} from "../shared/collaboration-presence";
import { collaborationPeople } from "../shared/collaboration-presence";
import type { CollaborationSyncResult, CollaborationTransferProgress, CollaborationUploadSelection } from "../shared/collaboration";
import { isProjectCollaborationAsset, shouldIncludeCollaborationAsset, transferableCollaborationAssets } from "../shared/collaboration";
import { getEpisodesRoot } from "./config-service";
import { requestCollaborationWithRetry, uploadCollaborationAsset } from "./collaboration-asset-upload";
import { getUploadCheckpoint, setUploadCheckpoint, prepareUploadObjectPath, clearPreparedUploadPaths } from "./collaboration-upload-journal";
import { recordCollaborationDownloadComplete, recordCollaborationUploadComplete, refreshCollaborationAssets } from "./collaboration-store";
import { logger } from "./logger";
import { runBoundedTasks } from "./bounded-task-pool";
import { prepareCollaborationUploadSources } from "./collaboration-upload-snapshot";
import { createUploadProgressReporter } from "./collaboration-upload-progress";

type RemoteConfig = {
  apiUrl?: string;
  accessKey?: string;
  personId: CollaborationPersonId;
};

type StoredRemoteConfig = Omit<RemoteConfig, "accessKey"> & {
  accessKey?: string;
  accessKeyEncrypted?: string;
};

export type CollaborationRemoteConfigSummary = {
  apiUrl?: string;
  personId: CollaborationPersonId;
  accessKeyConfigured: boolean;
};

type CloudDownloadResult = {
  episode: EpisodeMetadata;
  sync: CollaborationSyncResult;
};

export type CollaborationTransferOptions = {
  operationId?: string;
  signal?: AbortSignal;
  onProgress?: (progress: CollaborationTransferProgress) => void | Promise<void>;
};

const API_REQUEST_TIMEOUT_MS = 120_000;
const DOWNLOAD_CONCURRENCY = 3;

const defaultConfig: RemoteConfig = { personId: "morgan-owner" };

function encryptionAvailable() {
  try {
    return Boolean(safeStorage?.isEncryptionAvailable?.());
  } catch {
    return false;
  }
}

function configPath() {
  return path.join(app.getPath("userData"), "collaboration-remote.json");
}

async function readConfig(): Promise<RemoteConfig> {
  try {
    const parsed = JSON.parse(await fs.readFile(configPath(), "utf8")) as Partial<StoredRemoteConfig>;
    const personId: CollaborationPersonId = parsed.personId === "susan-editor" ? "susan-editor" : "morgan-owner";
    let accessKey = parsed.accessKey?.trim() || undefined;
    if (parsed.accessKeyEncrypted && encryptionAvailable()) {
      accessKey = safeStorage.decryptString(Buffer.from(parsed.accessKeyEncrypted, "base64")).trim() || undefined;
    }
    const config = { personId, apiUrl: parsed.apiUrl?.trim().replace(/\/$/, "") || undefined, accessKey };
    if (parsed.accessKey && encryptionAvailable()) await writeConfig(config);
    return config;
  } catch {
    return defaultConfig;
  }
}

async function writeConfig(config: RemoteConfig) {
  await fs.mkdir(path.dirname(configPath()), { recursive: true });
  const stored: StoredRemoteConfig = { personId: config.personId, apiUrl: config.apiUrl };
  if (config.accessKey) {
    if (encryptionAvailable()) stored.accessKeyEncrypted = safeStorage.encryptString(config.accessKey).toString("base64");
    else stored.accessKey = config.accessKey;
  }
  await fs.writeFile(configPath(), JSON.stringify(stored, null, 2), "utf8");
  return config;
}

export async function getCollaborationRemoteConfig() {
  const config = await readConfig();
  return { apiUrl: config.apiUrl, personId: config.personId, accessKeyConfigured: Boolean(config.accessKey) } satisfies CollaborationRemoteConfigSummary;
}

export async function setCollaborationRemoteConfig(input: { apiUrl?: string; accessKey?: string; personId?: CollaborationPersonId }) {
  const current = await readConfig();
  const personId: CollaborationPersonId = input.personId === "susan-editor" ? "susan-editor" : input.personId === "morgan-owner" ? "morgan-owner" : current.personId;
  const apiUrl = input.apiUrl === undefined ? current.apiUrl : input.apiUrl.trim().replace(/\/$/, "") || undefined;
  if (apiUrl && new URL(apiUrl).protocol !== "https:") throw new Error("Cloud collaboration requires an HTTPS service URL.");
  const accessKey = input.accessKey === undefined ? current.accessKey : input.accessKey.trim() || undefined;
  const saved = await writeConfig({ personId, apiUrl, accessKey });
  return { apiUrl: saved.apiUrl, personId: saved.personId, accessKeyConfigured: Boolean(saved.accessKey) } satisfies CollaborationRemoteConfigSummary;
}

export async function fetchCollaborationApi(pathname: string, init?: RequestInit): Promise<Response> {
  const config = await readConfig();
  if (!config.apiUrl) throw new Error("What About It collaboration service URL is not configured yet.");
  if (new URL(config.apiUrl).protocol !== "https:") throw new Error("Cloud collaboration is blocked until its service URL uses HTTPS.");
  const headers = new Headers(init?.headers);
  if (!headers.has("content-type") && init?.body) headers.set("content-type", "application/json");
  if (!headers.has("x-request-id")) headers.set("x-request-id", crypto.randomUUID());
  if (config.accessKey) headers.set("x-whataboutit-key", config.accessKey);
  const url = `${config.apiUrl}${pathname}`;
  const controller = new AbortController();
  const abortFromCaller = () => controller.abort(init?.signal?.reason ?? new DOMException("Transfer cancelled", "AbortError"));
  if (init?.signal?.aborted) abortFromCaller();
  else init?.signal?.addEventListener("abort", abortFromCaller, { once: true });
  const length = Number(headers.get("content-length") ?? 0);
  const deadline = Math.max(API_REQUEST_TIMEOUT_MS, Math.min(3 * 60 * 60 * 1000, length / 16_000 * 1000 + 30_000));
  const timeout = setTimeout(() => controller.abort(new DOMException("Cloud request timed out", "TimeoutError")), deadline);
  const request = { ...init, headers, signal: controller.signal, ...(init?.body instanceof ReadableStream ? { duplex: "half" as const } : {}) };
  try {
    if (init?.body instanceof ReadableStream) return await fetch(url, request);
    return await net.fetch(url, request);
  } catch (chromiumError) {
    if (controller.signal.aborted) throw controller.signal.reason;
    try {
      return await fetch(url, request);
    } catch (nodeError) {
      const chromiumMessage = chromiumError instanceof Error ? chromiumError.message : String(chromiumError);
      const nodeMessage = nodeError instanceof Error ? nodeError.message : String(nodeError);
      const host = new URL(config.apiUrl).host;
      const connection = net.isOnline() ? "Windows reports an internet connection" : "Windows reports that this computer is offline";
      throw new Error(`Could not reach ${host}. ${connection}. Chromium: ${chromiumMessage}. Node: ${nodeMessage}.`, { cause: nodeError });
    }
  } finally {
    clearTimeout(timeout);
    init?.signal?.removeEventListener("abort", abortFromCaller);
  }
}

const apiFetch = fetchCollaborationApi;

async function requestJson<T>(pathname: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(pathname, init);
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) {
    const error = new Error(body.error || `Collaboration request failed (${response.status}).`) as Error & { status?: number; payload?: unknown };
    error.status = response.status;
    error.payload = body;
    throw error;
  }
  return body;
}

async function requestRemote<T>(episodeId: string, suffix: string, init?: RequestInit): Promise<T> {
  return requestJson<T>(`/episodes/${encodeURIComponent(episodeId)}${suffix}`, init);
}

function snapshotFromState(episodeId: string, personId: CollaborationPersonId, state: CollaborationRemoteState): CollaborationPresenceSnapshot {
  const self = collaborationPeople[personId];
  const now = Date.now();
  const people: CollaborationPresenceSnapshot["people"] = (Object.values(collaborationPeople) as Array<(typeof collaborationPeople)[CollaborationPersonId]>).map((person) => {
    const entry = state.presence?.[person.memberId];
    const mode: CollaborationPresenceMode = entry && entry.expiresAt > now ? entry.mode : "offline";
    return { ...person, mode, lastSeenAt: entry?.lastSeenAt };
  });
  return {
    configured: true,
    connected: true,
    episodeId,
    self,
    activeEditor: state.activeEditor,
    people,
    canEdit: !state.activeEditor || state.activeEditor.memberId === self.memberId
  };
}

export async function getCollaborationPresence(episodeId: string): Promise<CollaborationPresenceSnapshot> {
  const config = await readConfig();
  const self = collaborationPeople[config.personId];
  if (!config.apiUrl) {
    return {
      configured: false,
      connected: false,
      episodeId,
      self,
      activeEditor: null,
      people: Object.values(collaborationPeople).map((person) => ({ ...person, mode: "offline" })),
      canEdit: true,
      error: "Collaboration service is not configured yet."
    };
  }
  try {
    const state = await requestRemote<CollaborationRemoteState>(episodeId, "/state");
    return snapshotFromState(episodeId, config.personId, state);
  } catch (error) {
    return {
      configured: true,
      connected: false,
      episodeId,
      self,
      activeEditor: null,
      people: Object.values(collaborationPeople).map((person) => ({ ...person, mode: "offline" })),
      canEdit: false,
      error: error instanceof Error ? error.message : "Collaboration service unavailable."
    };
  }
}

export async function sendCollaborationPresence(episodeId: string, mode: "viewing" | "editing") {
  const config = await readConfig();
  const self = collaborationPeople[config.personId];
  const result = await requestRemote<{ state: CollaborationRemoteState }>(episodeId, "/presence", {
    method: "POST",
    body: JSON.stringify({ ...self, mode })
  });
  return snapshotFromState(episodeId, config.personId, result.state);
}

export async function acquireCollaborationEditorLease(episodeId: string) {
  const config = await readConfig();
  const self = collaborationPeople[config.personId];
  try {
    const result = await requestRemote<{ state: CollaborationRemoteState }>(episodeId, "/lock", {
      method: "POST",
      body: JSON.stringify(self)
    });
    return snapshotFromState(episodeId, config.personId, result.state);
  } catch (error) {
    const payload = (error as Error & { payload?: { state?: CollaborationRemoteState } }).payload;
    if (payload?.state) return snapshotFromState(episodeId, config.personId, payload.state);
    throw error;
  }
}

export async function heartbeatCollaborationEditorLease(episodeId: string) {
  const config = await readConfig();
  const self = collaborationPeople[config.personId];
  const result = await requestRemote<{ state: CollaborationRemoteState }>(episodeId, "/lock/heartbeat", {
    method: "POST",
    body: JSON.stringify(self)
  });
  return snapshotFromState(episodeId, config.personId, result.state);
}

export async function releaseCollaborationEditorLease(episodeId: string) {
  const config = await readConfig();
  const self = collaborationPeople[config.personId];
  const result = await requestRemote<{ state: CollaborationRemoteState }>(episodeId, `/lock?memberId=${encodeURIComponent(self.memberId)}`, { method: "DELETE" });
  return snapshotFromState(episodeId, config.personId, result.state);
}

export async function leaveCollaborationPresence(episodeId: string) {
  const config = await readConfig();
  const self = collaborationPeople[config.personId];
  try {
    const result = await requestRemote<{ state: CollaborationRemoteState }>(episodeId, `/presence?memberId=${encodeURIComponent(self.memberId)}`, { method: "DELETE" });
    return snapshotFromState(episodeId, config.personId, result.state);
  } catch {
    return getCollaborationPresence(episodeId);
  }
}

export async function listCloudEpisodes(): Promise<CloudEpisodeSummary[]> {
  const config = await readConfig();
  if (!config.apiUrl) return [];
  const result = await requestJson<{ episodes: CloudEpisodeSummary[] }>("/episodes");
  return Array.isArray(result.episodes) ? result.episodes : [];
}

export async function getCloudEpisodeMedia(episodeId: string): Promise<import("../shared/collaboration").CloudEpisodeMedia> {
  const manifest = await requestRemote<CloudEpisodeManifest>(episodeId, "/manifest");
  if (manifest.episode.id !== episodeId || !Array.isArray(manifest.assets)) throw new Error("Invalid episode manifest.");
  return classifyCloudMedia(manifest);
}

function classifyCloudMedia(manifest: CloudEpisodeManifest): import("../shared/collaboration").CloudEpisodeMedia {
  if (manifest.assets.some(asset => ["program-video","original-video","original-audio"].includes(asset.kind) && asset.bytes !== 0)) return "originals";
  if (manifest.assets.some(asset => asset.kind === "proxy-video" && asset.bytes !== 0)) return "review-copy";
  return "project-only";
}

function contentType(relativePath: string) {
  const extension = path.extname(relativePath).toLowerCase();
  if (extension === ".json") return "application/json";
  if (extension === ".mp4" || extension === ".m4v") return "video/mp4";
  if (extension === ".webm") return "video/webm";
  if (extension === ".mov") return "video/quicktime";
  if (extension === ".flac") return "audio/flac";
  if (extension === ".wav") return "audio/wav";
  if (extension === ".m4a") return "audio/mp4";
  if (extension === ".mp3") return "audio/mpeg";
  if (extension === ".vtt") return "text/vtt";
  if (extension === ".srt" || extension === ".txt") return "text/plain";
  return "application/octet-stream";
}

async function sha256(filePath: string) {
  const hash = crypto.createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

function safeLocalAssetPath(episodeFolder: string, relativePath: string) {
  const normalized = relativePath.replaceAll("\\", "/");
  if (!normalized || normalized.startsWith("/") || normalized.split("/").some((part) => part === "..")) throw new Error("Cloud episode contains an unsafe asset path.");
  const resolvedRoot = path.resolve(episodeFolder);
  const resolved = path.resolve(episodeFolder, ...normalized.split("/"));
  if (resolved !== resolvedRoot && !resolved.startsWith(`${resolvedRoot}${path.sep}`)) throw new Error("Cloud episode asset escaped its episode folder.");
  return resolved;
}

async function remoteAssetMatches(episodeId: string, relativePath: string, contentHash?: string, cloudPath?: string) {
  if (!contentHash) return false;
  const response = await requestCollaborationWithRetry(
    `check ${relativePath}`,
    () => apiFetch(cloudAssetPath(episodeId, { relativePath, cloudPath }), { method: "HEAD" }),
    {
      onRetry: (event) => logger.warning("CollaborationUpload", "Retrying a temporary cloud preflight failure.", { episodeId, relativePath, ...event })
    }
  );
  if (response.status === 404) return false;
  if (!response.ok) throw new Error(`Could not check cloud asset ${relativePath} (${response.status}).`);
  return response.headers.get("x-content-sha256") === contentHash && response.headers.get("x-content-verified") === "true";
}

async function mapWithConcurrency<T, R>(items: T[], concurrency: number, task: (item: T) => Promise<R>) {
  const results = new Array<R>(items.length);
  const errors: unknown[] = [];
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      try {
        results[index] = await task(items[index]);
      } catch (error) {
        errors.push(error);
      }
    }
  });
  await Promise.all(workers);
  if (errors.length > 0) throw errors[0];
  return results;
}

export async function uploadEpisodeToCloud(
  episode: EpisodeMetadata,
  selection: CollaborationUploadSelection = "full-backup",
  options: CollaborationTransferOptions & { expectedRevision?: { revisionId?: string; uploadedAt?: string } } = {}
): Promise<{ manifest: CloudEpisodeManifest; result: CollaborationSyncResult }> {
  const operationId = options.operationId ?? crypto.randomUUID();
  let latest: CollaborationTransferProgress = { operationId, episodeId: episode.id, direction: "upload", phase: "preparing", completedAssets: 0, totalAssets: 0, transferredBytes: 0, totalBytes: 0, message: "Preparing upload." };
  const reporter = createUploadProgressReporter({
    selection,
    send: async (body) => {
      if (selection === "project-only") return;
      const response = await apiFetch(`/episodes/${encodeURIComponent(episode.id)}/upload-status`, { method: "PUT", body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error("Cloud progress is unavailable.");
      await response.body?.cancel();
    },
    onUnavailable: () => logger.warning("CollaborationUpload", "Cloud progress could not be updated; the media transfer continues.", { episodeId: episode.id, operationId })
  });
  try {
    return await uploadEpisodeFiles(episode, selection, { ...options, operationId, reporter, onProgress: async (progress) => {
      latest = progress;
      reporter.update(progress);
      await options.onProgress?.(progress);
    } });
  } catch (error) {
    latest = { ...latest, phase: options.signal?.aborted ? "cancelled" : "error", message: options.signal?.aborted ? "Upload cancelled. Completed parts are retained for resume." : error instanceof Error ? error.message : "Upload failed." };
    reporter.update(latest);
    await options.onProgress?.(latest);
    throw error;
  } finally {
    await reporter.close();
  }
}

async function uploadEpisodeFiles(
  episode: EpisodeMetadata,
  selection: CollaborationUploadSelection,
  options: CollaborationTransferOptions & { expectedRevision?: { revisionId?: string; uploadedAt?: string }; reporter: ReturnType<typeof createUploadProgressReporter> }
): Promise<{ manifest: CloudEpisodeManifest; result: CollaborationSyncResult }> {
  const config = await readConfig();
  if (!config.apiUrl) throw new Error("Connect the What About It collaboration service before uploading.");
  const operationId = options.operationId ?? crypto.randomUUID();
  await options.onProgress?.({ operationId, episodeId: episode.id, direction: "upload", phase: "preparing", completedAssets: 0, totalAssets: 0, transferredBytes: 0, totalBytes: 0, message: selection === "project-only" ? "Indexing changed project files." : "Indexing selected episode files." });
  let existingAssets = [] as CloudEpisodeManifest["assets"];
  const existingResponse = await requestCollaborationWithRetry(
    "read cloud episode manifest",
    () => apiFetch(`/episodes/${encodeURIComponent(episode.id)}/manifest`, { cache: "no-store", signal: options.signal }),
    {
      signal: options.signal,
      onRetry: (event) => { options.reporter.event("retry", event.operation, undefined, event.attempt); return logger.warning("CollaborationUpload", "Retrying a temporary cloud manifest read failure.", { episodeId: episode.id, ...event }); }
    }
  );
  let existingEtag: string | undefined;
  let existingRevisionId: string | undefined;
  if (existingResponse.ok) {
    const existing = (await existingResponse.json()) as CloudEpisodeManifest;
    const expected = options.expectedRevision;
    if (expected && (existing.revisionId ? existing.revisionId !== expected.revisionId : existing.uploadedAt > (expected.uploadedAt ?? ""))) {
      throw new Error("Newer project changes are available from Cloudflare. Reopen this episode to apply them before syncing.");
    }
    existingAssets = Array.isArray(existing.assets) ? existing.assets : [];
    existingEtag = existingResponse.headers.get("etag") ?? undefined;
    if (!existingEtag) throw new Error("Cloudflare did not return the current episode revision tag. Retry after checking the cloud connection.");
    existingRevisionId = existing.revisionId;
  } else if (existingResponse.status !== 404) {
    throw new Error(`Could not read the existing cloud episode manifest (${existingResponse.status}).`);
  }
  if (selection !== "project-only") {
    await waitForMediaBudget(options.signal);
    await prepareEpisodeReviewProxies(episode.folderPath, options.signal, async (message) => {
      await options.onProgress?.({ operationId, episodeId: episode.id, direction: "upload", phase: "preparing", completedAssets: 0, totalAssets: 0, transferredBytes: 0, totalBytes: 0, message });
    });
  }
  const workspace = await refreshCollaborationAssets(episode.folderPath, episode.id, episode.title, selection);
  if (selection === "full-backup" && workspace.assets.some(asset => asset.kind === "proxy-video") && !workspace.assets.some(asset => asset.localOriginal)) throw new Error("This episode folder contains review copies only. Open the original recorded episode folder to back up its camera and microphone files.");
  const hasProgramProxy = workspace.assets.some((asset) => asset.relativePath.endsWith("/program-review.mp4"));
  const selectedWorkspaceAssets = workspace.assets.filter((asset) => shouldIncludeCollaborationAsset(asset.kind, selection) && !(selection === "project-and-proxies" && hasProgramProxy && asset.kind === "program-video"));
  const priority = (kind: string) => isProjectCollaborationAsset(kind as import("../shared/collaboration").CollaborationAssetKind) ? 0 : kind === "proxy-video" ? 1 : 2;
  selectedWorkspaceAssets.sort((a, b) => priority(a.kind) - priority(b.kind));
  const snapshotFolder = await fs.mkdtemp(path.join(app.getPath("temp"), "whataboutit-cloud-upload-"));
  try {
  const uploadSources = await prepareCollaborationUploadSources(episode.folderPath, selectedWorkspaceAssets, snapshotFolder);
  const folder = `${new Date().toISOString().slice(0, 19).replace("T", "_").replaceAll(":", "-")}Z_${operationId.slice(0, 8)}`;
  const selectedAssets = await Promise.all(uploadSources.map(async (source) => {
    const asset = source.asset;
    const previous = existingAssets.find((entry) => entry.relativePath === asset.relativePath && entry.contentHash === asset.contentHash);
    const previousVerified = previous?.cloudPath && (isVersionedCloudPath(previous.cloudPath) || await remoteAssetMatches(episode.id, asset.relativePath, asset.contentHash, previous.cloudPath));
    const checkpoint = await getUploadCheckpoint(episode.id, asset.relativePath);
    const resumePath = checkpoint?.contentHash === asset.contentHash && checkpoint?.pathname
      ? decodeURIComponent(checkpoint.pathname.split("/assets/")[1] ?? "") : undefined;
    const proposedPath = resumePath && isVersionedCloudPath(resumePath) && !resumePath.split("/").includes("..")
      ? resumePath : organizedCloudObjectPath(asset.relativePath, folder);
    const objectPath = await prepareUploadObjectPath(episode.id, asset.relativePath, asset.contentHash ?? "", proposedPath);
    return { ...asset, cloudPath: previousVerified ? previous!.cloudPath! : `episodes/${episode.id}/${objectPath}` };
  }));
  const sourceById = new Map(uploadSources.map((source) => [source.asset.id, source.absolutePath]));
  const totalBytes = selectedAssets.reduce((total, asset) => total + (asset.bytes ?? 0), 0);
  let completedAssets = 0;
  let transferredBytes = 0;
  const assetProgress = new Map<string, number>();
  const report = (phase: CollaborationTransferProgress["phase"], message: string, relativePath?: string) => options.onProgress?.({
    operationId,
    episodeId: episode.id,
    direction: "upload",
    phase,
    relativePath,
    completedAssets,
    totalAssets: selectedAssets.length,
    transferredBytes,
    totalBytes,
    message
  });
  await report("preparing", "Checking local files and Cloudflare copies.");
  const assetResults = await mapWithConcurrency(selectedAssets, 2, async (asset) => {
    if (options.signal?.aborted) throw options.signal.reason;
    const absolutePath = sourceById.get(asset.id) ?? safeLocalAssetPath(episode.folderPath, asset.relativePath);
    if (await remoteAssetMatches(episode.id, asset.relativePath, asset.contentHash, asset.cloudPath)) {
      await setUploadCheckpoint(episode.id, asset.relativePath, undefined);
      completedAssets += 1;
      assetProgress.set(asset.id, asset.bytes ?? 0);
      transferredBytes = [...assetProgress.values()].reduce((total, value) => total + value, 0);
      options.reporter.event("reused", "Existing cloud copy passed verification.", asset.relativePath);
      await report("transferring", `Verified ${completedAssets} of ${selectedAssets.length} files.`, asset.relativePath);
      return { uploaded: 0, skipped: 1, bytes: 0 };
    }
    const bytes = asset.bytes ?? (await fs.stat(absolutePath)).size;
    await logger.info("CollaborationUpload", "Uploading episode asset.", { episodeId: episode.id, relativePath: asset.relativePath, bytes });
    try {
      await uploadCollaborationAsset({
        apiFetch,
        pathname: cloudAssetPath(episode.id, asset),
        absolutePath,
        bytes,
        contentType: contentType(asset.relativePath),
        contentHash: asset.contentHash,
        signal: options.signal,
        onProgress: async (assetBytes) => {
          assetProgress.set(asset.id, assetBytes);
          transferredBytes = Math.min(totalBytes, [...assetProgress.values()].reduce((total, value) => total + value, 0));
          await report("transferring", `Uploading ${asset.relativePath}`, asset.relativePath);
        },
        checkpoint: await getUploadCheckpoint(episode.id, asset.relativePath),
        onCheckpoint: (checkpoint) => setUploadCheckpoint(episode.id, asset.relativePath, checkpoint),
        onResume: (bytes) => options.reporter.event("resumed", `Resuming after ${bytes} bytes from saved part receipts.`, asset.relativePath),
        onVerificationProgress: (verifiedBytes) => {
          options.reporter.event("verification", `${verifiedBytes} of ${bytes} bytes checked.`, asset.relativePath);
          return report("verifying", `Verifying ${asset.relativePath}: ${verifiedBytes} of ${bytes} bytes checked.`, asset.relativePath);
        },
        onRetry: (event) => {
          options.reporter.event("retry", `${event.operation}${event.status ? ` (HTTP ${event.status})` : " (connection interrupted)"}`, asset.relativePath, event.attempt);
          return logger.warning("CollaborationUpload", "Retrying a temporary cloud upload failure.", {
          episodeId: episode.id,
          relativePath: asset.relativePath,
          ...event
          });
        }
      });
    } catch (error) {
      await logger.error("CollaborationUpload", "Episode asset upload failed.", {
        episodeId: episode.id,
        relativePath: asset.relativePath,
        bytes,
        error: String(error)
      });
      throw new Error(`Upload failed for ${asset.relativePath}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    await logger.info("CollaborationUpload", "Episode asset upload completed.", { episodeId: episode.id, relativePath: asset.relativePath, bytes });
    assetProgress.set(asset.id, bytes);
    transferredBytes = [...assetProgress.values()].reduce((total, value) => total + value, 0);
    completedAssets += 1;
    options.reporter.event("file-complete", "File upload and checksum verification completed.", asset.relativePath);
    await report("verifying", `Uploaded and verified ${completedAssets} of ${selectedAssets.length} files.`, asset.relativePath);
    return { uploaded: 1, skipped: 0, bytes };
  });
  const uploadedAssets = assetResults.reduce((total, result) => total + result.uploaded, 0);
  const skippedAssets = assetResults.reduce((total, result) => total + result.skipped, 0);
  const uploadedBytes = assetResults.reduce((total, result) => total + result.bytes, 0);

  const mergedByPath = new Map(
    existingAssets
      .filter((asset) => !shouldIncludeCollaborationAsset(asset.kind, selection) || (selection === "project-and-proxies" && hasProgramProxy && asset.kind === "program-video"))
      .map((asset) => [asset.relativePath, asset])
  );
  selectedAssets.forEach((asset) => mergedByPath.set(asset.relativePath, { ...asset, state: "synced" }));
  const manifest: CloudEpisodeManifest = {
    version: 1,
    uploadOperationId: operationId,
    uploadSelection: selection,
    revisionId: crypto.randomUUID(),
    parentRevisionId: existingRevisionId,
    episode: {
      id: episode.id,
      title: episode.title,
      guestName: episode.guestName,
      description: episode.description,
      status: episode.status,
      createdAt: episode.createdAt,
      updatedAt: new Date().toISOString()
    },
    collaborationStatus: workspace.status,
    uploadedAt: new Date().toISOString(),
    uploadedBy: collaborationPeople[config.personId].displayName,
    assets: [...mergedByPath.values()].sort((a, b) => a.relativePath.localeCompare(b.relativePath))
  };
  await report("committing", "Publishing the verified episode backup.");
  const manifestResponse = await requestCollaborationWithRetry(
    "save cloud episode manifest",
    () => apiFetch(`/episodes/${encodeURIComponent(episode.id)}/manifest`, {
      method: "PUT",
      body: JSON.stringify(manifest),
      headers: existingEtag ? { "if-match": existingEtag } : { "if-none-match": "*" }
    }),
    {
      onRetry: (event) => { options.reporter.event("retry", event.operation, undefined, event.attempt); return logger.warning("CollaborationUpload", "Retrying a temporary cloud manifest save failure.", { episodeId: episode.id, ...event }); }
    }
  );
  if (!manifestResponse.ok) {
    const body = (await manifestResponse.json().catch(() => ({}))) as { error?: string };
    if (manifestResponse.status === 412) throw new Error("The cloud episode changed while the upload was running. The verified files were kept. Reopen the episode to receive those changes, then retry to reuse the files already uploaded.");
    throw new Error(body.error || `Could not save the cloud episode manifest (${manifestResponse.status}).`);
  }
  await recordCollaborationUploadComplete(episode.folderPath, episode.id, episode.title, selectedAssets.map((asset) => asset.id), selection);
  await clearPreparedUploadPaths(episode.id).catch(error => logger.warning("CollaborationUpload", "Could not clear the completed upload path cache.", { episodeId: episode.id, error: String(error) }));
  await options.onProgress?.({ operationId, episodeId: episode.id, direction: "upload", phase: "complete", completedAssets, totalAssets: selectedAssets.length, transferredBytes, totalBytes, manifestRevisionId: manifest.revisionId, message: "Cloudflare upload is complete and verified." });

  let currentFilesWarning = "";
  if (selection !== "project-only") {
    try { await publishCurrentEpisodeFiles(episode.id, options.signal); }
    catch (error) {
      currentFilesWarning = " Your backup is verified; the simple Cloudflare file view can be resumed without uploading media again.";
      await logger.warning("CollaborationUpload", "Current-file view did not finish.", { episodeId: episode.id, error: String(error) });
    }
  }
  return {
    manifest,
    result: {
      episodeId: episode.id,
      uploadedAssets,
      skippedAssets,
      totalBytes: uploadedBytes,
      message: uploadedAssets > 0 ? `Uploaded ${uploadedAssets} changed episode files. ${skippedAssets} unchanged files stayed in Cloudflare.${currentFilesWarning}` : `Cloudflare already has the current episode files.${currentFilesWarning}`
    }
  };
  } finally {
    await fs.rm(snapshotFolder, { recursive: true, force: true });
  }
}

async function writeJsonAtomic(filePath: string, value: unknown) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify(value, null, 2), "utf8");
    await fs.rename(temporary, filePath);
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
  }
}

async function assertDownloadCapacity(folderPath: string, requiredBytes: number) {
  const stats = await fs.statfs(folderPath);
  const availableBytes = stats.bavail * stats.bsize;
  const reserveBytes = Math.max(512 * 1024 * 1024, Math.ceil(requiredBytes * 0.1));
  if (availableBytes < requiredBytes + reserveBytes) {
    throw new Error(`Not enough disk space for this episode. Free ${Math.ceil((requiredBytes + reserveBytes - availableBytes) / (1024 ** 3))} GB and retry.`);
  }
}

async function downloadVerifiedAsset(input: {
  episodeId: string;
  relativePath: string;
  destination: string;
  expectedBytes: number;
  expectedHash?: string;
  cloudPath?: string;
  signal?: AbortSignal;
  onBytes: (bytes: number) => void | Promise<void>;
}) {
  await fs.mkdir(path.dirname(input.destination), { recursive: true });
  const partial = `${input.destination}.cloud-download.partial`;
  let offset = 0;
  try {
    const stat = await fs.stat(partial);
    if (stat.isFile() && stat.size < input.expectedBytes) offset = stat.size;
    else if (stat.size === input.expectedBytes) offset = stat.size;
    else await fs.rm(partial, { force: true });
  } catch {
    // A fresh download has no checkpoint yet.
  }
  await input.onBytes(offset);
  for (let streamAttempt = 1; offset < input.expectedBytes && streamAttempt <= 4; streamAttempt += 1) {
    try {
      const response = await requestCollaborationWithRetry(
        `download ${input.relativePath}`,
        () => apiFetch(cloudAssetPath(input.episodeId, input), {
          headers: offset > 0 ? { range: `bytes=${offset}-` } : undefined,
          signal: input.signal
        }),
        { signal: input.signal }
      );
      if (!response.ok) throw new Error(`Could not download ${input.relativePath} (${response.status}).`);
      if (offset > 0 && response.status !== 206) {
        offset = 0;
        await fs.rm(partial, { force: true });
      }
      if (!response.body) throw new Error("Cloudflare returned an empty file response.");
      let received = offset;
      const counter = new Transform({
        transform(chunk, _encoding, callback) {
          received += chunk.length;
          void Promise.resolve(input.onBytes(received)).then(() => callback(null, chunk), callback);
        }
      });
      await pipeline(Readable.fromWeb(response.body as never), counter, createWriteStream(partial, { flags: offset > 0 ? "a" : "w" }), { signal: input.signal });
      offset = (await fs.stat(partial)).size;
    } catch (error) {
      if (input.signal?.aborted || streamAttempt === 4) throw error;
      offset = await fs.stat(partial).then((stat) => stat.size, () => 0);
      await logger.warning("CollaborationDownload", "Resuming an interrupted cloud download.", { relativePath: input.relativePath, streamAttempt, offset, error: String(error) });
    }
  }
  const complete = await fs.stat(partial);
  if (complete.size !== input.expectedBytes) throw new Error(`Download for ${input.relativePath} is incomplete (${complete.size}/${input.expectedBytes} bytes).`);
  const downloadedHash = await sha256(partial);
  if (input.expectedHash && downloadedHash !== input.expectedHash) {
    await fs.rm(partial, { force: true });
    throw new Error(`Cloudflare checksum failed for ${input.relativePath}. The invalid copy was removed; retry is safe.`);
  }
  return { partial, downloadedHash };
}

export async function downloadCloudEpisode(episodeId: string, options: CollaborationTransferOptions & { reviewOnly?: boolean } = {}): Promise<CloudDownloadResult> {
  const manifest = await requestRemote<CloudEpisodeManifest>(episodeId, "/manifest");
  if (manifest.episode.id !== episodeId) throw new Error("Cloud episode manifest does not match the requested episode.");
  // Sync markers describe this computer's transfer state. Older manifests may
  // contain them, but they are never episode content and can change after a
  // manifest is published, so downloading them would create false checksum failures.
  const proxyAssets = manifest.assets.filter((asset) => asset.relativePath.startsWith("Session/Proxies/") && /-review\.(mp4|m4a)$/.test(asset.relativePath));
  const streamingReview = Boolean(options.reviewOnly && proxyAssets.some((asset) => asset.relativePath.endsWith("program-review.mp4")));
  const downloadableAssets = transferableCollaborationAssets(manifest.assets).filter((asset) => !streamingReview || isProjectCollaborationAsset(asset.kind));
  const episodeFolder = path.join(getEpisodesRoot(), episodeId);
  await fs.mkdir(episodeFolder, { recursive: true });
  const operationId = options.operationId ?? crypto.randomUUID();
  const totalBytes = downloadableAssets.reduce((total, asset) => total + (asset.bytes ?? 0), 0);
  await assertDownloadCapacity(episodeFolder, totalBytes);
  const safetyStamp = new Date().toISOString().replaceAll(":", "-");
  let completedAssets = 0;
  const assetProgress = new Map<string, number>();
  const report = (phase: CollaborationTransferProgress["phase"], message: string, relativePath?: string) => options.onProgress?.({
    operationId,
    episodeId,
    direction: "download",
    phase,
    relativePath,
    completedAssets,
    totalAssets: downloadableAssets.length,
    transferredBytes: [...assetProgress.values()].reduce((total, bytes) => total + bytes, 0),
    totalBytes,
    message
  });
  await report("preparing", "Checking disk space and existing episode files.");

  const assetResults = await runBoundedTasks(downloadableAssets, DOWNLOAD_CONCURRENCY, async (asset) => {
    if (options.signal?.aborted) throw options.signal.reason;
    const destination = safeLocalAssetPath(episodeFolder, asset.relativePath);
    let exists: boolean;
    let matches = false;
    try {
      const stat = await fs.stat(destination);
      exists = stat.isFile();
      if (exists && asset.contentHash && stat.size === asset.bytes) matches = (await sha256(destination)) === asset.contentHash;
    } catch {
      exists = false;
    }
    if (matches) {
      completedAssets += 1;
      assetProgress.set(asset.id, asset.bytes ?? 0);
      await report("verifying", `Verified ${completedAssets} of ${downloadableAssets.length} files.`, asset.relativePath);
      return { downloaded: 0, skipped: 1, bytes: 0 };
    }
    if (exists && (asset.localOriginal || classifyCollaborationAsset(asset.relativePath).localOriginal)) {
      // Never overwrite a local original with a cloud copy. The local recording
      // remains the safety source of truth on the machine that recorded it.
      completedAssets += 1;
      assetProgress.set(asset.id, asset.bytes ?? 0);
      await report("verifying", `Protected local original ${asset.relativePath}.`, asset.relativePath);
      return { downloaded: 0, skipped: 1, bytes: 0 };
    }
    const verified = await downloadVerifiedAsset({
      episodeId,
      relativePath: asset.relativePath,
      destination,
      expectedBytes: asset.bytes ?? 0,
      expectedHash: asset.contentHash,
      cloudPath: asset.cloudPath,
      signal: options.signal,
      onBytes: async (bytes) => {
        assetProgress.set(asset.id, bytes);
        await report("transferring", `Downloading ${asset.relativePath}`, asset.relativePath);
      }
    });
    if (exists) {
      const backup = path.join(episodeFolder, "Backup", "CloudSyncSafety", safetyStamp, ...asset.relativePath.split("/"));
      await fs.mkdir(path.dirname(backup), { recursive: true });
      await fs.copyFile(destination, backup);
    }
    await fs.rename(verified.partial, destination);
    completedAssets += 1;
    await report("verifying", `Downloaded and verified ${completedAssets} of ${downloadableAssets.length} files.`, asset.relativePath);
    return { downloaded: 1, skipped: 0, bytes: asset.bytes ?? 0 };
  });
  const downloadedAssets = assetResults.reduce((total, result) => total + result.downloaded, 0);
  const skippedAssets = assetResults.reduce((total, result) => total + result.skipped, 0);
  const downloadedBytes = assetResults.reduce((total, result) => total + result.bytes, 0);

  if (streamingReview) await writeJsonAtomic(path.join(episodeFolder, "Session", "cloud-review.json"), { episodeId, revisionId: manifest.revisionId, assets: proxyAssets });
  const metadataPath = path.join(episodeFolder, "metadata.json");
  let episode: EpisodeMetadata;
  try {
    episode = JSON.parse(await fs.readFile(metadataPath, "utf8")) as EpisodeMetadata;
  } catch {
    const now = new Date().toISOString();
    episode = {
      id: manifest.episode.id,
      title: manifest.episode.title,
      guestName: manifest.episode.guestName,
      description: manifest.episode.description,
      status: manifest.episode.status as EpisodeMetadata["status"],
      createdAt: manifest.episode.createdAt || now,
      updatedAt: manifest.episode.updatedAt || now,
      folderPath: episodeFolder,
      phase: "phase-1-shell"
    };
    await writeJsonAtomic(metadataPath, episode);
  }
  episode = { ...episode, folderPath: episodeFolder };
  await writeJsonAtomic(metadataPath, episode);
  await report("committing", "Committing the verified episode download.");
  await writeJsonAtomic(path.join(episodeFolder, "Session", "cloud-download-complete.json"), {
    version: 1,
    episodeId,
    revisionId: manifest.revisionId,
    assetCount: downloadableAssets.length,
    completedAt: new Date().toISOString()
  });
  await recordCollaborationDownloadComplete(episodeFolder, episode.id, episode.title, downloadableAssets);
  await report("complete", streamingReview ? "Project ready. Smaller review media streams securely from Cloudflare." : "Cloudflare download is complete and verified.");

  return {
    episode,
    sync: {
      episodeId,
      downloadedAssets,
      downloadMedia: classifyCloudMedia(manifest),
      streamingReview,
      skippedAssets,
      totalBytes: downloadedBytes,
      message: downloadedAssets > 0 ? `Downloaded ${downloadedAssets} changed cloud files. ${skippedAssets} local files were already current or protected.` : "This episode is already current on this computer."
    }
  };
}


export async function publishCurrentEpisodeFiles(episodeId: string, signal?: AbortSignal) {
  const route = `/episodes/${encodeURIComponent(episodeId)}/current-files`;
  const plan = await apiFetch(route, { cache: "no-store", signal });
  if (!plan.ok) throw new Error("Could not read the current episode file list.");
  const summary = await plan.json() as import("../shared/collaboration").CloudEpisodeFiles;
  if (summary.currentFilesReady) return;
  await mapWithConcurrency(summary.files, 3, async file => {
    const response = await requestCollaborationWithRetry("publish readable cloud file", () => apiFetch(route + "?relativePath=" + encodeURIComponent(file.relativePath), { method: "POST", signal }), { signal });
    if (!response.ok) throw new Error("Could not finish the simple Cloudflare file view. The verified backup was kept.");
  });
  const complete = await requestCollaborationWithRetry("finish current cloud file list", () => apiFetch(route, { method: "POST", signal }), { signal });
  if (!complete.ok) throw new Error("The current cloud file list is not ready yet. The verified backup was kept.");
}
