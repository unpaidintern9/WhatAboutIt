import { installStudioAiIpc, registerStudioAiWindow, rememberStudioAiReview } from "./studio-ai-service";
import { withEpisodeLibraryStatus } from "./episode-library-status";
import { claimStudioInstance } from "./single-instance";
import { cancelAllReviewProxyWork } from "./review-proxy-store";
import { fetchCollaborationApi } from "./collaboration-remote-service";
import { mediaWorkStatus, setCapturePriority, withRecordingFinalization } from "./media-work-scheduler";
import { deleteLocalEpisode } from "./episode-delete-store";
import { checkRecordingDrive } from "./recording-drive-check";
import { prepareReviewAudio, cancelPreparedReviewAudio, cancelReviewAudioWork } from "./review-audio-store";
import { app, BrowserWindow, dialog, ipcMain, powerMonitor, powerSaveBlocker, session, shell, systemPreferences } from "electron";
import path from "node:path";
import fs from "node:fs/promises";
import crypto from "node:crypto";
import type { EpisodeMetadata, StudioSettings } from "../shared/types";
import { defaultRecordingPreferences } from "../shared/types";
import type { StudioLayoutProfileId, StudioPanelId, StudioWorkspaceState } from "../shared/studio-workspace";
import { defaultStudioWorkspaceState } from "../shared/studio-workspace";
import { defaultStudioConfiguration } from "../shared/config";
import { defaultDeviceDefaults, withDeviceDefaults } from "../shared/device-config";
import { defaultExportSettings } from "../shared/export";
import { configureEpisodesRoot, getAppDataRoot, getEpisodesRoot, getSettingsPath, getWorkspaceStatePath } from "./config-service";
import { logger, flushLogs, writeEmergencyLog, flushLogsOnExit, withLogContext } from "./logger";
import { registerRecordingContext, forgetRecordingContext, markRecordingActive, inRecordingContext, observeChunk, finishRecordingTelemetry, recordingTelemetryContexts } from "./recording-telemetry";
import { appendRecordingChunk, appendRecordingError, beginRecordingMedia, checkpointRecordingSession, createRecordingSession, finalizeRecordingMedia, listUnfinishedRecordingSessions, recoverRecordingSession, saveProgramRecording, saveRecordedTracks, writeRecordingState } from "./recording-session-store";
import { loadPodcastTools, savePodcastTools } from "./podcast-tools-store";
import { hasPendingTimelineSync, loadTimelineDraft, saveTimelineDraft } from "./timeline-store";
import { rateSavedSocialClip, listSavedSocialClips, renameSavedSocialClip, cancelExport, createExport, detectMediaTools, hasPendingExports, openExportFolder, renderTrackTreatmentPreview } from "./export-store";
import { runAutoEdit } from "./auto-edit-store";
import { createDiagnosticsBundle, getLiveLogInfo, getStorageStatus, openLiveLogs } from "./diagnostics-store";
import type { RuntimeLogEntry } from "../shared/diagnostics";
import { analyzeReviewMediaSync, cancelReviewArtwork, onReviewMediaUpdate, configureMediaPlaybackBaseUrl, importReviewMediaFile, loadReviewMedia, relinkImportedMediaFile, verifyImportedMediaIntegrity } from "./review-media-store";
import { cleanupEpisodeStorage, getEpisodeStorageSummary } from "./episode-maintenance-store";
import type { ReviewMediaImportSlot } from "../shared/review-media";
import { StudioWindowManager } from "./studio-window-manager";
import { startMediaPlaybackServer, type MediaPlaybackServer } from "./media-playback-server";
import { AppUpdateService } from "./app-update-service";
import { cancelLocalTranscription, getLocalTranscriptionStatus, hasActiveLocalTranscription, transcribeEpisodeLocally } from "./local-transcription-store";
import { RecordingPowerProtection } from "./recording-power-protection";
import { isStudioMediaPermission } from "../shared/media-permissions";
import { configureCollaboration, hasActiveCloudTransfers } from "./collaboration-integration";

