export type CollaborationRole = "owner" | "editor" | "reviewer";
export type CollaborationMemberStatus = "active" | "invited";
export type CollaborationEpisodeStatus = "working" | "ready-for-review" | "changes-requested" | "approved";
export type CollaborationProvider = "local" | "cloudflare";
export type CollaborationRemoteState = "not-connected" | "ready" | "syncing" | "error";
export type CollaborationAssetKind = "metadata" | "timeline" | "comments" | "captions" | "markers" | "program-video" | "proxy-video" | "original-video" | "original-audio" | "export" | "other";
export type CollaborationAssetState = "local-only" | "queued" | "uploading" | "synced" | "remote-newer" | "error";
export type CollaborationUploadSelection = "project-only" | "project-and-proxies" | "full-backup";
export type CollaborationSyncHistoryStatus = "complete" | "failed" | "cancelled";

export interface CollaborationSyncHistoryEntry {
  id: string;
  direction: CollaborationTransferDirection;
  selection?: CollaborationUploadSelection;
  status: CollaborationSyncHistoryStatus;
  completedAt: string;
  totalBytes: number;
  assetCount: number;
  message: string;
}

export interface CollaborationMember {
  id: string;
  name: string;
  email?: string;
  role: CollaborationRole;
  status: CollaborationMemberStatus;
  invitedAt?: string;
  joinedAt?: string;
}

export interface CollaborationComment {
  id: string;
  authorMemberId: string;
  body: string;
  createdAt: string;
  resolvedAt?: string;
  timelineMs?: number;
}

export interface CollaborationAssetManifestEntry {
  id: string;
  kind: CollaborationAssetKind;
  relativePath: string;
  localOriginal: boolean;
  cloudPath?: string;
  contentHash?: string;
  bytes?: number;
  state: CollaborationAssetState;
  updatedAt: string;
}

export interface CollaborationUploadPolicy {
  automaticProjectDataSync: boolean;
  uploadOriginalsOnlyOnRequest: boolean;
  keepLocalOriginals: true;
  proxyFirstForCollaborators: true;
}

export interface CollaborationUploadPlan {
  episodeId: string;
  selection: CollaborationUploadSelection;
  generatedAt: string;
  totalBytes: number;
  assets: CollaborationAssetManifestEntry[];
  blockedReason?: "cloudflare-not-connected";
}

export interface CollaborationWorkspace {
  inventoryScanned?: boolean;
  durationMs?: number;
  version: 1;
  episodeId: string;
  episodeTitle: string;
  provider: CollaborationProvider;
  remoteState: CollaborationRemoteState;
  status: CollaborationEpisodeStatus;
  members: CollaborationMember[];
  comments: CollaborationComment[];
  assets: CollaborationAssetManifestEntry[];
  uploadPolicy: CollaborationUploadPolicy;
  lastUploadPlan?: CollaborationUploadPlan;
  lastUploadedAt?: string;
  lastDownloadedAt?: string;
  syncHistory?: CollaborationSyncHistoryEntry[];
  updatedAt: string;
}

export type CloudEpisodeMedia = "originals" | "review-copy" | "project-only";

export interface CloudEpisodeSummary {
  id: string;
  title: string;
  guestName?: string;
  description?: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  uploadedAt: string;
  assetCount: number;
  totalBytes: number;
}

export interface CloudEpisodeManifest {
  uploadSelection?: CollaborationUploadSelection;
  uploadOperationId?: string;
  version: 1;
  revisionId?: string;
  parentRevisionId?: string;
  episode: {
    id: string;
    title: string;
    guestName?: string;
    description?: string;
    status: string;
    createdAt: string;
    updatedAt: string;
  };
  collaborationStatus: CollaborationEpisodeStatus;
  uploadedAt: string;
  uploadedBy?: string;
  assets: CollaborationAssetManifestEntry[];
}

