import path from "node:path";
import fs from "node:fs/promises";
import type { TimelineDraft } from "../shared/timeline";
import { compactTimelineDraftForPersistence, markTimelineSaved } from "../shared/timeline";
import { getEpisodesRoot } from "./config-service";
import { acquireCollaborationEditorLease, getCollaborationRemoteConfig, sendCollaborationPresence } from "./collaboration-remote-service";
import { pullLatestProjectChanges, pushProjectChanges } from "./collaboration-project-sync";
import { logger } from "./logger";
import { renameWithRetry } from "./durable-file";
import { withLocalProjectSave, markProjectSavePending, readPendingProjectSave, clearPendingProjectSave } from "./local-project-save";
import { waitForMediaBudget } from "./media-work-scheduler";

const localDraftsOnly = process.argv.includes("--local-drafts");
const cloudSaves = new Map<string, Promise<void>>();
export function hasPendingTimelineSync() { return cloudSaves.size > 0; }
/** Cloud work can fail or wait for recording without delaying the durable local Save. */
export function syncSavedTimelineInBackground(episodeId: string) {
  if (cloudSaves.has(episodeId)) return cloudSaves.get(episodeId)!;
  const task = (async () => {
    while (true) {
      await waitForMediaBudget();
      const token = await withLocalProjectSave(episodeId, () => readPendingProjectSave(episodeId));
      if (!token) return;
      const remoteConfig = await getCollaborationRemoteConfig();
      if (remoteConfig.apiUrl) {
        const collaboration = await acquireCollaborationEditorLease(episodeId);
        if (!collaboration.connected) throw new Error("Cloud collaboration is unavailable. The draft is saved on this computer.");
        if (collaboration.activeEditor && collaboration.activeEditor.memberId !== collaboration.self.memberId) {
          throw new Error(`${collaboration.activeEditor.displayName} is editing the shared episode. Your local draft is safe; cloud sync is waiting.`);
        }
        await waitForMediaBudget();
        await pushProjectChanges(episodeId);
      }
      await clearPendingProjectSave(episodeId, token);
    }
  })().catch(async (error) => {
    await logger.warning("TimelineReview", "Draft saved on this computer; cloud sync is pending.", { episodeId, error: String(error) });
  }).finally(() => { cloudSaves.delete(episodeId); });
  cloudSaves.set(episodeId, task);
  return task;
}

function timelinePath(episodeId: string) {
  if (!episodeId || path.basename(episodeId) !== episodeId || episodeId === "." || episodeId === "..") {
    throw new Error("Invalid episode identifier for timeline storage.");
  }
  return path.join(getEpisodesRoot(), episodeId, "Session", "draft-timeline.json");
}

function backupPath(filePath: string) {
  return `${filePath}.backup`;
}

function isMissingFile(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

async function readJsonFile<T>(filePath: string): Promise<T> {
  return JSON.parse(await fs.readFile(filePath, "utf8")) as T;
}

async function syncDirectory(directory: string) {
  try {
    const handle = await fs.open(directory, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // Windows may not permit syncing a directory handle; the file itself is still synced.
  }
}

export async function loadTimelineDraft(episodeId: string): Promise<TimelineDraft | null> {
  if (!localDraftsOnly) {
    void sendCollaborationPresence(episodeId, "viewing").catch(() => undefined);
    try {
      const pending = await withLocalProjectSave(episodeId, () => readPendingProjectSave(episodeId));
      // Never replace unsynced local work with a cloud copy, including after restart.
      const pulled = pending ? { changed: 0 } : await pullLatestProjectChanges(episodeId);
      if (pending) void syncSavedTimelineInBackground(episodeId);
      if (pulled.changed > 0) {
        await logger.info("TimelineReview", "Applied newer collaborative project files before opening Review.", {
          episodeId,
          changedFiles: pulled.changed
        });
      }
    } catch (error) {
      await logger.warning("TimelineReview", "Could not refresh collaborative project files before opening Review.", {
        episodeId,
        error: String(error)
      });
    }
  }

  const filePath = timelinePath(episodeId);
  try {
    return await readJsonFile<TimelineDraft>(filePath);
  } catch (primaryError) {
    const backupFilePath = backupPath(filePath);
    try {
      const recovered = await readJsonFile<TimelineDraft>(backupFilePath);
      await logger.warning("TimelineReview", "Recovered draft timeline from the previous good save.", { episodeId });
      return recovered;
    } catch (backupError) {
      if (isMissingFile(primaryError) && isMissingFile(backupError)) return null;
      await logger.error("TimelineReview", "Draft timeline could not be read from the primary or backup file.", {
        episodeId,
        primaryError: String(primaryError),
        backupError: String(backupError)
      });
      throw new Error("This episode's saved draft is damaged and could not be recovered automatically.", { cause: backupError });
    }
  }
}

export async function saveTimelineDraft(episodeId: string, draft: TimelineDraft): Promise<TimelineDraft> {
  if (draft.episodeId && draft.episodeId !== episodeId) {
    throw new Error(`Refusing to save draft for ${draft.episodeId} into episode ${episodeId}.`);
  }

  const saved = await withLocalProjectSave(episodeId, async () => {
    const filePath = timelinePath(episodeId);
    const directory = path.dirname(filePath);
    const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    await fs.mkdir(directory, { recursive: true });
    if (!localDraftsOnly) await markProjectSavePending(episodeId);
    const nextDraft = markTimelineSaved({
      ...draft,
      episodeId,
      nonDestructive: true as const
    });
    const persistedDraft = compactTimelineDraftForPersistence(nextDraft);
    let temporaryHandle: Awaited<ReturnType<typeof fs.open>> | undefined;
    try {
      temporaryHandle = await fs.open(temporaryPath, "wx");
      await temporaryHandle.writeFile(JSON.stringify(persistedDraft, null, 2), "utf8");
      await temporaryHandle.sync();
      await temporaryHandle.close();
      temporaryHandle = undefined;
      try {
        await fs.copyFile(filePath, backupPath(filePath));
      } catch (error) {
        if (!isMissingFile(error)) throw error;
      }
      await renameWithRetry(temporaryPath, filePath);
      await syncDirectory(directory);
    } finally {
      await temporaryHandle?.close().catch(() => undefined);
      await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
    }

    return nextDraft;
  });
  if (!localDraftsOnly) void syncSavedTimelineInBackground(episodeId);
  return saved;
}