app.setName("What About It Studio");
process.on("warning", (warning) => { void logger.warning("MainProcess", "Runtime warning.", { warning }); });
process.on("uncaughtExceptionMonitor", (error, origin) => {
  writeEmergencyLog({ level: "error", source: "MainProcess", message: "Fatal main-process exception.", details: { error, origin } });
});
app.on("web-contents-created", (_event, contents) => {
  contents.on("render-process-gone", (_event, details) => {
    void logger[details.reason === "clean-exit" ? "info" : "error"]("RendererProcess", "Renderer process exited.", { webContentsId: contents.id, ...details });
    void flushLogs();
  });
  contents.on("preload-error", (_event, preloadPath, error) => { void logger.error("RendererProcess", "Preload failed.", { webContentsId: contents.id, preloadPath, error }); });
  contents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
    if (isMainFrame) void logger.error("RendererProcess", "Main page failed to load.", { webContentsId: contents.id, code, description, url });
  });
});
app.on("child-process-gone", (_event, details) => { void logger[details.reason === "clean-exit" ? "info" : "error"]("ChildProcess", "Child process exited.", { ...details }); });
// Persist the bounded recent ring without intercepting Electron's quit/update lifecycle.
app.on("will-quit", () => { flushLogsOnExit(); });

const appDataRoot = getAppDataRoot();
const settingsPath = getSettingsPath();
const workspaceStatePath = getWorkspaceStatePath();
let studioWindowManager: StudioWindowManager;
let mediaPlaybackServer: MediaPlaybackServer | undefined;
let appUpdateService: AppUpdateService;
const activeMediaImports = new Map<string, AbortController>();
const closeProtectedWebContents = new Set<number>();
let deletingEpisode = false;
let episodeWork = 0;
async function withEpisodeWork<T>(operation: () => Promise<T>): Promise<T> {
  if (deletingEpisode) throw new Error("Wait for episode deletion to finish.");
  episodeWork++;
  try { return await operation(); } finally { episodeWork--; }
}
const recordingPowerProtection = new RecordingPowerProtection(powerSaveBlocker);

function createWindow() {
  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 980,
    minHeight: 720,
    title: "What About It Studio",
    backgroundColor: "#190b18",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });
  registerStudioAiWindow(mainWindow.webContents);
  const webContentsId = mainWindow.webContents.id;
  const protectVisibleStudio = (active: boolean) => {
    recordingPowerProtection.setActive(webContentsId, active, "studio");
    void logger.info("PowerProtection", "Studio display wake protection changed.", { webContentsId, active });
  };
  protectVisibleStudio(true);
  mainWindow.on("show", () => protectVisibleStudio(true));
  mainWindow.on("restore", () => protectVisibleStudio(true));
  mainWindow.on("hide", () => protectVisibleStudio(false));
  mainWindow.on("minimize", () => protectVisibleStudio(false));

  mainWindow.on("close", (event) => {
    if (!closeProtectedWebContents.has(webContentsId)) return;
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: "warning",
      title: "Recording is still running",
      message: "Keep What About It Studio open until the recording is stopped and verified.",
      detail: "If you exit now, the chunks already written to disk can be recovered next time, but the final seconds may be incomplete.",
      buttons: ["Keep Recording", "Exit and Recover Later"],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    });
    if (choice === 0) event.preventDefault();
    else closeProtectedWebContents.delete(webContentsId);
  });

  mainWindow.webContents.on("destroyed", () => {
    forgetRecordingContext(webContentsId);
    cancelPreparedReviewAudio(String(webContentsId));
    closeProtectedWebContents.delete(webContentsId);
    recordingPowerProtection.release(webContentsId);
    setCapturePriority(webContentsId, false);
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    void mainWindow.loadFile(path.join(__dirname, "../renderer/index.html"));
  }
}

async function ensureBaseFolders() {
  await fs.mkdir(getEpisodesRoot(), { recursive: true });
}

async function restartMediaPlaybackServer() {
  await cancelReviewAudioWork();
  await cancelReviewArtwork();
  await cancelAllReviewProxyWork();
  await mediaPlaybackServer?.close();
  mediaPlaybackServer = await startMediaPlaybackServer(getEpisodesRoot(), (episodeId, relativePath, range, signal) => fetchCollaborationApi(`/episodes/${encodeURIComponent(episodeId)}/assets/${encodeURIComponent(relativePath)}`, { headers: range ? { range } : undefined, signal }));
  configureMediaPlaybackBaseUrl(mediaPlaybackServer.baseUrl);
}

