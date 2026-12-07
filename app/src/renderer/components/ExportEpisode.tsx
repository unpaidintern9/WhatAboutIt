import { useState, type ReactElement } from "react";
import {
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  FileArchive,
  FileAudio,
  FolderInput,
  Home,
  LoaderCircle,
  PackageOpen,
  RectangleVertical,
  ShieldCheck,
  Square,
  Video,
} from "lucide-react";
import { parseTimedCaptionDocument } from "../../shared/captions";
import {
  validClipSubtitles,
  type ClipSubtitle,
  type SocialClipOptions,
  type EditorVideoPreset,
  type ExportJob,
  type ExportMasteringMode,
  type ExportQualityPreset,
  type ExportType,
  type MediaToolsStatus,
} from "../../shared/export";
import { exportFriendlyErrorCopy, exportTypeLabels } from "../../shared/export";
import { Button } from ".";

interface ExportEpisodeProps {
  initialBrief?: string;
  initialPayoff?: string;
  selectedType: ExportType;
  qualityPreset: ExportQualityPreset;
  job?: ExportJob;
  mediaToolsStatus?: MediaToolsStatus;
  selectedRangeMs?: number;
  includeCameraMasters?: boolean;
  includeAudioMasters?: boolean;
  masteringMode?: ExportMasteringMode;
  destinationFolderPath?: string;
  editorVideoPreset?: EditorVideoPreset;
  onEditorVideoPresetChange?: (preset: EditorVideoPreset) => void;
  onTypeChange: (type: ExportType) => void;
  onQualityChange: (preset: ExportQualityPreset) => void;
  onCameraMastersChange?: (included: boolean) => void;
  onAudioMastersChange?: (included: boolean) => void;
  onMasteringModeChange?: (mode: ExportMasteringMode) => void;
  onChooseDestination?: () => void;
  hasCaptions?: boolean;
  socialCameras?: {
    id: string;
    label: string;
    positionX?: number;
    posterUrl?: string;
  }[];
  socialMicrophones?: { id: string; label: string }[];
  setupKey?: string;
  onStartExport: (clip?: SocialClipOptions) => void;
  onCancelExport: () => void;
  onOpenFolder: () => void;
  onBackToReview: () => void;
  onFinish: () => void;
}

const exportIcons: Record<ExportType, ReactElement> = {
  "full-episode-video": <Video size={24} />,
  "audio-only": <FileAudio size={24} />,
  "archive-master": <FileArchive size={24} />,
  "social-clip-placeholder": <RectangleVertical size={24} />,
  "editor-handoff": <PackageOpen size={24} />,
};

const qualityCopy: Record<
  ExportQualityPreset,
  { title: string; detail: string; badge?: string }
> = {
  standard: {
    title: "Standard",
    detail: "720p video, 48 kHz audio - quickest shareable copy",
  },
  high: {
    title: "High",
    detail: "1080p video, 320 kbps audio - best finished episode",
    badge: "Recommended",
  },
  archive: {
    title: "Archive",
    detail: "1080p near-master with 24-bit PCM audio - largest file",
  },
};

const socialQualityCopy: typeof qualityCopy = {
  standard: {
    title: "Standard",
    detail: "1080×1920 vertical video - quickest social copy",
  },
  high: {
    title: "High",
    detail: "1080×1920 vertical video - cleaner motion and detail",
    badge: "Recommended",
  },
  archive: {
    title: "Archive",
    detail: "1080×1920 vertical video - maximum quality, largest file",
  },
};

