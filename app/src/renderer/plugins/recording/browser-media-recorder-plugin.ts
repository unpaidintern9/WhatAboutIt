import { writeRuntimeDiagnostic } from "../../services/runtime-diagnostics";
import { recordingWriteFailureMessage } from "../../../shared/recording";
import { MediaClock } from "../../../shared/media-clock";
import { microphoneSlots } from "../../../shared/audio-tracks";
import { PcmTrackRecorder, type CaptureRecorder } from "./pcm-track-recorder";
import type { RecordingEngineHealth, RecordingEnginePlugin, RecordingStartRequest } from "./types";
import type { RecordingMediaTarget, RecordingSession, RecordingTrackKind, RecordingTrackSaveInput, RecordingTrackSlot } from "../../../shared/recording";
import type { DeviceDefaults, MicrophoneInputChannel, MicrophoneSlotKey } from "../../../shared/types";
import { normalizeSharedMicrophoneRoutes, getMicrophoneRoutingIssue } from "../../../shared/device-config";
import {
  connectInputChannelSource,
  createStudioAudioContext,
  getAudioStreamDiagnostics,
  openAudioStreamWithFallback,
  stopStudioMediaStream
} from "../audio/studio-audio";

interface ActiveTrackRecorder {
  slot: RecordingTrackSlot;
  kind: RecordingTrackKind;
  recorder: CaptureRecorder;
  stream: MediaStream;
  chunks: Blob[];
  writeQueue: Promise<void>;
  startedAtMs: number;
  sequence: number;
  bytesWritten: number;
  pendingBytes: number;
  queueDepth: number;
  peakPendingBytes: number;
  lastChunkAt?: string;
  writeError?: string;
  pendingWriteTimedOut?: boolean;
  clock: MediaClock;
}

interface ProgramAudioBridge {
  audioContext: AudioContext;
  destination: MediaStreamAudioDestinationNode;
  silenceOscillator: OscillatorNode;
  silenceGain: GainNode;
  inputStream?: MediaStream;
  route?: { disconnect: () => void };
  connected: boolean;
}

interface SharedMicrophoneRouter {
  deviceId: string;
  audioContext: AudioContext;
  inputStream: MediaStream;
  source: MediaStreamAudioSourceNode;
  channelCount?: number;
  routes: Map<MicrophoneInputChannel, {
    destination: MediaStreamAudioDestinationNode;
    route: ReturnType<typeof connectInputChannelSource>;
  }>;
}

export interface BrowserMediaRecorderStreamResolver {
  getCameraStream?: (deviceId?: string) => MediaStream | undefined;
  getMicrophoneStream?: (deviceId?: string) => MediaStream | undefined;
}

export class BrowserMediaRecorderPlugin implements RecordingEnginePlugin {
  private recorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private chunks: Blob[] = [];
  private trackRecorders: ActiveTrackRecorder[] = [];
  private trackResults: RecordingTrackSaveInput[] = [];
  private expectedCameraTracks = 0;
  private expectedAudioTracks = 0;
  private practiceActive = false;
  private programMicSlot: RecordingTrackSlot = "morganMic";
  private diskSession?: RecordingSession;
  private programWriteQueue: Promise<void> = Promise.resolve();
  private programStartedAtMs = 0;
  private programSequence = 0;
  private programBytesWritten = 0;
  private programPendingBytes = 0;
  private programQueueDepth = 0;
  private programPeakPendingBytes = 0;
  private programLastChunkAt?: string;
  private programWriteError?: string;
  private captureGeneration = 0;
  private fatalError?: string;
  private backupWarning?: string;
  private mirrorCamera1 = false;
  private programClock = new MediaClock();
  private programAudioBridge?: ProgramAudioBridge;
  private programAudioReady?: Promise<boolean>;
  private sharedMicrophoneRouters = new Map<string, SharedMicrophoneRouter>();
  private sharedMicrophoneOpenPromises = new Map<string, Promise<SharedMicrophoneRouter>>();
  private captureDefaults?: DeviceDefaults;
  private mutedMicrophones = new Set<MicrophoneSlotKey>();

  constructor(private readonly streams: BrowserMediaRecorderStreamResolver = {}) {}

  setMicrophoneMuted(slot: MicrophoneSlotKey, muted: boolean) {
    if (muted) this.mutedMicrophones.add(slot);
    else this.mutedMicrophones.delete(slot);
    for (const router of this.sharedMicrophoneRouters.values()) {
      for (const [channel, { route }] of router.routes) route.output.gain.value = this.isMicrophoneRouteMuted(router.deviceId, channel) ? 0 : 1;
    }
  }

  private isMicrophoneRouteMuted(deviceId: string, channel: MicrophoneInputChannel) {
    return [...this.mutedMicrophones].some((slot) => this.captureDefaults?.microphones[slot] === deviceId && (this.captureDefaults.microphoneChannels?.[slot] ?? "mix") === channel);
  }

