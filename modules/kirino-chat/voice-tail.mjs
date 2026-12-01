import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const DEFAULT_TAIL_MS = 400;

function audioFormat(audio) {
  if (audio.toString("ascii", 0, 4) === "RIFF" && audio.toString("ascii", 8, 12) === "WAVE") return ["wav", "pcm_s16le"];
  if (audio.toString("ascii", 0, 3) === "ID3" || (audio[0] === 0xff && (audio[1] & 0xe6) === 0xe2)) return ["mp3", "libmp3lame"];
  if (audio.toString("ascii", 0, 4) === "OggS") {
    const identification = audio.subarray(0, 512);
    if (identification.includes("OpusHead")) return ["ogg", "libopus"];
    if (identification.includes("\x01vorbis")) return ["ogg", "libvorbis"];
  }
  return null;
}

export function registerVoiceTail(api) {
  const stats = { padded: 0, originalOnFailure: 0 };
  const warned = new Set();
  const tailMs = () => {
    const value = api.config().ext?.["kirino-chat"]?.voiceTailMs;
    return Number.isFinite(value) ? Math.round(Math.max(0, Math.min(1000, value))) : DEFAULT_TAIL_MS;
  };

  function fallback(audio, reason) {
    stats.originalOnFailure++;
    if (!warned.has(reason)) {
      warned.add(reason);
      api.log.warn(`[voice-tail] ${reason}，发送原音频`);
    }
    return audio;
  }

  api.on("voice/audio", async (audio, { ffmpeg } = {}) => {
    const ms = tailMs();
    if (!ms || !Buffer.isBuffer(audio) || !audio.length) return audio;
    const format = audioFormat(audio);
    if (!format) return fallback(audio, "暂未支持该音频格式");
    if (!ffmpeg) return fallback(audio, "找不到 FFmpeg");
    const [container, codec] = format;
    let dir;
    try {
      dir = await mkdtemp(join(tmpdir(), "kirino-voice-tail-"));
      const input = join(dir, `original.${container}`);
      const output = join(dir, `padded.${container}`);
      await writeFile(input, audio, { mode: 0o600 });
      await run(ffmpeg, ["-nostdin", "-hide_banner", "-loglevel", "error", "-protocol_whitelist", "file", "-f", container,
        "-i", input, "-map", "0:a:0", "-af", `apad=pad_dur=${ms}ms`, "-c:a", codec, output],
      { timeout: 5000, maxBuffer: 64 * 1024, windowsHide: true });
      const padded = await readFile(output);
      if (!padded.length) return fallback(audio, "补静音失败");
      stats.padded++;
      return padded;
    } catch {
      return fallback(audio, "补静音失败");
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => api.log.warn("[voice-tail] 临时音频目录清理失败"));
    }
  });

  api.route("/voice-tail/status", () => ({ ok: true, voiceTailMs: tailMs(), ...stats }));
}