export interface CloudEpisodeFiles {
  episodeId: string;
  revisionId: string;
  assetCount: number;
  totalBytes: number;
  originalCount: number;
  recordedAssets?: Array<{ relativePath: string; contentHash: string; bytes: number }>;
  reviewCount: number;
  fullBackupVerified: boolean;
  durationMs?: number;
  currentFilesReady: boolean;
  files: Array<{ relativePath: string; path: string; label: string; type: string; bytes: number; contentHash: string }>;
}

export interface CollaborationProjectSyncStatus {
  cloudFiles?: CloudEpisodeFiles;
  episodeId: string;
  connected: boolean;
  remoteExists: boolean;
  remoteRevisionId?: string;
  localRevisionId?: string;
  remoteUpdatedAt?: string;
  remoteUpdatedBy?: string;
  lastSyncedAt?: string;
  remoteChangesAvailable: boolean;
  localChangesSinceSync: boolean;
}

export interface CollaborationSyncResult {
  downloadMedia?: CloudEpisodeMedia;
  streamingReview?: boolean;
  episodeId: string;
  uploadedAssets?: number;
  downloadedAssets?: number;
  skippedAssets?: number;
  totalBytes: number;
  message: string;
}

export type CollaborationTransferDirection = "upload" | "download";
export type CollaborationTransferPhase = "preparing" | "transferring" | "verifying" | "committing" | "complete" | "cancelled" | "error";

export interface CollaborationTransferProgress {
  manifestRevisionId?: string;
  operationId: string;
  episodeId: string;
  direction: CollaborationTransferDirection;
  phase: CollaborationTransferPhase;
  relativePath?: string;
  completedAssets: number;
  totalAssets: number;
  transferredBytes: number;
  totalBytes: number;
  attempt?: number;
  message: string;
}

export interface CollaborationInviteInput {
  name: string;
  email?: string;
  role?: Exclude<CollaborationRole, "owner">;
}

export interface CollaborationCommentInput {
  authorMemberId: string;
  body: string;
  timelineMs?: number;
}

export function isProjectCollaborationAsset(kind: CollaborationAssetKind) {
  return kind === "metadata" || kind === "timeline" || kind === "comments" || kind === "captions" || kind === "markers";
}

export function isInternalCollaborationAssetPath(relativePath: string) {
  const normalized = relativePath.replaceAll("\\", "/").toLowerCase();
  return /^session\/review\/audio-treatment-[a-f0-9]+\.flac$/.test(normalized) || normalized === "collaboration/project-sync.json" || normalized === "session/cloud-download-complete.json" || normalized === "session/cloud-review.json" || normalized === "session/asset-hashes.json";
}

export function transferableCollaborationAssets<T extends { relativePath: string }>(assets: T[]) {
  return assets.filter((asset) => !isInternalCollaborationAssetPath(asset.relativePath));
}

export function shouldIncludeCollaborationAsset(kind: CollaborationAssetKind, selection: CollaborationUploadSelection) {
  if (selection === "full-backup") return true;
  if (isProjectCollaborationAsset(kind)) return true;
  if (selection === "project-and-proxies") return kind === "program-video" || kind === "proxy-video";
  return false;
}

export function createLocalCollaborationWorkspace(episodeId: string, episodeTitle: string, now = new Date().toISOString()): CollaborationWorkspace {
  return {
    version: 1,
    episodeId,
    episodeTitle,
    provider: "local",
    remoteState: "not-connected",
    status: "working",
    members: [
      {
        id: "morgan-owner",
        name: "Morgan",
        role: "owner",
        status: "active",
        joinedAt: now
      },
      {
        id: "susan-editor",
        name: "Susan",
        role: "editor",
        status: "invited",
        invitedAt: now
      }
    ],
    comments: [],
    assets: [],
    syncHistory: [],
    uploadPolicy: {
      automaticProjectDataSync: true,
      uploadOriginalsOnlyOnRequest: true,
      keepLocalOriginals: true,
      proxyFirstForCollaborators: true
    },
    updatedAt: now
  };
}