  async start(request: RecordingStartRequest) {
    await this.shutdown();
    const generation = ++this.captureGeneration;
    this.fatalError = undefined;
    this.backupWarning = undefined;
    this.programClock = new MediaClock();
    this.mirrorCamera1 = false;
    const normalizedRequest = {
      ...request,
      deviceDefaults: normalizeSharedMicrophoneRoutes(request.deviceDefaults)
    };
    this.captureDefaults = normalizedRequest.deviceDefaults;

    if (request.practice) {
      this.chunks = [];
      this.trackResults = [];
      this.practiceActive = true;
      return;
    }

    const routingIssue = getMicrophoneRoutingIssue(normalizedRequest.deviceDefaults);
    if (routingIssue) throw new Error(routingIssue);

    this.expectedCameraTracks = Object.values(normalizedRequest.deviceDefaults.cameras).filter(Boolean).length;
    this.expectedAudioTracks = Object.values(normalizedRequest.deviceDefaults.microphones).filter(Boolean).length;
    this.diskSession = normalizedRequest.session && window.studio.beginRecordingMedia && window.studio.appendRecordingChunk
      ? { ...normalizedRequest.session, folderPath: normalizedRequest.session.captureFolderPath ?? normalizedRequest.session.folderPath }
      : undefined;
    this.mirrorCamera1 = Boolean(this.diskSession && request.deviceDefaults.cameras.camera1);
    if (this.diskSession) await window.studio.beginRecordingMedia?.(this.diskSession.folderPath);

    if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera needs attention");
    const videoDeviceId = normalizedRequest.deviceDefaults.cameras.camera1;
    const programMicSlot = normalizedRequest.deviceDefaults.cameraMicrophones?.camera1 ?? "morganMic";
    this.programMicSlot = programMicSlot;
    const audioDeviceId = normalizedRequest.deviceDefaults.microphones[programMicSlot] ?? normalizedRequest.deviceDefaults.microphones.morganMic;
    const audioChannel = normalizedRequest.deviceDefaults.microphoneChannels?.[programMicSlot] ?? "mix";

    try {
      this.stream = await this.openProgramStream(videoDeviceId, audioDeviceId, audioChannel, generation);
    } catch (error) {
      const message = String(error);
      if (message.includes("audio") || message.includes("microphone")) throw new Error("Mic needs attention", { cause: error });
      throw new Error("Camera needs attention", { cause: error });
    }

    try {
      await configureCaptureVideo(this.stream, normalizedRequest.deviceDefaults.captureQuality);
      this.chunks = [];
      this.recorder = new MediaRecorder(this.stream, recorderOptions("video", normalizedRequest.deviceDefaults.captureQuality));
      this.recorder.ondataavailable = (event) => {
        if (event.data.size > 0) { this.programClock.observe(event.timecode, performance.now()); this.queueProgramChunk(event.data, this.recorder?.mimeType || "video/webm"); }
      };
      const preparedSlots = await this.prepareLiveTrackRecorders(normalizedRequest);
      const synchronizedStartMs = Date.now();
      this.programStartedAtMs = synchronizedStartMs;
      this.recorder.start(1000);
      for (const trackRecorder of this.trackRecorders) startTrackRecorder(trackRecorder, synchronizedStartMs);

      // Sources already opened by Setup/meters are armed before the common
      // start barrier. Only sleeping or unavailable optional endpoints attach
      // later, and their real start timestamps are persisted for alignment.
      void this.startTrackRecorders(normalizedRequest, generation, preparedSlots);
    } catch (error) {
      this.stopStream();
      this.resetRecorder();
      throw error;
    }

  }

  getHealth(): RecordingEngineHealth {
    const timingFailure = this.trackRecorders.find((track) => (track.recorder.timingErrorMs ?? 0) > 750);
    if (timingFailure) this.fatalError = "Audio capture is falling behind the recording clock. Recording was paused to protect your episode. Close other apps and run a short setup test before resuming.";
    const activeStates = new Set(["recording", "paused"]);
    const now = Date.now();
    const programRecorderActive = Boolean(this.recorder && activeStates.has(this.recorder.state) && streamIsLive(this.stream));
    const programFirstChunkReceived = this.programBytesWritten > 0;
    const programSourceActive = this.practiceActive || sourceIsWriting(programRecorderActive, programFirstChunkReceived, this.programLastChunkAt, this.programStartedAtMs, now);
    const sources = [
      {
        target: "program" as const,
        kind: "program" as const,
        videoSize: videoSize(this.stream),
        active: programSourceActive,
        firstChunkReceived: this.practiceActive || programFirstChunkReceived,
        bytesWritten: this.programBytesWritten,
        pendingBytes: this.programPendingBytes,
        queueDepth: this.programQueueDepth,
        peakPendingBytes: this.programPeakPendingBytes,
        lastChunkAt: this.programLastChunkAt,
        message: this.programWriteError ?? sourceHealthMessage(programRecorderActive, programFirstChunkReceived, programSourceActive)
      },
      ...this.trackRecorders.map((track) => {
        const recorderActive = activeStates.has(track.recorder.state) && streamIsLive(track.stream);
        const firstChunkReceived = track.bytesWritten > 0;
        const active = sourceIsWriting(recorderActive, firstChunkReceived, track.lastChunkAt, track.startedAtMs, now);
        return {
          target: track.slot,
          kind: track.kind,
          videoSize: track.kind === "camera" ? videoSize(track.stream) : undefined,
          active,
          firstChunkReceived,
          bytesWritten: track.bytesWritten,
          pendingBytes: track.pendingBytes,
          queueDepth: track.queueDepth,
          peakPendingBytes: track.peakPendingBytes,
          lastChunkAt: track.lastChunkAt,
          message: track.writeError ?? sourceHealthMessage(recorderActive, firstChunkReceived, active),
          audioClockLagMs: track.kind === "audio" ? Math.round(track.recorder.timingErrorMs ?? 0) : undefined,
          clockDriftPpm: Math.round(((track.recorder.clockRateRatio ?? track.clock.rateRatio) / this.programClock.rateRatio - 1) * 1_000_000)
        };
      })
    ];
    const sourceWarnings = sources.filter((source) => !source.active || source.message.includes("failed")).map((source) => `${source.target}: ${source.message}`);
    const recentTimestamps = sources.map((source) => source.lastChunkAt ? new Date(source.lastChunkAt).getTime() : undefined).filter((timestamp): timestamp is number => timestamp !== undefined);
    if (recentTimestamps.length > 1 && Math.max(...recentTimestamps) - Math.min(...recentTimestamps) > 2500) {
      sourceWarnings.push("Camera and audio chunk timing has drifted by more than 2.5 seconds.");
    }
    for (const source of sources) {
      if ((source.pendingBytes ?? 0) >= RECORDING_QUEUE_WARNING_BYTES || (source.queueDepth ?? 0) >= RECORDING_QUEUE_WARNING_CHUNKS) {
        sourceWarnings.push(`${source.target}: disk writes are falling behind (${source.queueDepth ?? 0} chunks / ${formatBytes(source.pendingBytes ?? 0)} pending).`);
      }
    }
    return {
      fatalError: this.fatalError,
      programActive: programSourceActive,
      activeCameraTracks: (this.mirrorCamera1 && programSourceActive ? 1 : 0) + this.trackRecorders.filter((track) => track.kind === "camera" && activeStates.has(track.recorder.state) && streamIsLive(track.stream)).length,
      activeAudioTracks: this.trackRecorders.filter((track) => track.kind === "audio" && activeStates.has(track.recorder.state) && streamIsLive(track.stream)).length,
      expectedCameraTracks: this.expectedCameraTracks,
      expectedAudioTracks: this.expectedAudioTracks,
      warnings: [...(this.backupWarning ? [this.backupWarning] : []), ...this.trackResults.map((track) => track.message).filter((message): message is string => Boolean(message)), ...sourceWarnings],
      sources
    };
  }

  async pause() {
    if (this.recorder?.state === "recording") this.recorder.pause();
    for (const trackRecorder of this.trackRecorders) {
      if (trackRecorder.recorder.state === "recording") trackRecorder.recorder.pause();
    }
  }