async function validateRecordingLibraryFolder(folderPath: string) {
  const resolved = path.resolve(folderPath);
  await fs.mkdir(resolved, { recursive: true });
  const probePath = path.join(resolved, `.what-about-it-write-test-${crypto.randomUUID()}`);
  try {
    await fs.writeFile(probePath, "recording-library-ready", "utf8");
  } finally {
    await fs.rm(probePath, { force: true });
  }
  return resolved;
}

async function readJsonFile<T>(filePath: string, fallback: T): Promise<T> {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function slugify(input: string) {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "new-episode"
  );
}

async function listEpisodes(): Promise<EpisodeMetadata[]> {
  await ensureBaseFolders();
  const episodesRoot = getEpisodesRoot();
  const entries = await fs.readdir(episodesRoot, { withFileTypes: true });
  const episodes = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map(async (entry) => {
        const folderPath = path.join(episodesRoot, entry.name);
        const metadataPath = path.join(folderPath, "metadata.json");
        const episode = await readJsonFile<EpisodeMetadata | null>(metadataPath, null);
        if (!episode || episode.id !== entry.name) return null;
        // Downloaded/imported metadata can contain the absolute path from the
        // computer that created it. The library directory is authoritative.
        const localEpisode = { ...episode, folderPath };
        if (!episode.folderPath || path.resolve(episode.folderPath) !== path.resolve(folderPath)) {
          await fs.writeFile(metadataPath, JSON.stringify(localEpisode, null, 2), "utf8");
        }
        return withEpisodeLibraryStatus(localEpisode);
      })
  );

  return episodes.filter((episode): episode is EpisodeMetadata => Boolean(episode)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

async function createEpisode(input: { title: string; guestName?: string; description?: string }) {
  await ensureBaseFolders();
  const episodesRoot = getEpisodesRoot();
  const now = new Date().toISOString();
  const id = `${now.slice(0, 10)}-${slugify(input.title)}-${crypto.randomUUID().slice(0, 8)}`;
  const folderPath = path.join(episodesRoot, id);

  await Promise.all(["Program", "Cameras", "Audio", "Backup", "Session", "Logs", "Exports", "Reports"].map((folder) => fs.mkdir(path.join(folderPath, folder), { recursive: true })));

  const metadata: EpisodeMetadata = {
    id,
    title: input.title.trim() || "Untitled Episode",
    guestName: input.guestName?.trim(),
    description: input.description?.trim(),
    status: "draft",
    createdAt: now,
    updatedAt: now,
    folderPath,
    phase: "phase-1-shell"
  };

  await fs.writeFile(path.join(folderPath, "metadata.json"), JSON.stringify(metadata, null, 2), "utf8");
  await logger.info("EpisodeService", "Created local episode metadata.", {
    episodeId: metadata.id
  });
  return metadata;
}

async function getSettings(): Promise<StudioSettings> {
  await fs.mkdir(appDataRoot, { recursive: true });
  const settings = await readJsonFile<StudioSettings>(settingsPath, {
    activeThemeId: defaultStudioConfiguration.theme.activeThemeId,
    defaultEpisodeFolderName: defaultStudioConfiguration.storage.episodeFolderName,
    practiceModeEnabled: false,
    deviceDefaults: defaultDeviceDefaults,
    exportSettings: defaultExportSettings,
    onboarding: { guidedTour: "show" },
    studioWorkspace: defaultStudioWorkspaceState.settings,
    recordingPreferences: defaultRecordingPreferences
  });
  const normalized = withDeviceDefaults(settings);
  const exportSettings = { ...defaultExportSettings, ...settings.exportSettings };
  // Older versions persisted Balanced and Standard even when nobody chose a quality.
  if (!settings.qualityDefaultsVersion) {
    if (normalized.deviceDefaults.captureQuality === "balanced") normalized.deviceDefaults.captureQuality = defaultDeviceDefaults.captureQuality;
    if (exportSettings.qualityPreset === "standard") exportSettings.qualityPreset = defaultExportSettings.qualityPreset;
  }
  return {
    ...normalized,
    qualityDefaultsVersion: 1,
    exportSettings,
    studioWorkspace: {
      ...defaultStudioWorkspaceState.settings,
      ...settings.studioWorkspace
    },
    recordingPreferences: {
      ...defaultRecordingPreferences,
      ...settings.recordingPreferences,
      countdownSeconds: 0
    }
  };
}

async function saveSettings(settings: StudioSettings) {
  await fs.mkdir(appDataRoot, { recursive: true });
  const nextSettings = {
    ...withDeviceDefaults(settings),
    qualityDefaultsVersion: 1 as const,
    exportSettings: { ...defaultExportSettings, ...settings.exportSettings },
    studioWorkspace: {
      ...defaultStudioWorkspaceState.settings,
      ...settings.studioWorkspace
    },
    recordingPreferences: {
      ...defaultRecordingPreferences,
      ...settings.recordingPreferences,
      countdownSeconds: 0
    }
  };
  const previousEpisodesRoot = getEpisodesRoot();
  const requestedEpisodesRoot = nextSettings.recordingPreferences.primaryFolderPath
    ? await validateRecordingLibraryFolder(nextSettings.recordingPreferences.primaryFolderPath)
    : undefined;
  nextSettings.recordingPreferences.primaryFolderPath = requestedEpisodesRoot;
  configureEpisodesRoot(requestedEpisodesRoot);
  if (getEpisodesRoot() !== previousEpisodesRoot) {
    if (closeProtectedWebContents.size > 0) {
      configureEpisodesRoot(previousEpisodesRoot);
      throw new Error("Stop the recording before changing the primary recording folder.");
    }
    await ensureBaseFolders();
    await restartMediaPlaybackServer();
  }
  await fs.writeFile(settingsPath, JSON.stringify(nextSettings, null, 2), "utf8");
  await logger.info("SettingsService", "Saved local studio settings.");
  return nextSettings;
}

async function saveWorkspaceState(state: StudioWorkspaceState) {
  return studioWindowManager.saveState(state);
}

const ownsStudioInstance = claimStudioInstance(app, () => BrowserWindow.getAllWindows()[0]);

app.whenReady().then(async () => {
  if (!ownsStudioInstance) return;
  const initialSettings = await getSettings();
  const requestedEpisodesRoot = initialSettings.recordingPreferences?.primaryFolderPath;
  if (requestedEpisodesRoot) {
    try {
      configureEpisodesRoot(await validateRecordingLibraryFolder(requestedEpisodesRoot));
    } catch (error) {
      configureEpisodesRoot();
      initialSettings.recordingPreferences = { ...defaultRecordingPreferences, ...initialSettings.recordingPreferences, primaryFolderPath: undefined };
      await fs.writeFile(settingsPath, JSON.stringify(initialSettings, null, 2), "utf8");
      await logger.warning("App", "The selected recording library was unavailable, so the app returned to default storage.", { error: String(error) });
    }
  } else {
    configureEpisodesRoot();
  }
  await ensureBaseFolders();
  const logSystemPowerEvent = (event: string) => {
    void logger[event === "suspend" ? "warning" : "info"]("PowerProtection", "System power event.", {
      event, blockers: recordingPowerProtection.getActive(), recordings: recordingTelemetryContexts()
    });
  };
  powerMonitor.on("suspend", () => logSystemPowerEvent("suspend"));
  powerMonitor.on("resume", () => logSystemPowerEvent("resume"));
  powerMonitor.on("lock-screen", () => logSystemPowerEvent("lock-screen"));
  powerMonitor.on("unlock-screen", () => logSystemPowerEvent("unlock-screen"));
  powerMonitor.on("on-ac", () => logSystemPowerEvent("on-ac"));
  powerMonitor.on("on-battery", () => logSystemPowerEvent("on-battery"));
  await logger.info("App", "What About It Studio launched.", { appVersion: app.getVersion(), platform: process.platform, arch: process.arch, versions: process.versions });
  let previousHealthSample = performance.now();
  const healthTimer = setInterval(() => {
    const now = performance.now(), intervalDelayMs = Math.max(0, now - previousHealthSample - 15000); previousHealthSample = now;
    const recordings = recordingTelemetryContexts();
    if (!recordings.length) return;
    try { void logger.info("SystemHealth", "Recording process performance summary.", { recordings,
      intervalDelayMs: Math.round(intervalDelayMs), processes: app.getAppMetrics().map(({ pid, type, cpu, memory }) => ({ pid, type, cpu, memory })) }); }
    catch (error) { void logger.warning("SystemHealth", "Performance sample unavailable.", { error }); }
  }, 15000);
  healthTimer.unref();
  await restartMediaPlaybackServer();
  studioWindowManager = new StudioWindowManager({
    preloadPath: path.join(__dirname, "preload.js"),
    rendererPath: path.join(__dirname, "../renderer/index.html"),
    devServerUrl: process.env.VITE_DEV_SERVER_URL,
    statePath: workspaceStatePath
  });
  await studioWindowManager.load();
  appUpdateService = new AppUpdateService();

  session.defaultSession.setPermissionCheckHandler((_webContents, permission) => isStudioMediaPermission(permission));
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(isStudioMediaPermission(permission));
  });

  ipcMain.handle("episodes:list", listEpisodes);
  ipcMain.handle("episodes:create", (_event, input) => createEpisode(input));
  ipcMain.handle("episodes:delete", async (event, episodeId: string) => {
    if (deletingEpisode) throw new Error("An episode is already being deleted.");
    deletingEpisode = true;
    try {
      const deleted = await deleteLocalEpisode(episodeId, {
        isBusy: () => {
          const work = mediaWorkStatus();
          return closeProtectedWebContents.size > 0 || work.capturing > 0 || work.finalizing > 0 || episodeWork > 0 || activeMediaImports.size > 0 || hasPendingExports() || hasActiveCloudTransfers() || hasPendingTimelineSync() || hasActiveLocalTranscription();
        },
        confirm: async (episode) => {
          const parent = BrowserWindow.fromWebContents(event.sender);
          const options = { type: "warning" as const, title: "Delete Episode", message: `Permanently delete “${episode.title}”?`, detail: "This removes this computer's episode folder, including recordings, audio, edits, backups, and exports inside it, and frees disk space. This cannot be undone. Cloud copies and files outside this folder are kept.", buttons: ["Cancel", "Delete Episode"], defaultId: 0, cancelId: 0, noLink: true };
          const choice = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
          return choice.response === 1;
        },
        beforeDelete: async () => { await cancelReviewAudioWork(); await cancelReviewArtwork(); await cancelAllReviewProxyWork(); }
      });
      if (deleted) {
        await logger.info("EpisodeService", "Deleted local episode after confirmation.", { episodeId });
        for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send("episodes:deleted", episodeId);
      }
      return deleted;
    } finally { deletingEpisode = false; }
  });
  ipcMain.handle("settings:get", getSettings);
  ipcMain.handle("settings:save", (_event, settings) => saveSettings(settings));
  ipcMain.handle("workspace:get-state", () => studioWindowManager.getState());
  ipcMain.handle("workspace:save-state", (_event, state) => saveWorkspaceState(state));
  ipcMain.handle("workspace:get-displays", () => studioWindowManager.getDisplays());
  ipcMain.handle("workspace:open-panel", (_event, input: { panelId: StudioPanelId; episodeId?: string; displayId?: number; fullscreen?: boolean }) => studioWindowManager.openPanel(input.panelId, input));
  ipcMain.handle("workspace:close-panel", (_event, panelId: StudioPanelId) => studioWindowManager.closePanel(panelId));
  ipcMain.handle("workspace:move-panel", (_event, input: { panelId: StudioPanelId; displayId: number }) => studioWindowManager.movePanel(input.panelId, input.displayId));
  ipcMain.handle("workspace:apply-layout", (_event, input: { layoutId: StudioLayoutProfileId; episodeId?: string }) => studioWindowManager.applyLayout(input.layoutId, input.episodeId));
  ipcMain.handle("workspace:reset-layout", () => studioWindowManager.resetLayout());
  ipcMain.handle("recording:create-session", async (event, input) => {
    if (deletingEpisode) throw new Error("Wait for episode deletion to finish before recording.");
    const recording = await createRecordingSession(input); registerRecordingContext(event.sender.id, recording);
    inRecordingContext(event.sender.id, () => { void logger.info("RecordingService", "Recording session selected."); });
    return recording;
  });
  ipcMain.handle("recording:write-state", (_event, input) => writeRecordingState(input.folderPath, input.state));
  ipcMain.handle("recording:begin-media", async (event, folderPath) => {
    if (deletingEpisode) throw new Error("Wait for episode deletion to finish before recording.");
    setCapturePriority(event.sender.id, true);
    markRecordingActive(event.sender.id, true);
    try { return await inRecordingContext(event.sender.id, () => beginRecordingMedia(folderPath)); }
    catch (error) { markRecordingActive(event.sender.id, false); setCapturePriority(event.sender.id, false); throw error; }
  });
  ipcMain.handle("recording:append-chunk", (event, input) => observeChunk(event.sender.id, input.folderPath, input.chunk, () => appendRecordingChunk(input.folderPath, input.chunk)));
  ipcMain.handle("recording:checkpoint", async (event, input) => {
    setCapturePriority(event.sender.id, false); markRecordingActive(event.sender.id, false);
    try { return await inRecordingContext(event.sender.id, () => withRecordingFinalization(() => checkpointRecordingSession(input.folderPath, input.paused, (progress, message) => {
      if (!event.sender.isDestroyed()) event.sender.send("recording:save-progress", { episodeFolder: input.folderPath, progress, message });
    }, input.captureWarnings))); }
    finally { finishRecordingTelemetry(input.folderPath); }
  });
  ipcMain.handle("recording:finalize-media", (event, folderPath) => { setCapturePriority(event.sender.id, false); return withRecordingFinalization(() => finalizeRecordingMedia(folderPath)); });
  ipcMain.handle("recording:recover", (_event, folderPath) => withRecordingFinalization(() => recoverRecordingSession(folderPath)));
  ipcMain.handle("recording:open-folder", async (_event, folderPath) => shell.openPath(folderPath));
  ipcMain.handle("recording:choose-primary-folder", async (event) => {
    const parent = BrowserWindow.fromWebContents(event.sender);
    const result = parent
      ? await dialog.showOpenDialog(parent, { title: "Choose the primary recording library", properties: ["openDirectory", "createDirectory"] })
      : await dialog.showOpenDialog({ title: "Choose the primary recording library", properties: ["openDirectory", "createDirectory"] });
    if (result.canceled || !result.filePaths[0]) return undefined;
    return validateRecordingLibraryFolder(result.filePaths[0]);
  });
  ipcMain.handle("recording:choose-backup-folder", async (event) => {
    const parent = BrowserWindow.fromWebContents(event.sender);
    const result = parent
      ? await dialog.showOpenDialog(parent, { title: "Choose a second recording backup drive", properties: ["openDirectory", "createDirectory"] })
      : await dialog.showOpenDialog({ title: "Choose a second recording backup drive", properties: ["openDirectory", "createDirectory"] });
    return result.canceled ? undefined : result.filePaths[0];
  });
  ipcMain.on("recording:set-close-protection", (event, active: boolean) => {
    if (active) closeProtectedWebContents.add(event.sender.id);
    else closeProtectedWebContents.delete(event.sender.id);
    recordingPowerProtection.setActive(event.sender.id, active);
    void logger.info("PowerProtection", "Recording display wake protection changed.", { webContentsId: event.sender.id, active });
    if (!active) setCapturePriority(event.sender.id, false);
  });
  ipcMain.handle("recording:save-program", (_event, input) => saveProgramRecording(input.folderPath, input.bytes));
  ipcMain.handle("recording:save-tracks", (_event, input) => saveRecordedTracks(input.folderPath, input.tracks));
  ipcMain.handle("recording:append-error", (_event, input) => appendRecordingError(input.folderPath, input.message));
  ipcMain.handle("recording:list-unfinished", listUnfinishedRecordingSessions);
  ipcMain.handle("podcast-tools:load", (_event, episodeId) => withEpisodeWork(() => loadPodcastTools(episodeId)));
  ipcMain.handle("podcast-tools:save", (_event, input) => withEpisodeWork(async () => {
    await fs.access(path.join(getEpisodesRoot(), input.episodeId, "metadata.json"));
    return savePodcastTools(input.episodeId, input.state);
  }));
  ipcMain.handle("timeline:load", (_event, episodeId) => withEpisodeWork(() => loadTimelineDraft(episodeId)));
  ipcMain.handle("timeline:save", (_event, input) => withEpisodeWork(async () => {
    await fs.access(path.join(getEpisodesRoot(), input.episodeId, "metadata.json"));
    return saveTimelineDraft(input.episodeId, input.draft);
  }));
  ipcMain.handle("local-transcription:status", () => getLocalTranscriptionStatus());
  ipcMain.handle("local-transcription:start", (event, episodeId: string) => transcribeEpisodeLocally(episodeId, (progress) => event.sender.send("local-transcription:progress", progress)));
  ipcMain.handle("local-transcription:cancel", (_event, episodeId: string) => cancelLocalTranscription(episodeId));
  ipcMain.handle("review-media:load", async (event, episodeId) => {
    const inventory=await loadReviewMedia(episodeId);
    if(event.senderFrame===event.sender.mainFrame)rememberStudioAiReview(event.sender,inventory);
    return inventory;
  });
  ipcMain.handle("review-audio:prepare", (event, input: { episodeId: string; track: import("../shared/timeline").TimelineTrack }) => prepareReviewAudio(String(event.sender.id), input.episodeId, input.track));
  ipcMain.on("review-audio:cancel", (event) => cancelPreparedReviewAudio(String(event.sender.id)));
  onReviewMediaUpdate((update) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.webContents.isDestroyed()) window.webContents.send("review-media:updated", update);
    }
  });
  ipcMain.handle("review-media:import", async (event, input: { episodeId: string; slot: ReviewMediaImportSlot }) => {
    const isVideo = input.slot.startsWith("camera-");
    const options = {
      title: isVideo ? `Choose ${input.slot.replace("camera-", "Camera ")} video` : "Choose podcast audio",
      properties: ["openFile"] as Array<"openFile">,
      filters: isVideo ? [{ name: "Video files", extensions: ["mp4", "mov", "mkv", "webm", "m4v"] }] : [{ name: "Audio files", extensions: ["wav", "mp3", "m4a", "aac", "flac", "ogg"] }]
    };
    const parentWindow = BrowserWindow.fromWebContents(event.sender);
    const result = parentWindow ? await dialog.showOpenDialog(parentWindow, options) : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths[0]) return { canceled: true, inventory: await loadReviewMedia(input.episodeId), message: "Import canceled." };
    const importKey = `${input.episodeId}:${input.slot}`;
    const controller = new AbortController();
    activeMediaImports.get(importKey)?.abort();
    activeMediaImports.set(importKey, controller);
    try {
      return { canceled: false, inventory: await importReviewMediaFile(input.episodeId, input.slot, result.filePaths[0], { signal: controller.signal, onProgress: (progress) => event.sender.send("review-media:import-progress", progress) }), message: `${input.slot.startsWith("camera-") ? input.slot.replace("camera-", "Camera ") : "Main audio"} imported. The full-quality original is protected and a lighter editing copy is ready.` };
    } catch (error) {
      if (!(error instanceof Error) || error.name !== "AbortError") throw error;
      return { canceled: true, inventory: await loadReviewMedia(input.episodeId), message: "Import canceled. Existing media was left unchanged." };
    } finally {
      if (activeMediaImports.get(importKey) === controller) activeMediaImports.delete(importKey);
    }
  });
  ipcMain.handle("review-media:cancel-import", (_event, input: { episodeId: string; slot: ReviewMediaImportSlot }) => {
    const active = activeMediaImports.get(`${input.episodeId}:${input.slot}`);
    active?.abort();
    return Boolean(active);
  });
  ipcMain.handle("review-media:auto-sync", (_event, episodeId: string) => analyzeReviewMediaSync(episodeId));
  ipcMain.handle("review-media:verify-originals", (_event, episodeId: string) => verifyImportedMediaIntegrity(episodeId));
  ipcMain.handle("review-media:relink", async (event, input: { episodeId: string; slot: ReviewMediaImportSlot }) => {
    const isVideo = input.slot.startsWith("camera-");
    const options = { title: `Relink ${isVideo ? input.slot.replace("camera-", "Camera ") : "podcast audio"} original`, properties: ["openFile"] as Array<"openFile">, filters: [{ name: isVideo ? "Video files" : "Audio files", extensions: isVideo ? ["mp4", "mov", "mkv", "webm", "m4v"] : ["wav", "mp3", "m4a", "aac", "flac", "ogg"] }] };
    const parentWindow = BrowserWindow.fromWebContents(event.sender);
    const result = parentWindow ? await dialog.showOpenDialog(parentWindow, options) : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths[0]) return { canceled: true, inventory: await loadReviewMedia(input.episodeId), message: "Relink canceled." };
    return { canceled: false, inventory: await relinkImportedMediaFile(input.episodeId, input.slot, result.filePaths[0]), message: "Protected original relinked and fingerprinted." };
  });
  ipcMain.handle("episode-storage:get", (_event, episodeId: string) => getEpisodeStorageSummary(episodeId));
  ipcMain.handle("episode-storage:cleanup", (_event, input) => cleanupEpisodeStorage(input.episodeId, input.scope));
  ipcMain.handle("review-media:treatment-preview", (_event, input) => renderTrackTreatmentPreview(input));
  ipcMain.handle("auto-edit:run", (_event, input) => runAutoEdit(input));
  ipcMain.handle("export:list-clips", (_event, episodeId) => listSavedSocialClips(episodeId));
  ipcMain.handle("export:rename-clip", (_event, {episodeId,folder,title}) => renameSavedSocialClip(episodeId,folder,title));
  ipcMain.handle("export:rate-clip", (_event, episodeId, folder, rating) => rateSavedSocialClip(episodeId,folder,rating));
  ipcMain.handle("export:create", (event, input) => createExport(input, (job) => event.sender.send("export:progress", job)));
  ipcMain.handle("export:choose-destination", async (event) => {
    const parentWindow = BrowserWindow.fromWebContents(event.sender);
    const options = { title: "Choose where to save the editor handoff", buttonLabel: "Use this folder", properties: ["openDirectory", "createDirectory"] as Array<"openDirectory" | "createDirectory"> };
    const result = parentWindow ? await dialog.showOpenDialog(parentWindow, options) : await dialog.showOpenDialog(options);
    return result.canceled ? undefined : result.filePaths[0];
  });
  ipcMain.handle("export:media-tools-status", detectMediaTools);
  ipcMain.handle("export:cancel", (_event, input) => cancelExport(input.episodeId, input.job));
  ipcMain.handle("export:open-folder", (_event, input) => openExportFolder(input.episodeId, input.outputFolder));
  ipcMain.handle("diagnostics:create", async (_event, input) => {
    const bundle = await createDiagnosticsBundle(input);
    if (bundle.archivePath) shell.showItemInFolder(bundle.archivePath);
    return bundle;
  });
  ipcMain.handle("diagnostics:get-live-log-info", getLiveLogInfo);
  ipcMain.handle("diagnostics:open-live-logs", openLiveLogs);
  ipcMain.handle("diagnostics:write-runtime-log", (_event, entry: RuntimeLogEntry) => {
    const level = ["info", "warning", "error", "debug"].includes(entry?.level) ? entry.level : "info";
    const source = String(entry?.source ?? "Renderer").slice(0, 80);
    const message = String(entry?.message ?? "Runtime event").slice(0, 500);
    return withLogContext({ webContentsId: _event.sender.id }, () => logger[level](source, message, entry?.details));
  });
  ipcMain.handle("storage:status", getStorageStatus);
  ipcMain.handle("recording:check-drive", checkRecordingDrive);
  ipcMain.handle("media-permissions:get-camera-status", () => systemPreferences.getMediaAccessStatus("camera"));
  ipcMain.handle("media-permissions:open-camera-settings", async () => {
    if (process.platform !== "win32") return false;
    await shell.openExternal("ms-settings:privacy-webcam");
    return true;
  });
  ipcMain.handle("app-update:get-status", () => appUpdateService.getStatus());
  ipcMain.handle("app-update:check", () => appUpdateService.checkForUpdates());
  ipcMain.handle("app-update:download", () => appUpdateService.downloadUpdate());
  ipcMain.handle("app-update:install", () => appUpdateService.installUpdate());

  installStudioAiIpc();
  configureCollaboration(path.join(__dirname, "collaboration-preload.js"));
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  void cancelReviewAudioWork();
  void cancelReviewArtwork();
  void cancelAllReviewProxyWork();
  recordingPowerProtection.releaseAll();
  void mediaPlaybackServer?.close();
});
