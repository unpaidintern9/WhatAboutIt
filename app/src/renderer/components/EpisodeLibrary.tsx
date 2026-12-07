import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Cloud,
  Download,
  FolderOpen,
  HardDrive,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import type {
  CloudEpisodeMedia,
  CloudEpisodeSummary,
  CollaborationTransferProgress,
} from "../../shared/collaboration";
import type { EpisodeMetadata } from "../../shared/types";

type Props = {
  studio: Window["studio"];
  recordingsRequest: number;
  onReceipt: (receipt: { episodeId: string; text: string }) => void;
  visible: boolean;
  episodes: EpisodeMetadata[];
  busy: boolean;
  onCreate: () => void;
  onOpen: (episode: EpisodeMetadata) => void;
  onDownloaded: (episode: EpisodeMetadata) => void;
  onDelete: (episode: EpisodeMetadata) => void;
  onSetup: () => void;
  setupReady: boolean;
};

function size(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return Math.ceil(bytes / 1024) + " KB";
  if (bytes < 1024 ** 3) return Math.ceil(bytes / 1024 ** 2) + " MB";
  return (bytes / 1024 ** 3).toFixed(1) + " GB";
}

export function EpisodeLibrary(props: Props) {
  const { studio, visible, episodes } = props;
  const [cloud, setCloud] = useState<CloudEpisodeSummary[]>([]);
  const [scope, setScope] = useState("All");
  const [recordingsOnly, setRecordingsOnly] = useState(false);
  const [mediaStatus, setMediaStatus] = useState<
    Record<string, { stamp: string; kind: CloudEpisodeMedia }>
  >({});
  const knownMedia = useRef(mediaStatus);
  const [checking, setChecking] = useState(false);
  const [coverageIncomplete, setCoverageIncomplete] = useState(false);
  const [query, setQuery] = useState("");
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<{
    title: string;
    text: string;
    projectOnly: boolean;
  }>();
  const [transferError, setTransferError] = useState("");
  const [pending, setPending] = useState("");
  const [progress, setProgress] = useState<CollaborationTransferProgress>();
  const active = useRef("");
  const openOnFinish = useRef(false);
  const current = useRef(props);
  current.current = props;

  function showRecordings() {
    setScope(studio.listCloudEpisodes ? "Cloud" : "On this computer");
    setRecordingsOnly(Boolean(studio.getCloudEpisodeMedia));
    setQuery("");
  }
  useEffect(() => {
    if (props.recordingsRequest) showRecordings();
  }, [props.recordingsRequest]);
  useEffect(() => {
    if (!visible) openOnFinish.current = false;
    if (!visible || !studio.listCloudEpisodes) return;
    let live = true;
    setLoading(true);
    setError("");
    studio
      .listCloudEpisodes()
      .then((rows) => {
        if (live) setCloud(rows);
      })
      .catch(() => {
        if (live)
          setError(
            "Couldn’t load cloud episodes. Check your connection and refresh.",
          );
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [visible, revision, studio]);

  useEffect(() => {
    const inspect = studio.getCloudEpisodeMedia;
    if (!visible || !inspect || !cloud.length) return;
    let live = true,
      cursor = 0,
      incomplete = false;
    const queue = cloud.filter(
      (row) =>
        knownMedia.current[row.id]?.stamp !== row.uploadedAt ||
        !knownMedia.current[row.id],
    );
    async function worker() {
      while (live && cursor < queue.length) {
        const row = queue[cursor++];
        try {
          const kind = await inspect!(row.id);
          if (!live) return;
          knownMedia.current = {
            ...knownMedia.current,
            [row.id]: { stamp: row.uploadedAt, kind },
          };
          setMediaStatus(knownMedia.current);
        } catch {
          incomplete = true;
        }
      }
    }
    setChecking(queue.length > 0);
    setCoverageIncomplete(false);
    void Promise.all(
      Array.from({ length: Math.min(3, queue.length) }, worker),
    ).then(() => {
      if (live) {
        setChecking(false);
        setCoverageIncomplete(incomplete);
      }
    });
    return () => {
      live = false;
    };
  }, [visible, studio, cloud]);

  useEffect(
    () =>
      studio.onCloudTransferProgress?.((event) => {
        if (
          event.direction === "download" &&
          event.episodeId === active.current
        )
          setProgress(event);
      }),
    [studio],
  );

  async function download(
    row: CloudEpisodeSummary,
    hasCopy: boolean,
    reviewOnly = false,
    projectOnly = false,
  ) {
    if (active.current || props.busy || !studio.downloadCloudEpisode) return;
    if (
      hasCopy &&
      !window.confirm(
        "Download the cloud version of " +
          row.title +
          "? Studio backs up local files it replaces.",
      )
    )
      return;
    active.current = row.id;
    openOnFinish.current = true;
    setPending(row.id);
    setReceipt(undefined);
    setProgress(undefined);
    setTransferError("");
    try {
      const { episode, sync } = await studio.downloadCloudEpisode(
        row.id,
        reviewOnly,
      );
      const projectFilesOnly = sync.downloadMedia
        ? sync.downloadMedia === "project-only"
        : projectOnly;
      const downloaded = sync.downloadedAssets ?? 0;
      const transferred = downloaded
        ? "Downloaded " +
          downloaded +
          " " +
          (downloaded === 1 ? "file" : "files") +
          " (" +
          size(sync.totalBytes) +
          ")."
        : "Existing local files were kept.";
      const contents = projectFilesOnly
        ? "This cloud backup contains project files only. It has no audio or video to review."
        : sync.streamingReview
          ? "The review video streams from the cloud."
          : sync.downloadMedia === "review-copy"
            ? "The smaller review copies are available on this computer."
            : "The cloud backup includes recording files.";
      const text = transferred + " " + contents;
      setReceipt({ title: episode.title, text, projectOnly: projectFilesOnly });
      current.current.onReceipt({ episodeId: episode.id, text });
      current.current.onDownloaded(episode);
      if (
        !projectFilesOnly &&
        openOnFinish.current &&
        current.current.visible &&
        !current.current.busy
      )
        current.current.onOpen(episode);
    } catch (cause) {
      setTransferError(
        cause instanceof Error
          ? cause.message
          : "Download interrupted. Try again to resume.",
      );
    } finally {
      active.current = "";
      setPending("");
      setProgress(undefined);
    }
  }
  if (!visible) return null;
  const locals = new Map(episodes.map((row) => [row.id, row]));
  const remotes = new Map(cloud.map((row) => [row.id, row]));
  const rows = [...new Set([...locals.keys(), ...remotes.keys()])]
    .map((id) => {
      const local = locals.get(id),
        remote = remotes.get(id);
      const media =
        remote && mediaStatus[id]?.stamp === remote.uploadedAt
          ? mediaStatus[id]?.kind
          : undefined;
      return { id, local, remote, media, info: local ?? remote! };
    })
    .filter(
      ({ local, remote, media, info }) =>
        (!recordingsOnly || media === "originals" || media === "review-copy") &&
        (scope !== "Cloud" || remote) &&
        (scope !== "On this computer" || local) &&
        [info.title, info.guestName].some((value) =>
          value?.toLowerCase().includes(query.trim().toLowerCase()),
        ),
    )
    .sort(
      (a, b) =>
        b.info.updatedAt.localeCompare(a.info.updatedAt) ||
        a.info.title.localeCompare(b.info.title),
    );
  return (
    <section className="episode-shelf" aria-label="Episode library">
      <header>
        <div>
          <h2>Episodes</h2>
          <p>Your recordings and edits, on this computer and in the cloud.</p>
        </div>
        <button className="shelf-primary" onClick={props.onCreate}>
          <Plus size={17} />
          New episode
        </button>
      </header>
      <div className="shelf-tools">
        <div className="shelf-scopes" aria-label="Episode location">
          {[
            "All",
            "On this computer",
            ...(studio.listCloudEpisodes ? ["Cloud"] : []),
          ].map((label) => (
            <button
              key={label}
              aria-pressed={scope === label}
              onClick={() => {
                setScope(label);
                setRecordingsOnly(
                  label === "Cloud" && Boolean(studio.getCloudEpisodeMedia),
                );
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <label className="shelf-search">
          <Search size={16} />
          <input
            type="search"
            aria-label="Search episodes"
            placeholder="Search episodes"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        {studio.listCloudEpisodes && (
          <button
            disabled={loading}
            aria-label="Refresh cloud episodes"
            title="Refresh cloud episodes"
            onClick={() => setRevision((n) => n + 1)}
          >
            <RefreshCw size={16} />
          </button>
        )}
      </div>
      {studio.getCloudEpisodeMedia && (
        <label className="shelf-media-filter">
          <input
            type="checkbox"
            checked={recordingsOnly}
            onChange={(e) => setRecordingsOnly(e.target.checked)}
          />{" "}
          Cloud recordings only
        </label>
      )}
      {recordingsOnly && checking && (
        <p role="status">Checking which episodes have cloud recordings…</p>
      )}
      {recordingsOnly && coverageIncomplete && (
        <p role="status">
          Some recording details are unavailable. Refresh to check again.
        </p>
      )}
      {loading && <p role="status">Loading cloud episodes…</p>}
      {error && <p role="alert">{error}</p>}
      {pending && (
        <div className="shelf-transfer" role="status">
          <strong>Downloading {remotes.get(pending)?.title}</strong>
          <progress
            aria-label="Download progress"
            max={progress?.totalBytes || 1}
            value={progress?.totalBytes ? progress.transferredBytes : undefined}
          />
          {progress && progress.totalBytes > 0 && (
            <span>{size(progress.transferredBytes)} of {size(progress.totalBytes)} · {progress.completedAssets} of {progress.totalAssets} files ready</span>
          )}
          <small>{progress?.message ?? "Preparing files…"}</small>
          {studio.cancelCloudTransfer && progress && (
            <button
              onClick={() => {
                void studio
                  .cancelCloudTransfer?.(progress.operationId)
                  .catch(() =>
                    setTransferError("Couldn’t cancel the download."),
                  );
              }}
            >
              Cancel download
            </button>
          )}
        </div>
      )}
      {receipt && (
        <div className="shelf-transfer" role="status">
          <strong>{receipt.title}</strong>
          <span>{receipt.text}</span>
          {receipt.projectOnly && (
            <button onClick={showRecordings}>Find cloud recordings</button>
          )}
        </div>
      )}
      {transferError && <p role="alert">{transferError}</p>}
      <ul className="shelf-list">
        {rows.map(({ id, local, remote, media, info }) => (
          <li key={id}>
            <span className="shelf-icon">
              {local ? <FolderOpen /> : <Cloud />}
            </span>
            <div className="shelf-info">
              <h3>{info.title}</h3>
              <p>
                {[
                  info.guestName,
                  new Date(info.updatedAt).toLocaleDateString(undefined, {
                    month: "short",
                    day: "numeric",
                    year: "numeric",
                  }),
                  local && local.durationMs
                    ? Math.ceil(local.durationMs / 60000) + " min"
                    : undefined,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <small>
                {local ? <HardDrive size={13} /> : <Cloud size={13} />}{" "}
                {local
                  ? remote
                    ? "On this computer and in cloud"
                    : "On this computer"
                  : "Cloud"}
                {local?.hasLocalProgramFile ? " · Local recording" : local?.hasLocalReviewCopy ? " · Downloaded review copy" : ""}
                {media &&
                  " · " +
                    (media === "project-only"
                      ? "Cloud project files only"
                      : media === "review-copy"
                        ? "Review copy"
                        : "Recording files")}
                {!!remote?.totalBytes && " · " + size(remote.totalBytes)}
              </small>
              {media === "project-only" && !local?.hasLocalProgramFile && !local?.hasLocalReviewCopy && (
                <details className="shelf-missing-source">
                  <summary>Where are the recordings?</summary>
                  <p>
                    Only project files were backed up. On the recording
                    computer, open Collaborate / Sync, choose Back up
                    everything, then Back up episode. Refresh this library after
                    the upload finishes.
                  </p>
                </details>
              )}
            </div>
            <div className="shelf-actions">
              {local ? (
                <button
                  title={"Open " + local.title}
                  disabled={props.busy || !!pending}
                  onClick={() => props.onOpen(local)}
                >
                  {local.resumeAvailable
                    ? "Open episode"
                    : media === "project-only" && !local.hasLocalProgramFile && !local.hasLocalReviewCopy
                      ? "Open project"
                      : "Open in Review"}
                  <ArrowRight size={15} />
                </button>
              ) : (
                remote && (
                  <>
                    <button
                      disabled={
                        props.busy || !!pending || !studio.downloadCloudEpisode
                      }
                      onClick={() =>
                        void download(
                          remote,
                          false,
                          false,
                          media === "project-only",
                        )
                      }
                    >
                      <Download size={15} />
                      {pending === id
                        ? "Downloading…"
                        : media === "project-only"
                          ? "Download project"
                          : "Download & edit"}
                    </button>
                    {media !== "project-only" && (
                      <button
                        title="Use a review copy when available"
                        disabled={
                          props.busy ||
                          !!pending ||
                          !studio.downloadCloudEpisode
                        }
                        onClick={() => void download(remote, false, true)}
                      >
                        Quick review
                      </button>
                    )}
                  </>
                )
              )}
              {local && remote && (
                <button
                  title={
                    media === "project-only"
                      ? "Update timeline and project files"
                      : "Download available cloud files"
                  }
                  disabled={props.busy || !!pending}
                  onClick={() =>
                    void download(remote, true, false, media === "project-only")
                  }
                >
                  <Download size={15} />
                  {media === "project-only"
                    ? "Update project files"
                    : "Download cloud files"}
                </button>
              )}
              {local && (
                <button
                  title="Delete local episode"
                  aria-label={"Delete episode " + info.title}
                  disabled={props.busy || !!pending}
                  onClick={() => props.onDelete(local)}
                >
                  <Trash2 size={15} />
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {!rows.length && !loading && !(checking && recordingsOnly) && (
        <p className="shelf-empty">
          {query.trim()
            ? "No episodes match your search."
            : "No episodes in this location."}
        </p>
      )}
      <footer>
        <span>
          {props.setupReady
            ? "Recording inputs connected"
            : "Check your recording inputs"}
        </span>
        <button onClick={props.onSetup}>
          Studio setup
          <ArrowRight size={14} />
        </button>
      </footer>
    </section>
  );
}