  async resume() {
    if (this.recorder?.state === "paused") this.recorder.resume();
    for (const trackRecorder of this.trackRecorders) {
      if (trackRecorder.recorder.state === "paused") trackRecorder.recorder.resume();
    }
  }

  async stop() {
    this.captureGeneration += 1;
    if (!this.recorder) {
      const practice = this.practiceActive;
      this.stopStream();
      this.resetRecorder();
      return practice ? { warning: "Practice recording stopped without writing media." } : {};
    }

    const recorder = this.recorder;
    const stopped = stopMediaRecorder(recorder);

    const trackResults = await Promise.all(this.trackRecorders.map((trackRecorder) => stopTrackRecorder(trackRecorder, Boolean(this.diskSession))));
    const programStopTimedOut = await stopped;
    if (programStopTimedOut) {
      this.programWriteError = appendWarning(this.programWriteError, "recorder stop event timed out; protected chunks were finalized");
      logRecorderEvent("warning", "Program recorder stop event timed out; continuing with protected chunks.");
    }
    const programWriteTimedOut = await waitForQueue(this.programWriteQueue);
    if (programWriteTimedOut) this.programWriteError = appendWarning(this.programWriteError, "final disk write timed out; recovery chunks were preserved");
    this.stopStream();
    if (programWriteTimedOut || this.trackRecorders.some((track) => track.pendingWriteTimedOut)) throw new Error(PENDING_DISK_WRITES_MESSAGE);
    const previewResults = [...this.trackResults];

    if (this.diskSession) {
      const warning = [this.programWriteError, ...this.trackRecorders.map((track) => track.writeError)].filter(Boolean).join(" ") || undefined;
      this.resetRecorder();
      return {
        persisted: true,
        tracks: [...previewResults, ...trackResults],
        warning
      };
    }

    const blob = new Blob(this.chunks, { type: recorder.mimeType || "video/webm" });
    const buffer = await blob.arrayBuffer();
    const bytes = new Uint8Array(buffer);

    this.resetRecorder();

    return {
      bytes,
      mimeType: blob.type,
      tracks: [...previewResults, ...trackResults]
    };
  }

  async shutdown() {
    this.captureGeneration += 1;
    if (this.recorder && this.recorder.state !== "inactive") {
      try {
        // stop() requests a final dataavailable event and waits for every
        // protected disk write before releasing capture devices.
        await this.stop();
        return;
      } catch (error) {
        this.programWriteError = appendWarning(this.programWriteError, `shutdown finalization failed: ${String(error)}`);
      }
    }
    const waiting = await Promise.all([
      waitForQueue(this.programWriteQueue),
      ...this.trackRecorders.map((track) => waitForQueue(track.writeQueue))
    ]);
    this.stopStream();
    if (waiting.some(Boolean)) throw new Error(PENDING_DISK_WRITES_MESSAGE);
    this.resetRecorder();
  }

  private async prepareLiveTrackRecorders(request: RecordingStartRequest) {
    const preparedSlots = new Set<RecordingTrackSlot>();
    const cameraEntries: Array<{ slot: RecordingTrackSlot; deviceId?: string }> = [
      { slot: "camera1", deviceId: request.deviceDefaults.cameras.camera1 },
      { slot: "camera2", deviceId: request.deviceDefaults.cameras.camera2 },
      { slot: "camera3", deviceId: request.deviceDefaults.cameras.camera3 }
    ];
    const micEntries = microphoneSlots.map(({ key: slot }) => ({ slot, deviceId: request.deviceDefaults.microphones[slot], channel: request.deviceDefaults.microphoneChannels?.[slot] ?? "mix" as MicrophoneInputChannel }));

    for (const entry of cameraEntries) {
      if (!entry.deviceId) continue;
      if (entry.slot === "camera1" && this.diskSession) { preparedSlots.add(entry.slot); continue; }
      let stream: MediaStream | undefined;
      try {
        stream = await this.openReadyCameraTrackStream(entry.slot, entry.deviceId);
        if (!stream) continue;
        await configureCaptureVideo(stream, request.deviceDefaults.captureQuality);
        this.trackRecorders.push(createTrackRecorder(entry.slot, "camera", stream, pickMimeType(), (track, blob) => this.queueTrackChunk(track, blob), undefined, request.deviceDefaults.captureQuality));
        preparedSlots.add(entry.slot);
      } catch {
        stopStudioMediaStream(stream);
      }
    }
    for (const entry of micEntries) {
      if (!entry.deviceId) continue;
      const stream = this.openReadyMicTrackStream(entry.slot, entry.deviceId, entry.channel);
      if (!stream) continue;
      try {
        this.trackRecorders.push(createTrackRecorder(entry.slot, "audio", stream, pickAudioMimeType(), (track, blob) => this.queueTrackChunk(track, blob), this.diskSession ? await this.createPcmRecorder(stream, entry.deviceId, entry.channel) : undefined));
        preparedSlots.add(entry.slot);
      } catch {
        stopStudioMediaStream(stream);
      }
    }
    return preparedSlots;
  }

  private async startTrackRecorders(request: RecordingStartRequest, generation: number, preparedSlots = new Set<RecordingTrackSlot>()) {
    const cameraEntries: Array<{ slot: RecordingTrackSlot; deviceId?: string }> = [
      { slot: "camera1", deviceId: request.deviceDefaults.cameras.camera1 },
      { slot: "camera2", deviceId: request.deviceDefaults.cameras.camera2 },
      { slot: "camera3", deviceId: request.deviceDefaults.cameras.camera3 }
    ];
    const micEntries = microphoneSlots.map(({ key: slot }) => ({ slot, deviceId: request.deviceDefaults.microphones[slot], channel: request.deviceDefaults.microphoneChannels?.[slot] ?? "mix" as MicrophoneInputChannel }));

    await Promise.all([
      ...cameraEntries.filter((entry) => !preparedSlots.has(entry.slot)).map((entry) => this.startCameraTrackRecorder(entry.slot, entry.deviceId, generation, request.deviceDefaults.captureQuality)),
      ...micEntries.filter((entry) => !preparedSlots.has(entry.slot)).map((entry) => this.startMicTrackRecorder(entry.slot, entry.deviceId, entry.channel, generation))
    ]);
  }

