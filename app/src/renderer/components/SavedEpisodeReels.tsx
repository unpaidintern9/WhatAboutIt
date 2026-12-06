import { useEffect, useState } from "react";
import type { SavedSocialClip } from "../../shared/export";

export function SavedEpisodeReels({
  episodeId,
  onSource,
  onPlay,
}: {
  episodeId: string;
  onSource: (start: number, end: number) => void;
  onPlay: () => void;
}) {
  const [clips, setClips] = useState<SavedSocialClip[]>([]);
  const [selected, setSelected] = useState("");
  const [name, setName] = useState("");
  const [message, setMessage] = useState("Loading clips…");
  const [renaming, setRenaming] = useState(false);
  useEffect(() => {
    let live = true;
    window.studio
      ?.listSavedSocialClips?.(episodeId)
      .then((items) => {
        if (!live) return;
        setClips(items);
        setSelected(items[0]?.folder ?? "");
        setMessage(
          items.length ? "" : "Your Social Clip exports will appear here.",
        );
      })
      .catch(() => {
        if (live) setMessage("Studio couldn’t open this episode’s exports.");
      });
    return () => {
      live = false;
    };
  }, [episodeId]);
  const clip = clips.find((item) => item.folder === selected);
  const [savingRating,setSavingRating] = useState(false);
  async function rate(rating: "more" | "less") {
    if (!clip || savingRating || !window.studio?.rateSavedSocialClip) return;
    const next = clip.rating === rating ? null : rating;
    setSavingRating(true);
    try {
      await window.studio.rateSavedSocialClip(episodeId,clip.folder,next);
      setClips(old => old.map(item => item.folder === clip.folder ? {...item,rating:next ?? undefined} : item));
      setMessage(next ? "Feedback saved for future highlight picks." : "Feedback removed.");
    } catch {
      setMessage("Couldn’t save feedback. Choose a reel with saved captions.");
    } finally { setSavingRating(false); }
  }
  async function rename() {
    if (!clip || !name.trim() || !window.studio?.renameSavedSocialClip) return;
    try {
      const title = await window.studio.renameSavedSocialClip(
        episodeId,
        clip.folder,
        name,
      );
      setClips((items) =>
        items.map((item) =>
          item.folder === clip.folder ? { ...item, title } : item,
        ),
      );
      setRenaming(false);
      setMessage("");
    } catch {
      setMessage("Couldn’t save the clip name. Try again.");
    }
  }
  return (
    <section
      className="review-panel-content saved-episode-reels"
      aria-label="Saved reels"
    >
      <h3>Saved reels</h3>
      {message && <p role="status">{message}</p>}
      {clips.length > 0 && (
        <ul>
          {clips.map((item) => (
            <li key={item.folder}>
              <button
                type="button"
                aria-pressed={item.folder === selected}
                onClick={() => {
                  setSelected(item.folder);
                  setRenaming(false);
                  setMessage("");
                }}
              >
                {item.title}
              </button>
            </li>
          ))}
        </ul>
      )}
      {clip && (
        <>
          <video
            key={clip.folder}
            controls
            playsInline
            preload="metadata"
            onPlay={onPlay}
            aria-label={"Preview " + clip.title}
            src={clip.playbackUrl}
          />
          <div className="transcript-actions">
            {clip.sourceRange && (
              <button
                type="button"
                onClick={() =>
                  onSource(clip.sourceRange!.startMs, clip.sourceRange!.endMs)
                }
              >
                Open source passage
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                void window.studio
                  ?.openExportFolder(episodeId, clip.outputFolder)
                  .catch(() => setMessage("Couldn’t open the export folder."));
              }}
            >
              Open folder
            </button>
            <button
              type="button"
              onClick={() => {
                setRenaming(!renaming);
                setName(clip.title);
              }}
            >
              Rename clip
            </button>
          </div>
          {clip.sourceRange && window.studio?.rateSavedSocialClip && (
            <div className="transcript-actions" role="group" aria-label="Teach highlight selection">
              <button type="button" disabled={savingRating} aria-pressed={clip.rating==="more"} onClick={()=>void rate("more")}>More like this</button>
              <button type="button" disabled={savingRating} aria-pressed={clip.rating==="less"} onClick={()=>void rate("less")}>Fewer like this</button>
            </div>
          )}
          {renaming && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void rename();
              }}
            >
              <label>
                Clip name
                <input
                  autoFocus
                  maxLength={80}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <button type="submit" disabled={!name.trim()}>
                Save name
              </button>
            </form>
          )}
        </>
      )}
    </section>
  );
}