export function ExportEpisode({
  selectedType,
  initialBrief,
  initialPayoff,
  qualityPreset,
  job,
  mediaToolsStatus,
  selectedRangeMs,
  includeCameraMasters = false,
  includeAudioMasters = false,
  masteringMode = "measured",
  destinationFolderPath,
  editorVideoPreset = "compatible",
  onEditorVideoPresetChange,
  onTypeChange,
  onQualityChange,
  onCameraMastersChange,
  onAudioMastersChange,
  onMasteringModeChange,
  onChooseDestination,
  hasCaptions = false,
  socialCameras = [],
  socialMicrophones = [],
  setupKey,
  onStartExport,
  onCancelExport,
  onOpenFolder,
  onBackToReview,
  onFinish,
}: ExportEpisodeProps) {
  const isRunning = job?.status === "running" || job?.status === "queued";
  const isComplete = job?.status === "complete";
  const isError = job?.status === "error" || job?.status === "canceled";
  const progress = job?.progress ?? 0;
  const activeStage = isComplete
    ? 4
    : progress >= 85
      ? 3
      : progress >= 45
        ? 2
        : progress >= 15
          ? 1
          : 0;
  const stages = [
    "Prepare",
    "Mix sources",
    "Build video",
    "Verify file",
    "Done",
  ];
  const [clipTitle, setClipTitle] = useState("");
  const [showReelStyle,setShowReelStyle]=useState(!!initialBrief);
  const [burnCaptions, setBurnCaptions] = useState(true);
  const [savedSetup] = useState(() => {
    try {
      const saved = setupKey
        ? JSON.parse(localStorage.getItem(setupKey) ?? "null")
        : undefined;
      return saved &&
        typeof saved.pairs === "object" &&
        saved.pairs &&
        typeof saved.framing === "object" &&
        saved.framing
        ? (saved as {
            captionSpeakers?: Record<string,string>;
            pairs: Record<string, string>;
            framing: Record<string, number>;
            headroomReduction?: number;
          })
        : undefined;
    } catch {
      return undefined;
    }
  });
  const [clipCamera, setClipCamera] = useState(
    savedSetup ? "follow-speakers" : "",
  );
  const [cameraByMic, setCameraByMic] = useState<Record<string, string>>(
    savedSetup?.pairs ?? {},
  );
  const [framing, setFraming] = useState<Record<string, number>>(
    savedSetup?.framing ?? {},
  );
  const [headroomReduction,setHeadroomReduction]=useState(Math.max(0,Math.min(6,Number(savedSetup?.headroomReduction) || (savedSetup?.headroomReduction===0?0:3))));
  const [showSpeakerNames,setShowSpeakerNames]=useState(true);
  const [captionSpeakers,setCaptionSpeakers]=useState<Record<string,string>>(()=>Object.fromEntries(socialMicrophones.map(mic=>[mic.id,savedSetup?.captionSpeakers?.[mic.id]??mic.label.replace(/ mic$/i,"")])));
  const [centerPortraitFaces,setCenterPortraitFaces]=useState(!!initialBrief && !/\b(?:no|skip|without) (?:face )?centering\b/i.test(initialBrief));
  const [portrait4k, setPortrait4k] = useState(!!initialBrief && !/\b(?:1080p|720p|(?:no|skip|without) (?:4k|uhd))\b/i.test(initialBrief));
  const [rememberSetup, setRememberSetup] = useState(true);
  const [subtitles, setSubtitles] = useState<ClipSubtitle[]>();
  const [subtitleStatus, setSubtitleStatus] = useState("");
  async function loadSubtitles(file?: File) {
    if (!file || !selectedRangeMs) return;
    try {
      if (file.size > 1_000_000)
        throw Error("Choose a subtitle file smaller than 1 MB.");
      const cues = parseTimedCaptionDocument(await file.text());
      if (!validClipSubtitles(cues, selectedRangeMs))
        throw Error(
          "Use non-overlapping subtitles timed from the beginning of this clip.",
        );
      setSubtitles(cues);
      setSubtitleStatus(file.name + " · " + cues.length + " subtitles");
    } catch (error) {
      setSubtitleStatus(
        error instanceof Error
          ? error.message
          : "Could not read clip subtitles.",
      );
    }
  }
  const speakerRoutes = socialMicrophones.flatMap((mic) => {
    const cameraId = cameraByMic[mic.id];
    return socialCameras.some((camera) => camera.id === cameraId)
      ? [{ microphoneId: mic.id, cameraId }]
      : [];
  });
  const followSpeakers =
    selectedType === "social-clip-placeholder" &&
    clipCamera === "follow-speakers";
  const routesIncomplete =
    followSpeakers &&
    (speakerRoutes.length < 2 ||
      new Set(speakerRoutes.map((route) => route.cameraId)).size !==
        speakerRoutes.length);
  const socialClipNeedsRange =
    selectedType === "social-clip-placeholder" && !selectedRangeMs;
  const isEditorHandoff = selectedType === "editor-handoff";
  const handoffNeedsDestination = isEditorHandoff && !destinationFolderPath;

  const renderFormat = (type: ExportType) => {
    const option = exportTypeLabels[type];
    const selected = selectedType === type;
    return (
      <button
        type="button"
        className={`export-option-card ${selected ? "selected" : ""}`}
        disabled={option.locked || isRunning}
        onClick={() => onTypeChange(type)}
        key={type}
      >
        {exportIcons[type]}
        <strong>{option.title}</strong>
        <span>{option.description}</span>
      </button>
    );
  };

  return (
    <section className="export-screen">
      <div className="export-hero">
        <div>
          <p className="signature">Save a finished copy</p>
          <h2>Export your episode</h2>
          <p className="soft-copy">
            Your original recording stays safe. Every export gets its own dated
            folder with its media and notes together.
          </p>
        </div>
        <div className="original-safe-badge">
          <ShieldCheck size={30} />
          <span>Your original recording stays safe</span>
        </div>
      </div>

      <section className="export-option-grid" aria-label="Export options">
        {(
          ["full-episode-video", "audio-only", "editor-handoff"] as ExportType[]
        ).map(renderFormat)}
      </section>

      <details
        className="export-more-formats"
        open={
          selectedType === "archive-master" ||
          selectedType === "social-clip-placeholder"
        }
      >
        <summary>More formats: archive & social clips</summary>
        <div className="export-option-grid">
          {(["archive-master", "social-clip-placeholder"] as ExportType[]).map(
            renderFormat,
          )}
        </div>
      </details>

      <section className="export-settings-panel">
        <div>
          <p className="signature">Keep it simple</p>
          <h3>Quality</h3>
          <p className="soft-copy">
            {isEditorHandoff
              ? "Build one organized folder an outside editor can open in nearly any modern editing program."
              : "High is the best finished episode. Extra source masters are optional, so a normal export stays fast and compact."}
          </p>
        </div>
        {isEditorHandoff ? (
          <div className="editor-handoff-settings">
            <div className="editor-handoff-summary">
              <strong>Universal editor package</strong>
              <span>
                Full-length Program and camera files at source resolution and
                frame rate
              </span>
              <span>
                48 kHz, 24-bit WAV microphone files with original channels
              </span>
              <span>
                Reference edit, captions, markers, sync map, README, and SHA-256
                checksums
              </span>
              <span>
                Includes media and edit notes; rebuild the timeline in your
                editor using the reference edit.
              </span>
            </div>
            <div
              className="quality-preset-row"
              aria-label="Editor source video format"
            >
              <button
                type="button"
                aria-pressed={editorVideoPreset === "compatible"}
                className={editorVideoPreset === "compatible" ? "selected" : ""}
                disabled={isRunning}
                onClick={() => onEditorVideoPresetChange?.("compatible")}
              >
                <strong>
                  Compatible MP4<small>Recommended for sharing</small>
                </strong>
                <span>
                  Smaller H.264 files for Premiere, Resolve, Final Cut, or
                  CapCut.
                </span>
              </button>
              <button
                type="button"
                aria-pressed={editorVideoPreset === "prores"}
                className={editorVideoPreset === "prores" ? "selected" : ""}
                disabled={isRunning}
                onClick={() => onEditorVideoPresetChange?.("prores")}
              >
                <strong>ProRes 422 MOV</strong>
                <span>
                  Smoother scrubbing in Premiere, Resolve, and Final Cut. Much
                  larger files; choose MP4 for CapCut.
                </span>
              </button>
            </div>
            <div className="editor-handoff-destination">
              <span>
                <strong>Save destination</strong>
                <small>
                  {destinationFolderPath ??
                    "Choose an external drive, shared folder, or transfer folder."}
                </small>
              </span>
              <Button
                variant={destinationFolderPath ? "secondary" : "primary"}
                icon={<FolderInput size={18} />}
                onClick={onChooseDestination}
              >
                {destinationFolderPath
                  ? "Change destination"
                  : "Choose destination"}
              </Button>
            </div>
          </div>
        ) : null}
        {selectedType === "social-clip-placeholder" ? (
          <p
            className={
              socialClipNeedsRange
                ? "media-tools-status needs-setup"
                : "media-tools-status ready"
            }
            role="status"
          >
            {socialClipNeedsRange
              ? "Go back to Review and drag across the Program timeline to choose the clip."
              : `Selected clip: ${(selectedRangeMs! / 1000).toFixed(1)} seconds · 1080×1920 vertical video`}
          </p>
        ) : null}
        {selectedType === "social-clip-placeholder" && (
          <label>
            Clip name
            <input
              type="text"
              value={clipTitle}
              maxLength={80}
              placeholder="Name your reel"
              disabled={isRunning}
              onChange={(e) => setClipTitle(e.target.value)}
            />
          </label>
        )}
        {selectedType === "social-clip-placeholder" &&
          socialCameras.length > 0 && (
            <label>
              Camera for this clip
              <select
                value={clipCamera}
                disabled={isRunning}
                onChange={(event) => setClipCamera(event.target.value)}
              >
                <option value="">Use episode camera cuts</option>
                {socialMicrophones.length >= 2 && socialCameras.length >= 2 && (
                  <option value="follow-speakers">Follow the speaker</option>
                )}
                {socialCameras.map((camera) => (
                  <option key={camera.id} value={camera.id}>
                    {camera.label}
                  </option>
                ))}
              </select>
            </label>
          )}
        {selectedType === "social-clip-placeholder" && socialMicrophones.length>=2 && (hasCaptions || subtitles) && (
          <details><summary>Caption speakers</summary>
            <label><input type="checkbox" checked={showSpeakerNames} onChange={e=>setShowSpeakerNames(e.target.checked)} /> Show who is speaking</label>
            {showSpeakerNames && socialMicrophones.map(mic=><label key={mic.id}>{mic.label}<input aria-label={mic.label+" caption name"} value={captionSpeakers[mic.id]??""} maxLength={40} onChange={e=>setCaptionSpeakers({...captionSpeakers,[mic.id]:e.target.value})} /></label>)}
          </details>
        )}
        {followSpeakers && (
          <fieldset className="clip-speaker-routes">
            <legend>Which camera shows each speaker?</legend>
            {socialMicrophones.map((mic) => {
              const camera = socialCameras.find(item => item.id === cameraByMic[mic.id]);
              return <label key={mic.id}>
                {camera?.posterUrl && <img className="speaker-camera-preview" src={camera.posterUrl} alt="" />}
                {mic.label}
                <select
                  disabled={isRunning}
                  value={cameraByMic[mic.id] ?? ""}
                  onChange={(event) =>
                    setCameraByMic({
                      ...cameraByMic,
                      [mic.id]: event.target.value,
                    })
                  }
                >
                  <option value="">Choose a camera</option>
                  {socialCameras.map((camera) => (
                    <option key={camera.id} value={camera.id}>
                      {camera.label}
                    </option>
                  ))}
                </select>
              </label>;
            })}
            {setupKey && (
              <label>
                <input
                  type="checkbox"
                  disabled={isRunning}
                  checked={rememberSetup}
                  onChange={(e) => setRememberSetup(e.target.checked)}
                />{" "}
                Remember these pairs and framing for this episode
              </label>
            )}
            {routesIncomplete && (
              <small>
                Pair at least two microphones with different cameras.
              </small>
            )}
          </fieldset>
        )}
        {selectedType === "social-clip-placeholder" &&
          socialCameras.length > 0 && (
            <details className="clip-framing">
              <summary>Adjust portrait framing</summary>
              <label><input type="checkbox" checked={centerPortraitFaces} disabled={isRunning} onChange={e=>setCenterPortraitFaces(e.target.checked)} /> Center each speaker from the footage</label>
              <label>Reduce headroom · {headroomReduction}%
                <input type="range" aria-label="Reduce headroom" min="0" max="6" step="0.5" value={headroomReduction} disabled={isRunning} onChange={e=>setHeadroomReduction(Number(e.target.value))}/>
                <small>Moves the picture up at its current size.</small>
              </label>
              <div>
                {socialCameras
                  .filter((camera) =>
                    followSpeakers
                      ? speakerRoutes.some((r) => r.cameraId === camera.id)
                      : !clipCamera || clipCamera === camera.id,
                  )
                  .map((camera) => {
                    const value = framing[camera.id] ?? camera.positionX ?? 0;
                    return (
                      <label key={camera.id}>
                        {camera.label}
                        {camera.posterUrl && (
                          <span className="clip-framing-preview">
                            <img src={camera.posterUrl} alt={camera.label + " portrait crop"}
                              style={{objectPosition:(value+100)/2+"% center",transform:"translateY(-"+headroomReduction+"%)"}} />
                            {headroomReduction>0 && <img src={camera.posterUrl} alt="" aria-hidden="true"
                              style={{objectPosition:(value+100)/2+"% center",transform:"translateY("+(100-headroomReduction)+"%) scaleY(-1)"}} />}
                          </span>
                        )}
                        <input
                          aria-label={camera.label + " horizontal framing"}
                          type="range"
                          min="-100"
                          max="100"
                          value={value}
                          disabled={isRunning}
                          onChange={(e) =>
                            setFraming({
                              ...framing,
                              [camera.id]: Number(e.target.value),
                            })
                          }
                        />
                      </label>
                    );
                  })}
              </div>
            </details>
          )}
        {selectedType === "social-clip-placeholder" && !!selectedRangeMs && (
          <details className="clip-subtitles">
            <summary>Clip subtitles</summary>
            <label>
              Import SRT or WebVTT for this clip
              <input
                type="file"
                accept=".srt,.vtt"
                disabled={isRunning}
                onChange={(event) => {
                  void loadSubtitles(event.target.files?.[0]);
                  event.target.value = "";
                }}
              />
            </label>
            <small>
              Time subtitles from the beginning of the finished clip. Your
              episode transcript stays intact.
            </small>
            {subtitleStatus && <p role="status">{subtitleStatus}</p>}
            {subtitles && (
              <button
                type="button"
                disabled={isRunning}
                onClick={() => {
                  setSubtitles(undefined);
                  setSubtitleStatus("");
                }}
              >
                Use episode captions
              </button>
            )}
          </details>
        )}
        {selectedType === "social-clip-placeholder" &&
          (hasCaptions || subtitles) && (
            <label>
              <input
                type="checkbox"
                checked={burnCaptions}
                disabled={isRunning}
                onChange={(event) => setBurnCaptions(event.target.checked)}
              />{" "}
              Show captions on video
            </label>
          )}
        {selectedType === "social-clip-placeholder" && (
          <label>
            <input type="checkbox" checked={portrait4k} disabled={isRunning} onChange={e=>setPortrait4k(e.target.checked)} />
            4K portrait · 2160 × 3840
            <small>Upscales lower-resolution camera footage.</small>
          </label>
        )}
        {selectedType==="social-clip-placeholder" && <label><input type="checkbox" checked={showReelStyle} disabled={isRunning} onChange={e=>setShowReelStyle(e.target.checked)}/> Natural · Pink punchline <small>Original skin texture, calibrated lighting where available, and pink emphasis on a verified payoff.</small></label>}
        {!isEditorHandoff ? (
          <div className="quality-preset-row" aria-label="Quality preset">
            {(["standard", "high", "archive"] as ExportQualityPreset[]).map(
              (preset) => {
                const copy =
                  selectedType === "social-clip-placeholder"
                    ? socialQualityCopy[preset]
                    : qualityCopy[preset];
                return (
                  <button
                    type="button"
                    className={qualityPreset === preset ? "selected" : ""}
                    disabled={isRunning}
                    onClick={() => onQualityChange(preset)}
                    key={preset}
                  >
                    <strong>
                      {copy.title}
                      {copy.badge ? <small>{copy.badge}</small> : null}
                    </strong>
                    <span>{portrait4k && selectedType === "social-clip-placeholder" ? copy.detail.replace("1080×1920","2160×3840") : copy.detail}</span>
                  </button>
                );
              },
            )}
          </div>
        ) : null}
        {!isEditorHandoff &&
          (selectedType === "full-episode-video" ||
            selectedType === "archive-master") && (
            <details className="export-extra-disclosure">
              <summary>Advanced: extra source files</summary>
              <div
                className="export-extra-options"
                aria-label="Additional export files"
              >
                {selectedType === "full-episode-video" && (
                  <label>
                    <input
                      type="checkbox"
                      disabled={isRunning}
                      checked={includeCameraMasters}
                      onChange={(event) =>
                        onCameraMastersChange?.(event.target.checked)
                      }
                    />
                    <span>
                      <strong>Camera masters</strong>
                      <small>
                        Separate edited video for every camera and its routed
                        microphone. Slowest and largest.
                      </small>
                    </span>
                  </label>
                )}
                <label>
                  <input
                    type="checkbox"
                    disabled={isRunning}
                    checked={includeAudioMasters}
                    onChange={(event) =>
                      onAudioMastersChange?.(event.target.checked)
                    }
                  />
                  <span>
                    <strong>24-bit audio masters</strong>
                    <small>
                      Separate WAV files for later remixing or archiving.
                    </small>
                  </span>
                </label>
              </div>
            </details>
          )}
        {!isEditorHandoff ? (
          <div className="export-mastering-choice">
            <span>
              <strong>Podcast loudness</strong>
              <small>
                Measured mastering analyzes the complete mix before applying the
                final level.
              </small>
            </span>
            <div
              className="inspector-segmented"
              aria-label="Podcast loudness processing"
            >
              <button
                type="button"
                className={masteringMode === "measured" ? "selected" : ""}
                disabled={isRunning}
                onClick={() => onMasteringModeChange?.("measured")}
              >
                Measured
              </button>
              <button
                type="button"
                className={masteringMode === "fast" ? "selected" : ""}
                disabled={isRunning}
                onClick={() => onMasteringModeChange?.("fast")}
              >
                Fast
              </button>
            </div>
          </div>
        ) : null}
      </section>

      <div
        className="export-ready-summary"
        role="region"
        aria-label="Export summary"
      >
        <div>
          <strong>{exportTypeLabels[selectedType].title}</strong>
          <span>
            {isEditorHandoff
              ? `Source format: ${editorVideoPreset === "prores" ? "ProRes MOV" : "Compatible MP4"}`
              : `Quality: ${qualityPreset}`}{" "}
            ·{" "}
            {isEditorHandoff
              ? (destinationFolderPath ?? "Choose a destination")
              : "Saved in this episode’s Exports folder"}
          </span>
          <small>
            {isEditorHandoff
              ? "Includes original source channels and a reference edit"
              : `${includeCameraMasters ? "Camera masters included · " : ""}${includeAudioMasters ? "Audio masters included · " : ""}Originals stay unchanged`}
          </small>
        </div>
        {isEditorHandoff && !destinationFolderPath ? (
          <Button onClick={onChooseDestination}>Choose destination</Button>
        ) : null}
        <Button
          variant="primary"
          disabled={
            isRunning ||
            socialClipNeedsRange ||
            routesIncomplete ||
            handoffNeedsDestination
          }
          onClick={() => {
            if (selectedType !== "social-clip-placeholder") {
              onStartExport();
              return;
            }
            if (setupKey && followSpeakers) {
              try {
                if (rememberSetup)
                  localStorage.setItem(
                    setupKey,
                    JSON.stringify({ pairs: cameraByMic, framing, headroomReduction, captionSpeakers }),
                  );
                else localStorage.removeItem(setupKey);
              } catch {
                /* The clip can still be exported in a read-only profile. */
              }
            }
            onStartExport({
              title: clipTitle.trim(),
              cameraId: socialCameras.some((camera) => camera.id === clipCamera)
                ? clipCamera
                : undefined,
              burnCaptions: !!(hasCaptions || subtitles) && burnCaptions,
              speakerRoutes: followSpeakers ? speakerRoutes : undefined,
              framing,
              portrait4k,
              showReelStyle,
              captionPayoff:initialPayoff,
              centerPortraitFaces,
              captionSpeakers: showSpeakerNames && socialMicrophones.length>=2 && (hasCaptions || subtitles) ? captionSpeakers : undefined,
              headroomReduction,
              subtitles,
            });
          }}
        >
          {isRunning
            ? "Exporting…"
            : isEditorHandoff
              ? "Build editor handoff"
              : isComplete
                ? "Export again"
                : "Export"}
        </Button>
      </div>

      <section
        className={`export-progress-panel ${!job && mediaToolsStatus?.ready ? "ready-state" : ""}`}
      >
        <div className="panel-heading">
          <h3>
            {isComplete
              ? "Export complete"
              : isRunning
                ? "Exporting your episode"
                : isError
                  ? "Something needs attention before export"
                  : "Ready to export"}
          </h3>
          {isComplete ? (
            <CheckCircle2 size={24} />
          ) : isRunning ? (
            <LoaderCircle className="export-spinner" size={24} />
          ) : (
            <ShieldCheck size={24} />
          )}
        </div>
        <p
          className={`media-tools-status ${mediaToolsStatus?.ready ? "ready" : "needs-setup"}`}
        >
          {mediaToolsStatus?.message ?? "Checking local media tools..."}
        </p>
        <div className="export-stage-strip" aria-label="Export stages">
          {stages.map((stage, index) => (
            <span
              className={
                index < activeStage || isComplete
                  ? "complete"
                  : index === activeStage && isRunning
                    ? "active"
                    : ""
              }
              key={stage}
            >
              {index < activeStage || isComplete ? (
                <CheckCircle2 size={15} />
              ) : (
                <i>{index + 1}</i>
              )}
              {stage}
            </span>
          ))}
        </div>
        <div
          className={`export-progress-bar ${isRunning ? "running" : ""}`}
          role="progressbar"
          aria-label="Export progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={job?.progress ?? 0}
        >
          <span style={{ width: `${job?.progress ?? 0}%` }} />
        </div>
        <div className="export-live-status" role="status" aria-live="polite">
          <strong>
            {isRunning ? `${job?.progress ?? 0}%` : isComplete ? "100%" : ""}
          </strong>
          <span>
            {job?.error
              ? exportFriendlyErrorCopy[job.error]
              : (job?.message ?? "Save a finished copy")}
          </span>
        </div>
        {isComplete && job?.playbackUrl && (
          <video
            className="export-reel-player"
            aria-label="Exported social clip"
            src={job.playbackUrl}
            controls
            playsInline
            preload="metadata"
          />
        )}
        {job?.outputFolder ? (
          <p className="soft-copy">
            <strong>Export folder: </strong>
            {job.outputFolder}
          </p>
        ) : null}
        {isComplete &&
          job?.outputFileNames &&
          job.outputFileNames.length > 1 && (
            <div className="export-output-summary">
              <strong>Your export includes</strong>
              {job.outputFileNames.map((fileName) => (
                <span key={fileName}>{fileName}</span>
              ))}
            </div>
          )}
        <div className="export-actions">
          <Button
            variant="secondary"
            icon={<Square size={18} />}
            disabled={!isRunning}
            onClick={onCancelExport}
          >
            Cancel export
          </Button>
          <Button
            variant={isComplete ? "primary" : "secondary"}
            icon={<ExternalLink size={18} />}
            disabled={!isComplete}
            onClick={onOpenFolder}
          >
            Open export folder
          </Button>
          <Button
            variant="secondary"
            icon={<ArrowLeft size={18} />}
            disabled={isRunning}
            onClick={onBackToReview}
          >
            Back to Review
          </Button>
          <Button
            variant="secondary"
            icon={<Home size={18} />}
            disabled={!isComplete}
            onClick={onFinish}
          >
            Finish
          </Button>
        </div>
      </section>
    </section>
  );
}