  private async startCameraTrackRecorder(slot: RecordingTrackSlot, deviceId: string | undefined, generation: number, quality?: "balanced" | "high") {
    if (!deviceId) return;

    try {
      const stream = await this.openCameraTrackStream(slot, deviceId);
      if (generation !== this.captureGeneration || !this.recorder || this.recorder.state === "inactive") {
        stopStudioMediaStream(stream);
        return;
      }
      await configureCaptureVideo(stream, quality);
      const trackRecorder = createTrackRecorder(slot, "camera", stream, pickMimeType(), (track, blob) => this.queueTrackChunk(track, blob), undefined, quality);
      startTrackRecorder(trackRecorder);
      this.trackRecorders.push(trackRecorder);
    } catch {
      if (generation !== this.captureGeneration) return;
      this.trackResults = this.trackResults.filter((result) => result.slot !== slot);
      this.trackResults.push({
        slot,
        kind: "camera",
        status: "preview-only",
        message: "This device can preview but could not save separately"
      });
    }
  }

  private async startMicTrackRecorder(slot: RecordingTrackSlot, deviceId: string | undefined, channel: MicrophoneInputChannel, generation: number) {
    if (!deviceId) return;

    try {
      const stream = await this.openMicTrackStream(slot, deviceId, channel);
      if (generation !== this.captureGeneration || !this.recorder || this.recorder.state === "inactive") {
        stopStudioMediaStream(stream);
        return;
      }
      this.trackResults = this.trackResults.filter((result) => !(result.slot === slot && result.message?.includes("attaching as a separate track")));
      const trackRecorder = createTrackRecorder(slot, "audio", stream, pickAudioMimeType(), (track, blob) => this.queueTrackChunk(track, blob), this.diskSession ? await this.createPcmRecorder(stream, deviceId, channel) : undefined);
      startTrackRecorder(trackRecorder);
      this.trackRecorders.push(trackRecorder);
    } catch {
      if (generation !== this.captureGeneration) return;
      this.trackResults = this.trackResults.filter((result) => result.slot !== slot);
      this.trackResults.push({
        slot,
        kind: "audio",
        status: "preview-only",
        message: "This device can preview but could not save separately"
      });
    }
  }

  private async openProgramStream(
    videoDeviceId: string | undefined,
    audioDeviceId: string | undefined,
    channel: MicrophoneInputChannel,
    generation: number
  ) {
    const tracks: MediaStreamTrack[] = [];
    const activeVideoTrack = await this.cloneCaptureCamera(videoDeviceId);
    const activeAudioStream = audioDeviceId ? this.openReadySharedMicrophoneRoute(audioDeviceId, channel) : undefined;

    if (activeVideoTrack) tracks.push(activeVideoTrack);
    const needsVideo = !activeVideoTrack;
    if (needsVideo) {
      const fallbackVideo = await openMediaStreamWithTimeout(
        () => navigator.mediaDevices.getUserMedia({ video: { ...deviceConstraint(videoDeviceId), ...captureVideoConstraints(this.captureDefaults?.captureQuality) }, audio: false }),
        "camera"
      );
      tracks.push(...fallbackVideo.getVideoTracks());
    }
    if (activeAudioStream) {
      tracks.push(...activeAudioStream.getAudioTracks());
      const programSource = new MediaStream(tracks);
      logAudioCapture("program", this.programMicSlot, audioDeviceId ?? "default", channel, programSource);
      return programSource;
    }

    const pendingProgramAudio = audioDeviceId ? this.openSharedMicrophoneRoute(audioDeviceId, channel) : undefined;
    if (pendingProgramAudio) {
      try {
        const audioStream = await resolveWithin(pendingProgramAudio, PROGRAM_AUDIO_SYNC_WAIT_MS);
        tracks.push(...audioStream.getAudioTracks());
        const programSource = new MediaStream(tracks);
        logAudioCapture("program", this.programMicSlot, audioDeviceId ?? "default", channel, programSource);
        return programSource;
      } catch {
        // Keep the one-click path bounded. The same in-flight device request is
        // attached to the silent carrier below instead of opening the USB
        // interface twice or discarding its true capture timing.
      }
    }

    if (typeof window !== "undefined" && window.AudioContext) {
      const audioContext = createStudioAudioContext();
      const destination = audioContext.createMediaStreamDestination();
      const silenceOscillator = audioContext.createOscillator();
      const silenceGain = audioContext.createGain();
      silenceGain.gain.value = 0;
      silenceOscillator.connect(silenceGain).connect(destination);
      silenceOscillator.start();
      void audioContext.resume();
      this.programAudioBridge = { audioContext, destination, silenceOscillator, silenceGain, connected: false };
      tracks.push(...destination.stream.getAudioTracks());
      if (audioDeviceId) {
        this.trackResults.push({
          slot: this.programMicSlot,
          kind: "audio",
          status: "preview-only",
          message: "Program audio track is active; the host microphone is connecting in the background"
        });
        this.programAudioReady = this.attachProgramAudio(audioDeviceId, channel, generation, this.programAudioBridge, pendingProgramAudio);
      }
      return new MediaStream(tracks);
    }

    const programSource = new MediaStream(tracks);
    if (pendingProgramAudio) void pendingProgramAudio.then(stopStudioMediaStream, () => undefined);
    if (audioDeviceId) {
      this.trackResults.push({
        slot: this.programMicSlot,
        kind: "audio",
        status: "preview-only",
        message: "Program video started immediately; this microphone is attaching as a separate track"
      });
    }
    return programSource;
  }

  private async attachProgramAudio(
    deviceId: string,
    channel: MicrophoneInputChannel,
    generation: number,
    bridge: ProgramAudioBridge,
    pendingInput?: Promise<MediaStream>
  ) {
    let inputStream: MediaStream | undefined;
    try {
      inputStream = this.openReadySharedMicrophoneRoute(deviceId, channel) ?? await (pendingInput ?? this.openSharedMicrophoneRoute(deviceId, channel));
      if (generation !== this.captureGeneration || this.programAudioBridge !== bridge) {
        stopStudioMediaStream(inputStream);
        return false;
      }

      const source = bridge.audioContext.createMediaStreamSource(inputStream);
      source.connect(bridge.destination);
      bridge.inputStream = inputStream;
      bridge.route = { disconnect: () => source.disconnect() };
      bridge.connected = true;
      await bridge.audioContext.resume();
      this.trackResults = this.trackResults.filter((result) => !(result.slot === this.programMicSlot && result.message?.includes("connecting in the background")));
      logAudioCapture("program", this.programMicSlot, deviceId, channel, inputStream);
      logRecorderEvent("info", "Host microphone connected to the always-present Program audio track.", { slot: this.programMicSlot, channel });
      return true;
    } catch (error) {
      if (inputStream) stopStudioMediaStream(inputStream);
      if (generation === this.captureGeneration && this.programAudioBridge === bridge) {
        this.trackResults = this.trackResults.filter((result) => result.slot !== this.programMicSlot);
        this.trackResults.push({
          slot: this.programMicSlot,
          kind: "audio",
          status: "needs-attention",
          message: `Host microphone could not join the Program track: ${String(error)}`
        });
        logRecorderEvent("warning", "Host microphone could not connect to the Program audio track.", { slot: this.programMicSlot, channel, error: String(error) });
      }
      return false;
    }
  }

