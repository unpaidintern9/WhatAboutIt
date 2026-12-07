import { useMemo, useRef, useState } from "react";
import {
  applyTimelineEdit,
  getTimelineKeepRanges,
  selectTimelinePoint,
  selectTimelineTrack,
  undoTimelineEdit,
  type TimelineCaptionCue,
  type TimelineDraft,
} from "../../shared/timeline";
import { formatRecordingTime } from "../services";

interface Props {
  draft: TimelineDraft;
  onChange: (draft: TimelineDraft) => void;
  onPlay?: (start: number, end: number) => void;
  onClip?: (episodeId: string, start: number, end: number) => void;
}

export function TranscriptPassages({ draft, onChange, onPlay, onClip }: Props) {
  const [search, setSearch] = useState("");
  const [extend, setExtend] = useState(false);
  const anchor = useRef<TimelineCaptionCue | undefined>(undefined);
  const rows = useMemo(
    () => [...draft.captions].sort((a, b) => a.startMs - b.startMs),
    [draft.captions],
  );
  const query = search.trim().toLowerCase();
  const visible = rows.filter(
    (cue) => !query || cue.text.toLowerCase().includes(query),
  );
  const kept = useMemo(() => getTimelineKeepRanges(draft), [draft]);
  const selection = draft.selection;
  const start = selection?.timestampMs ?? 0,
    end = selection?.endTimestampMs ?? start;
  const selected = selection?.trackId === "program" && end > start;
  const playable =
    selected && kept.some((r) => r.startMs < end && r.endMs > start);
  const canCut =
    playable && kept.some((r) => r.startMs < start || r.endMs > end);

  function select(
    cue: TimelineCaptionCue,
    extending: boolean,
    first?: TimelineCaptionCue,
  ) {
    const previous = first ?? (extending ? anchor.current : undefined) ?? cue;
    anchor.current = previous;
    setExtend(false);
    const program = selectTimelineTrack(draft, "program");
    onChange(
      selectTimelinePoint(program, {
        source: "timeline",
        trackId: "program",
        timestampMs: Math.min(previous.startMs, cue.startMs),
        endTimestampMs: Math.max(previous.endMs, cue.endMs),
      }),
    );
  }
  return (
    <section className="transcript-passages" aria-label="Transcript editor">
      <label>
        Find dialogue
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search the transcript"
        />
      </label>
      <p className="transcript-hint">
        Select a line, then Shift-click another to select a passage.
      </p>
      <div className="transcript-actions">
        <button
          type="button"
          aria-pressed={extend}
          disabled={!selected}
          onClick={() => setExtend(!extend)}
        >
          Extend selection
        </button>
        {onPlay && (
          <button
            type="button"
            disabled={!playable}
            onClick={() => onPlay(start, end)}
          >
            Play passage
          </button>
        )}
        <button
          type="button"
          disabled={!canCut}
          onClick={() =>
            onChange(
              applyTimelineEdit(
                draft,
                "delete-section",
                new Date().toISOString(),
                "program",
              ),
            )
          }
        >
          Cut passage
        </button>
        <button
          type="button"
          disabled={
            !draft.history.length &&
            draft.editLog.at(-1)?.type !== "delete-section"
          }
          onClick={() => onChange(undoTimelineEdit(draft))}
        >
          Undo edit
        </button>
        {onClip && draft.episodeId && (
          <button
            type="button"
            disabled={!playable}
            onClick={() => onClip(draft.episodeId!, start, end)}
          >
            Make a clip
          </button>
        )}
      </div>
      {selected && (
        <small aria-live="polite">
          {formatRecordingTime(start)} – {formatRecordingTime(end)} ·{" "}
          {((end - start) / 1000).toFixed(1)} seconds selected
        </small>
      )}
      <div className="transcript-lines" aria-label="Spoken lines">
        {!visible.length && <p>No matching dialogue.</p>}
        {visible.map((cue) => {
          const retained = kept.some(
            (r) => r.startMs < cue.endMs && r.endMs > cue.startMs,
          );
          return (
            <button
              key={cue.id}
              type="button"
              data-cue={cue.id}
              className={retained ? "" : "transcript-cut"}
              aria-pressed={selected && cue.startMs < end && cue.endMs > start}
              onClick={(event) => {
                const range = window.getSelection();
                const findCue = (node: Node | null) =>
                  rows.find(
                    (row) =>
                      row.id ===
                      (node instanceof Element ? node : node?.parentElement)
                        ?.closest("[data-cue]")
                        ?.getAttribute("data-cue"),
                  );
                const from =
                    range && !range.isCollapsed
                      ? findCue(range.anchorNode)
                      : undefined,
                  to =
                    range && !range.isCollapsed
                      ? findCue(range.focusNode)
                      : undefined;
                if (from && to) {
                  select(to, false, from);
                  range?.removeAllRanges();
                } else select(cue, event.shiftKey || extend);
              }}
            >
              <time>{formatRecordingTime(cue.startMs)}</time>
              <span>{cue.speaker && <strong>{cue.speaker} · </strong>}{cue.text}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
