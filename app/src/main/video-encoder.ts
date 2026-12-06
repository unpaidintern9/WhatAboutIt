import { requireMediaTools, runFfmpeg } from "./ffmpeg-tools";

let detected: Promise<string> | undefined;
/** Advertising an encoder is insufficient: require an actual one-frame hardware encode. */
export function detectVideoEncoder() {
  detected ??= (async () => {
    const tools = await requireMediaTools();
    const encoders = (await runFfmpeg(["-hide_banner", "-encoders"], tools))
      .stdout;
    for (const encoder of [
      "h264_nvenc",
      "h264_qsv",
      "h264_videotoolbox",
      "h264_amf",
    ]) {
      if (!encoders.includes(encoder)) continue;
      try {
        await runFfmpeg(
          [
            "-f",
            "lavfi",
            "-i",
            "color=size=128x128:rate=30",
            "-frames:v",
            "1",
            "-c:v",
            encoder,
            "-f",
            "null",
            "-",
          ],
          tools,
        );
        return encoder;
      } catch {
        /* Driver/device unavailable: keep probing, then use software. */
      }
    }
    return "libx264";
  })().catch(() => "libx264");
  return detected;
}
export function compatibleVideoArgs(encoder: string) {
  return encoder === "libx264"
    ? ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18"]
    : ["-c:v", encoder, "-b:v", "16M", "-maxrate", "24M", "-bufsize", "32M"];
}

// Probe the actual portrait dimensions and quality mode. Some drivers only support landscape HD.
let portraitProbe: Promise<boolean> | undefined;
const portraitQuality = ["-pix_fmt", "nv12", "-c:v", "h264_qsv", "-preset", "medium", "-b:v", "0", "-global_quality", "16", "-look_ahead", "0"];
export async function portraitHardwareArgs() {
  if (process.platform !== "win32") return;
  portraitProbe ??= runFfmpeg([
    "-f", "lavfi", "-i", "color=size=2160x3840:rate=30", ...portraitQuality,
    "-frames:v", "5", "-f", "null", "-"
  ]).then(() => true, () => false);
  if (await portraitProbe) return portraitQuality;
}