  private async cloneCaptureCamera(deviceId?: string) {
    const preview = this.streams.getCameraStream?.(deviceId);
    if (!preview || preview.getVideoTracks()[0]?.readyState !== "live") return undefined;
    // Chromium shares the physical source between a preview and its clones.
    // Set the acquisition mode on the source before giving the recorder its own track.
    await configureCaptureVideo(preview, this.captureDefaults?.captureQuality);
    return cloneLiveTrack(preview.getVideoTracks()[0]);
  }

  private async openReadyCameraTrackStream(slot: RecordingTrackSlot, deviceId: string) {
    const activeTrack = await this.cloneCaptureCamera(deviceId);
    if (activeTrack) return this.withSyncAudio(activeTrack);
    const programTrack = slot === "camera1" ? cloneLiveTrack(this.stream?.getVideoTracks()[0]) : undefined;
    return programTrack ? this.withSyncAudio(programTrack) : undefined;
  }

  private openReadyMicTrackStream(slot: RecordingTrackSlot, deviceId: string, channel: MicrophoneInputChannel) {
    const sharedRoute = this.openReadySharedMicrophoneRoute(deviceId, channel);
    if (sharedRoute) {
      logAudioCapture("isolated", slot, deviceId, channel, sharedRoute);
      return sharedRoute;
    }
    const programTrack = slot === this.programMicSlot && (!this.programAudioBridge || this.programAudioBridge.connected)
      ? cloneLiveTrack(this.stream?.getAudioTracks()[0])
      : undefined;
    if (!programTrack) return undefined;
    const stream = new MediaStream([programTrack]);
    logAudioCapture("isolated", slot, deviceId, channel, stream);
    return stream;
  }

  private async openCameraTrackStream(slot: RecordingTrackSlot, deviceId: string) {
    const activeTrack = await this.cloneCaptureCamera(deviceId);
    if (activeTrack) return this.withSyncAudio(activeTrack);

    const programTrack = slot === "camera1" ? cloneLiveTrack(this.stream?.getVideoTracks()[0]) : undefined;
    if (programTrack) return this.withSyncAudio(programTrack);

    const stream = await openMediaStreamWithTimeout(
      () => navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: deviceId }, ...captureVideoConstraints(this.captureDefaults?.captureQuality) }, audio: false }),
      `${slot} camera`
    );
    const videoTrack = stream.getVideoTracks()[0];
    return videoTrack ? this.withSyncAudio(videoTrack) : stream;
  }

  private withSyncAudio(videoTrack: MediaStreamTrack) {
    const syncAudioTrack = cloneLiveTrack(this.stream?.getAudioTracks()[0]);
    return new MediaStream([videoTrack, ...(syncAudioTrack ? [syncAudioTrack] : [])]);
  }

  private async openMicTrackStream(slot: RecordingTrackSlot, deviceId: string, channel: MicrophoneInputChannel) {
    const sharedRoute = this.openReadySharedMicrophoneRoute(deviceId, channel);
    if (sharedRoute) {
      logAudioCapture("isolated", slot, deviceId, channel, sharedRoute);
      return sharedRoute;
    }
    if (slot === this.programMicSlot && this.programAudioReady) await this.programAudioReady;
    const programTrack = slot === this.programMicSlot && (!this.programAudioBridge || this.programAudioBridge.connected)
      ? cloneLiveTrack(this.stream?.getAudioTracks()[0])
      : undefined;
    if (programTrack) {
      const stream = new MediaStream([programTrack]);
      logAudioCapture("isolated", slot, deviceId, channel, stream);
      return stream;
    }

    const stream = await this.openSharedMicrophoneRoute(deviceId, channel);
    logAudioCapture("isolated", slot, deviceId, channel, stream);
    return stream;
  }

  private stopStream() {
    this.stopProgramAudioBridge();
    stopStudioMediaStream(this.stream);
    this.stream = null;
    this.trackRecorders.forEach((trackRecorder) => {
      stopStudioMediaStream(trackRecorder.stream);
    });
    this.stopSharedMicrophoneRouters();
  }

  private openReadySharedMicrophoneRoute(deviceId: string, channel: MicrophoneInputChannel) {
    let router = this.sharedMicrophoneRouters.get(deviceId);
    if (!router) {
      const activeTrack = cloneLiveTrack(this.streams.getMicrophoneStream?.(deviceId)?.getAudioTracks()[0]);
      if (!activeTrack) return undefined;
      const inputStream = new MediaStream([activeTrack]);
      if (typeof window === "undefined" || !window.AudioContext) return inputStream;
      router = this.createSharedMicrophoneRouter(deviceId, inputStream);
    }

    return this.cloneSharedMicrophoneRoute(router, channel);
  }

  private async openSharedMicrophoneRoute(deviceId: string, channel: MicrophoneInputChannel) {
    const ready = this.openReadySharedMicrophoneRoute(deviceId, channel);
    if (ready) return ready;

    let opening = this.sharedMicrophoneOpenPromises.get(deviceId);
    if (!opening) {
      const generation = this.captureGeneration;
      opening = openRecordingAudioStream(deviceId).then((inputStream) => {
        if (generation !== this.captureGeneration) {
          stopStudioMediaStream(inputStream);
          throw new Error("Microphone request was released");
        }
        return this.createSharedMicrophoneRouter(deviceId, inputStream);
      });
      this.sharedMicrophoneOpenPromises.set(deviceId, opening);
      void opening.finally(() => {
        if (this.sharedMicrophoneOpenPromises.get(deviceId) === opening) this.sharedMicrophoneOpenPromises.delete(deviceId);
      }).catch(() => undefined);
    }
    return this.cloneSharedMicrophoneRoute(await opening, channel);
  }

  private createPcmRecorder(stream: MediaStream, deviceId: string, channel: MicrophoneInputChannel) {
    const router = this.sharedMicrophoneRouters.get(deviceId);
    return PcmTrackRecorder.create(stream, router?.audioContext, router?.routes.get(channel)?.route.output);
  }

  private createSharedMicrophoneRouter(deviceId: string, inputStream: MediaStream) {
    const existing = this.sharedMicrophoneRouters.get(deviceId);
    if (existing) {
      stopStudioMediaStream(inputStream);
      return existing;
    }
    if (typeof window === "undefined" || !window.AudioContext) throw new Error("Web Audio is unavailable");
    const diagnostics = getAudioStreamDiagnostics(inputStream);
    const audioContext = createStudioAudioContext(undefined, 48000, "playback");
    const router: SharedMicrophoneRouter = {
      deviceId,
      audioContext,
      inputStream,
      source: audioContext.createMediaStreamSource(inputStream),
      channelCount: diagnostics.channelCount,
      routes: new Map()
    };
    this.sharedMicrophoneRouters.set(deviceId, router);
    void audioContext.resume();
    logRecorderEvent("info", "Opened one shared microphone capture clock for this interface.", {
      deviceId,
      channelCount: diagnostics.channelCount,
      sampleRate: diagnostics.sampleRate
    });
    return router;
  }

  private cloneSharedMicrophoneRoute(router: SharedMicrophoneRouter, channel: MicrophoneInputChannel) {
    let routed = router.routes.get(channel);
    if (!routed) {
      const route = connectInputChannelSource(router.audioContext, router.source, channel, router.channelCount);
      route.output.gain.value = this.isMicrophoneRouteMuted(router.deviceId, channel) ? 0 : 1;
      const destination = router.audioContext.createMediaStreamDestination();
      route.output.connect(destination);
      routed = { destination, route };
      router.routes.set(channel, routed);
    }

    const track = cloneLiveTrack(routed.destination.stream.getAudioTracks()[0]);
    if (!track) throw new Error("Shared microphone route did not expose an audio track");
    return new MediaStream([track]);
  }

  private stopSharedMicrophoneRouters() {
    for (const router of this.sharedMicrophoneRouters.values()) {
      for (const routed of router.routes.values()) {
        routed.route.disconnect();
        routed.destination.stream.getTracks().forEach((track) => {
          if (track.readyState !== "ended") track.stop();
        });
      }
      router.routes.clear();
      stopStudioMediaStream(router.inputStream);
      void router.audioContext.close();
    }
    this.sharedMicrophoneRouters.clear();
    this.sharedMicrophoneOpenPromises.clear();
  }

  private stopProgramAudioBridge() {
    const bridge = this.programAudioBridge;
    this.programAudioBridge = undefined;
    this.programAudioReady = undefined;
    if (!bridge) return;
    bridge.route?.disconnect();
    stopStudioMediaStream(bridge.inputStream);
    try {
      bridge.silenceOscillator.stop();
      bridge.silenceOscillator.disconnect();
      bridge.silenceGain.disconnect();
    } catch {
      // The silent carrier may already be stopped during a failed startup.
    }
    bridge.destination.stream.getTracks().forEach((track) => {
      if (track.readyState !== "ended") track.stop();
    });
    void bridge.audioContext.close();
  }

  private resetRecorder() {
    if (this.recorder) {
      this.recorder.ondataavailable = null;
    }
    this.recorder = null;
    this.chunks = [];
    this.trackRecorders = [];
    this.trackResults = [];
    this.expectedCameraTracks = 0;
    this.expectedAudioTracks = 0;
    this.practiceActive = false;
    this.programMicSlot = "morganMic";
    this.diskSession = undefined;
    this.programWriteQueue = Promise.resolve();
    this.programStartedAtMs = 0;
    this.programSequence = 0;
    this.programBytesWritten = 0;
    this.programPendingBytes = 0;
    this.programQueueDepth = 0;
    this.programPeakPendingBytes = 0;
    this.programLastChunkAt = undefined;
    this.programWriteError = undefined;
    this.programAudioBridge = undefined;
    this.programAudioReady = undefined;
    this.sharedMicrophoneRouters.clear();
    this.sharedMicrophoneOpenPromises.clear();
  }

  private haltCapture(message: string) {
    if (this.fatalError) return;
    this.fatalError = message;
    for (const recorder of [this.recorder, ...this.trackRecorders.map((track) => track.recorder)]) {
      if (recorder?.state === "recording") { try { recorder.pause(); } catch { /* device may have ended */ } }
    }
    logRecorderEvent("error", "Capture paused to protect already-written media.", { message });
  }

  private acceptChunk(bytes: number) {
    const pending = this.programPendingBytes + this.trackRecorders.reduce((sum, track) => sum + track.pendingBytes, 0);
    if (pending + bytes > 256 * 1024 * 1024) {
      this.haltCapture("The recording drive cannot keep up. Recording was paused; protected media will be saved.");
      return false;
    }
    if (pending + bytes >= 128 * 1024 * 1024) this.haltCapture("The recording drive is falling behind. Recording was paused to protect your episode.");
    return true;
  }

  private queueProgramChunk(blob: Blob, mimeType: string) {
    if (!this.diskSession) {
      this.chunks.push(blob);
      this.programBytesWritten += blob.size;
      this.programLastChunkAt = new Date().toISOString();
      return;
    }
    if (!this.acceptChunk(blob.size)) return;
    const sequence = this.programSequence++;
    const session = this.diskSession;
    this.programPendingBytes += blob.size;
    this.programQueueDepth += 1;
    this.programPeakPendingBytes = Math.max(this.programPeakPendingBytes, this.programPendingBytes);
    this.programWriteQueue = this.programWriteQueue.then(async () => {
      const result = await persistChunk(session, "program", "program", mimeType, sequence, this.programStartedAtMs, blob);
      if (this.diskSession !== session) return;
      if (result.warning) this.backupWarning = result.warning;
      this.programBytesWritten = result.bytesWritten;
      this.programLastChunkAt = result.lastChunkAt;
      if (sequence === 0) logRecorderEvent("info", "Program wrote its first protected chunk.", { bytesWritten: result.bytesWritten, lastChunkAt: result.lastChunkAt });
    }).catch((error) => {
      if (this.diskSession !== session) return;
      this.programWriteError = `disk write failed: ${String(error)}`;
      this.haltCapture(recordingWriteFailureMessage(error));
      logRecorderEvent("error", "Program disk write failed.", { error: String(error) });
    }).finally(() => {
      if (this.diskSession !== session) return;
      this.programPendingBytes = Math.max(0, this.programPendingBytes - blob.size);
      this.programQueueDepth = Math.max(0, this.programQueueDepth - 1);
    });
  }

  private queueTrackChunk(track: ActiveTrackRecorder, blob: Blob) {
    track.lastChunkAt = new Date().toISOString();
    if (!this.diskSession) {
      track.chunks.push(blob);
      track.bytesWritten += blob.size;
      return;
    }
    if (!this.acceptChunk(blob.size)) return;
    const sequence = track.sequence++;
    const session = this.diskSession;
    track.pendingBytes += blob.size;
    track.queueDepth += 1;
    track.peakPendingBytes = Math.max(track.peakPendingBytes, track.pendingBytes);
    track.writeQueue = track.writeQueue.then(async () => {
      const result = await persistChunk(session, track.slot, track.kind, track.recorder.mimeType, sequence, track.startedAtMs, blob, (track.recorder.clockRateRatio ?? track.clock.rateRatio) / this.programClock.rateRatio, track.recorder.sampleFrames);
      if (this.diskSession !== session) return;
      if (result.warning) this.backupWarning = result.warning;
      track.bytesWritten = result.bytesWritten;
      track.lastChunkAt = result.lastChunkAt;
      if (sequence === 0) logRecorderEvent("info", "Isolated source wrote its first protected chunk.", { slot: track.slot, kind: track.kind, bytesWritten: result.bytesWritten, lastChunkAt: result.lastChunkAt });
    }).catch((error) => {
      if (this.diskSession !== session) return;
      track.writeError = `disk write failed: ${String(error)}`;
      this.haltCapture(recordingWriteFailureMessage(error));
      logRecorderEvent("error", "Isolated source disk write failed.", { slot: track.slot, kind: track.kind, error: String(error) });
    }).finally(() => {
      track.pendingBytes = Math.max(0, track.pendingBytes - blob.size);
      track.queueDepth = Math.max(0, track.queueDepth - 1);
    });
  }
}

function videoSize(stream: MediaStream | null) {
  const settings = stream?.getVideoTracks()[0]?.getSettings?.();
  return settings?.width && settings.height ? `${settings.width} × ${settings.height}` : undefined;
}

function captureVideoConstraints(quality: "balanced" | "high" = "high"): MediaTrackConstraints {
  const width = quality === "high" ? 1920 : 1280;
  const height = quality === "high" ? 1080 : 720;
  return { width: { ideal: width, max: width }, height: { ideal: height, max: height }, frameRate: { ideal: 30, max: 30 } };
}

export async function configureCaptureVideo(stream: MediaStream, quality: "balanced" | "high" = "high") {
  await Promise.all(stream.getVideoTracks().map(async (track) => {
    if (!track.applyConstraints) return;
    await track.applyConstraints(captureVideoConstraints(quality));
  }));
}

function logAudioCapture(route: "program" | "isolated", slot: RecordingTrackSlot, deviceId: string, channel: MicrophoneInputChannel, stream: MediaStream) {
  const details = { route, slot, deviceId, channel, ...getAudioStreamDiagnostics(stream) };
  void window.studio?.writeRuntimeLog?.({
    level: "info",
    source: "AudioCapture",
    message: route === "program" ? "Opened Program audio route." : "Opened isolated microphone route.",
    details
  }).catch(() => undefined);
  try {
    if (window.localStorage.getItem("waiDeviceDebug") !== "1") return;
    console.info("[AudioCapture] recording route", details);
  } catch {
    // Diagnostics must never interrupt recording.
  }
}

function cloneLiveTrack(track?: MediaStreamTrack) {
  return track?.readyState === "live" ? track.clone() : undefined;
}

function deviceConstraint(deviceId?: string) {
  return deviceId ? { deviceId: { exact: deviceId } } : {};
}

function openRecordingAudioStream(deviceId?: string) {
  return openMediaStreamWithTimeout(
    async () => {
      const devices = await navigator.mediaDevices.enumerateDevices?.().catch(() => []) ?? [];
      const label = devices.find((device) => device.kind === "audioinput" && device.deviceId === deviceId)?.label;
      return openAudioStreamWithFallback(
        (audio) => navigator.mediaDevices.getUserMedia({ audio, video: false }),
        deviceId,
        label
      );
    },
    "microphone"
  );
}

function openMediaStreamWithTimeout(request: () => Promise<MediaStream>, sourceLabel: string, timeoutMs = 8000) {
  return new Promise<MediaStream>((resolve, reject) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`${sourceLabel} did not respond within ${Math.round(timeoutMs / 1000)} seconds`));
    }, timeoutMs);

    void request().then((stream) => {
      if (settled) {
        stopStudioMediaStream(stream);
        return;
      }
      settled = true;
      window.clearTimeout(timer);
      resolve(stream);
    }).catch((error) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      reject(error);
    });
  });
}

function createTrackRecorder(
  slot: RecordingTrackSlot,
  kind: RecordingTrackKind,
  stream: MediaStream,
  mimeType: string,
  onChunk: (track: ActiveTrackRecorder, blob: Blob) => void,
  customRecorder?: CaptureRecorder,
  quality: "balanced" | "high" = "high"
): ActiveTrackRecorder {
  const chunks: Blob[] = [];
  const recorder: CaptureRecorder = customRecorder ?? new MediaRecorder(stream, { ...recorderOptions(kind === "audio" ? "audio" : "video", quality), mimeType });
  const track: ActiveTrackRecorder = { slot, kind, recorder, stream, chunks, writeQueue: Promise.resolve(), startedAtMs: 0, sequence: 0, bytesWritten: 0, pendingBytes: 0, queueDepth: 0, peakPendingBytes: 0, clock: new MediaClock() };
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) { track.clock.observe(event.timecode, performance.now()); onChunk(track, event.data); }
  };
  return track;
}

function startTrackRecorder(track: ActiveTrackRecorder, startedAtMs = Date.now()) {
  track.startedAtMs = startedAtMs;
  track.recorder.start(1000);
}

async function stopTrackRecorder(trackRecorder: ActiveTrackRecorder, persisted: boolean): Promise<RecordingTrackSaveInput> {
  const { recorder } = trackRecorder;
  if (await stopMediaRecorder(recorder)) {
    trackRecorder.writeError = appendWarning(trackRecorder.writeError, "recorder stop event timed out; protected chunks were finalized");
    logRecorderEvent("warning", "Isolated recorder stop event timed out; continuing with protected chunks.", { slot: trackRecorder.slot, kind: trackRecorder.kind });
  }
  trackRecorder.pendingWriteTimedOut = await waitForQueue(trackRecorder.writeQueue);
  if (trackRecorder.pendingWriteTimedOut) {
    trackRecorder.writeError = appendWarning(trackRecorder.writeError, "final disk write timed out; recovery chunks were preserved");
  }
  recorder.ondataavailable = null;
  stopStudioMediaStream(trackRecorder.stream);
  if (persisted) {
    return trackRecorder.writeError
      ? { slot: trackRecorder.slot, kind: trackRecorder.kind, status: "needs-attention", message: trackRecorder.writeError }
      : { slot: trackRecorder.slot, kind: trackRecorder.kind, status: "saved", message: "Written safely to disk" };
  }
  const blob = new Blob(trackRecorder.chunks, { type: recorder.mimeType || (trackRecorder.kind === "audio" ? pickAudioMimeType() : pickMimeType()) });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return bytes.length > 0
    ? { slot: trackRecorder.slot, kind: trackRecorder.kind, bytes, mimeType: blob.type }
    : {
        slot: trackRecorder.slot,
        kind: trackRecorder.kind,
        status: "needs-attention",
        message: "This device can preview but could not save separately"
      };
}

/**
 * Chromium on Windows can occasionally leave MediaRecorder in a state where
 * stop() was accepted but the stop event never arrives. Flush once, then use a
 * bounded wait so disk-first chunks can still be finalized and recovered.
 */
function stopMediaRecorder(recorder: CaptureRecorder, timeoutMs = RECORDER_STOP_TIMEOUT_MS) {
  if (recorder.state === "inactive") return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (timedOut: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      recorder.removeEventListener("stop", onStop);
      recorder.removeEventListener("error", onError);
      resolve(timedOut);
    };
    const onStop = () => finish(false);
    const onError = () => finish(true);
    const timer = window.setTimeout(() => finish(true), timeoutMs);
    recorder.addEventListener("stop", onStop, { once: true });
    recorder.addEventListener("error", onError, { once: true });
    try {
      if (typeof recorder.requestData === "function") recorder.requestData();
      recorder.stop();
    } catch {
      finish(true);
    }
  });
}

function waitForQueue(queue: Promise<void>, timeoutMs = FINAL_WRITE_TIMEOUT_MS) {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (timedOut: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(timedOut);
    };
    const timer = window.setTimeout(() => finish(true), timeoutMs);
    void queue.then(() => finish(false), () => finish(false));
  });
}

function appendWarning(current: string | undefined, warning: string) {
  return current ? `${current} ${warning}` : warning;
}

const RECORDING_QUEUE_WARNING_BYTES = 64 * 1024 * 1024;
const RECORDING_QUEUE_WARNING_CHUNKS = 12;

function formatBytes(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function logRecorderEvent(level: "info" | "warning" | "error", message: string, details?: Record<string, unknown>) {
  writeRuntimeDiagnostic(level, "BrowserMediaRecorder", message, details);
}

async function persistChunk(
  session: RecordingSession | undefined,
  target: RecordingMediaTarget,
  kind: "program" | RecordingTrackKind,
  mimeType: string,
  sequence: number,
  sourceStartedAtMs: number,
  blob: Blob,
  clockRateRatio?: number,
  sampleFrames?: number
) {
  if (!session || !window.studio.appendRecordingChunk) throw new Error("Recording disk writer is unavailable.");
  return window.studio.appendRecordingChunk(session.folderPath, {
    target,
    kind,
    mimeType,
    sequence,
    clockRateRatio,
    sampleFrames,
    sourceStartedAt: sourceStartedAtMs > 0 ? new Date(sourceStartedAtMs).toISOString() : undefined,
    bytes: new Uint8Array(await blob.arrayBuffer())
  });
}

function streamIsLive(stream?: MediaStream | null) {
  if (!stream) return false;
  const tracks = stream.getTracks();
  return tracks.length > 0 && tracks.every((track) => track.readyState === "live" && !track.muted);
}

function chunkIsRecent(lastChunkAt: string | undefined, now: number) {
  if (!lastChunkAt) return false;
  return now - new Date(lastChunkAt).getTime() < 6000;
}

const FIRST_CHUNK_GRACE_MS = 8000;
const PROGRAM_AUDIO_SYNC_WAIT_MS = 1500;
const RECORDER_STOP_TIMEOUT_MS = 5000;
const FINAL_WRITE_TIMEOUT_MS = 10000;
const PENDING_DISK_WRITES_MESSAGE = "Recording writes are still pending. Wait for the drive, then use Retry Save. Recovery files remain in place.";

function sourceIsWriting(recorderActive: boolean, firstChunkReceived: boolean, lastChunkAt: string | undefined, startedAtMs: number, now: number) {
  if (!recorderActive) return false;
  if (firstChunkReceived) return chunkIsRecent(lastChunkAt, now);
  return startedAtMs > 0 && now - startedAtMs < FIRST_CHUNK_GRACE_MS;
}

function sourceHealthMessage(recorderActive: boolean, firstChunkReceived: boolean, active: boolean) {
  if (!recorderActive) return "Source stopped";
  if (!firstChunkReceived) return active ? "Starting disk writer" : "No media data was written";
  return active ? "Writing to disk" : "Media data stopped arriving";
}

function resolveWithin<T>(promise: Promise<T>, timeoutMs: number) {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(`Capture source was not ready within ${timeoutMs}ms`)), timeoutMs);
    void promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        window.clearTimeout(timer);
        reject(error);
      }
    );
  });
}

function pickMimeType() {
  const options = ["video/webm;codecs=vp8,opus", "video/webm;codecs=vp9,opus", "video/webm"];
  return options.find((option) => MediaRecorder.isTypeSupported(option)) ?? "video/webm";
}

function pickAudioMimeType() {
  const options = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
  return options.find((option) => MediaRecorder.isTypeSupported(option)) ?? "audio/webm";
}

function recorderOptions(kind: "video" | "audio", quality: "balanced" | "high" = "high"): MediaRecorderOptions {
  return kind === "audio"
    ? { mimeType: pickAudioMimeType(), audioBitsPerSecond: 256_000 }
    : { mimeType: pickMimeType(), videoBitsPerSecond: quality === "high" ? 16_000_000 : 8_000_000, audioBitsPerSecond: 256_000 };
}
