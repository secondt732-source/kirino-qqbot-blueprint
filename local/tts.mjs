// Kirino TTS Engine v5.1:
// - Primary: MiniMax Speech-2.8-HD (`KirinoTaketatsu48kHD`, cloned from 100% native 48kHz dry game studio vocal)
//   with bilingual (JA + ZH) emotion detection + Aurabot live mood.json sync + late-night gentle prosody
// - Fallback 1: SiliconFlow CosyVoice2-0.5B v5 (6-emotion zero-shot)
// - Fallback 2: Aurabot built-in edge-tts
// - Shared SHA-256 disk cache + Japanese prosody sanitizer + clean 24kHz micro-fade mastering (zero buzz/click)

import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const DSH_HOME = process.env.DSH_HOME || join(homedir(), ".dsh");
const AURABOT_DIR = process.env.AURABOT_DATA_DIR || join(DSH_HOME, "plugins-data", "aurabot");
const WALLET_DIR = join(AURABOT_DIR, "modules-data", "api-wallet");
const WALLET_LEDGER = join(WALLET_DIR, "ledger.jsonl");
function recordTtsSpend(provider, model, chars, cached = false) {
  try {
    mkdirSync(WALLET_DIR, { recursive: true });
    const estCny = cached ? 0 : (provider === "minimax" ? chars * 0.00035 : chars * 0.00015);
    const ts = Date.now();
    const date = new Date(ts + 8 * 3600_000).toISOString().slice(0, 10);
    appendFileSync(WALLET_LEDGER, JSON.stringify({ ts, date, provider, kind: "tts", model, units: chars, estCny, cached }) + "\n");
  } catch {}
}
const MM_CFG_PATH = join(HERE, "minimax-tts.json");
const SF_CFG_PATH = join(HERE, "siliconflow-tts.json");
const MOOD_STATE_PATH = join(HERE, "..", "mood.json");
const CACHE_DIR = join(HERE, "tts-cache");
const CACHE_TTL_MS = 7 * 86400_000;
const CACHE_MAX_FILES = 220;

const EMO_TAG_RE = /^\s*\[(default|angry|nag|shy|excited|smug)\]\s*/i;
const ANGRY_RE = /ばか|バカ|馬鹿|うるさい|黙れ|ふざけ|何言って|キモ|最悪|許さない|意味わかん|笨蛋|吵死了|烦死了|闭嘴|恶心|神经病|胡说|滚啊|气死|！！|!{2,}/;
const SHY_RE = /ありがと|べ、別|別に|怖|雷|恥ずかし|……|兄貴|そんなに見|お兄ちゃん|おにいちゃん|才不是|谢谢|害羞|别盯着|笨蛋哥哥|讨厌啦|晚安|早点睡/;
const EXCITED_RE = /メルル|超かわい|超好き|最高|やばい|すごい|絶対見て|新番|推し|神回|たまらない|梅露露|超可爱|太神了|绝了|好耶|买爆|神作|超赞|出货/;
const SMUG_RE = /当然|当たり前|フン|ふふん|余裕|どうよ|勝った|名作|那当然|哼|小意思|轻轻松松|赢麻了|厉害吧|佩服/;
const NAG_RE = /ほら|いいから|早く|もう|しょーがない|しょうがない|仕方ない|めんどくさ|モタモタ|あんた|快点|真是的|没办法|磨磨蹭蹭|熬夜|别磨蹭|麻烦死了/;

// Map Kirino's 6 emotions to MiniMax speech-2.8-hd native emotion + baseline prosody
const MM_MOOD_MAP = {
  angry:   { emotion: "angry",     speed: 1.06, pitch: 0 },
  nag:     { emotion: "disgusted", speed: 1.03, pitch: 0 },
  shy:     { emotion: "calm",      speed: 0.97, pitch: 0 },
  excited: { emotion: "happy",     speed: 1.07, pitch: 1 },
  smug:    { emotion: "happy",     speed: 1.03, pitch: 0 },
  default: { emotion: "",          speed: 1.02, pitch: 0 },
};

function readJsonSafe(p) {
  try {
    if (existsSync(p)) return JSON.parse(readFileSync(p, "utf8"));
  } catch {}
  return { enabled: false };
}

function getLiveAuraMood() {
  const base = 65;
  try {
    if (!existsSync(MOOD_STATE_PATH)) return { value: base, fresh: false };
    const st = JSON.parse(readFileSync(MOOD_STATE_PATH, "utf8"));
    const rawVal = Number(st?.value);
    const at = Number(st?.at || 0);
    if (!Number.isFinite(rawVal)) return { value: base, fresh: false };
    const elapsedHours = at > 0 ? Math.max(0, (Date.now() - at) / 3600_000) : 0;
    // 1-hour half-life decay toward base 65 (matches Aurabot mood.halfLifeHours = 1)
    const decayed = base + (rawVal - base) * Math.pow(0.5, elapsedHours);
    return { value: Math.round(decayed), raw: rawVal, fresh: elapsedHours < 3 };
  } catch {
    return { value: base, fresh: false };
  }
}

function getBeijingHour() {
  return new Date(Date.now() + 8 * 3600_000).getUTCHours();
}

function pruneDir(dir, prefix, ttlMs, maxFiles = 200) {
  try {
    if (!existsSync(dir)) return;
    const now = Date.now();
    const files = readdirSync(dir)
      .filter((n) => !prefix || n.startsWith(prefix))
      .map((n) => {
        const p = join(dir, n);
        try { return { p, mt: statSync(p).mtimeMs }; } catch { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => b.mt - a.mt);
    for (let i = 0; i < files.length; i++) {
      if (i >= maxFiles || now - files[i].mt > ttlMs) {
        try { unlinkSync(files[i].p); } catch {}
      }
    }
  } catch {}
}

function sanitizeTextForTts(raw) {
  let s = String(raw || "").trim();
  const hasKana = /[\u3040-\u30ff]/.test(s);
  s = s.replace(/^[…\.・、,，\s\u3000]+/, "");
  if (hasKana) {
    s = s.replace(/[…]+|\.{2,}/g, "、");
    s = s.replace(/([\u3040-\u30ff\u4e00-\u9fafー])[\s\u3000]+(?=[\u3040-\u30ff\u4e00-\u9faf])/g, "$1、");
    s = s.replace(/、{2,}/g, "、").replace(/、([！？!?。])/g, "$1").replace(/([！？!?])、/g, "$1");
    s = s.replace(/、+$/, "").trim();
    if (s && !/[。！？!?]$/.test(s)) s += "。";
  } else {
    s = s.replace(/\s{2,}/g, "，").trim();
  }
  return s;
}

function parseMoodAndText(rawText) {
  let text = String(rawText || "").trim();
  let explicit = "";
  const m = text.match(EMO_TAG_RE);
  if (m) {
    explicit = m[1].toLowerCase();
    text = text.slice(m[0].length).trim();
  }

  const auraMood = getLiveAuraMood();
  const bjHour = getBeijingHour();
  const isLateNight = bjHour >= 23 || bjHour < 5;

  let mood = explicit;
  let source = explicit ? "tag" : "text";
  if (!mood) {
    if (ANGRY_RE.test(text)) mood = "angry";
    else if (SHY_RE.test(text)) mood = "shy";
    else if (EXCITED_RE.test(text)) mood = "excited";
    else if (SMUG_RE.test(text)) mood = "smug";
    else if (NAG_RE.test(text)) mood = "nag";
    else {
      // Fallback to live Aurabot mood.json + late-night state!
      source = "live-mood";
      if (auraMood.value <= 38) mood = "angry";
      else if (auraMood.value <= 52) mood = "nag";
      else if (auraMood.value >= 78) mood = "excited";
      else if (isLateNight && auraMood.value >= 58) mood = "shy";
      else mood = "default";
    }
  }

  // Dynamic speed modulation from live mood score & late-night rhythm
  const baseProfile = MM_MOOD_MAP[mood] || MM_MOOD_MAP.default;
  const moodSpeedDelta = Math.max(-0.03, Math.min(0.03, ((auraMood.value - 65) / 35) * 0.03));
  const nightSpeedDelta = (isLateNight && mood !== "angry") ? -0.04 : 0;
  const speed = Number(Math.max(0.93, Math.min(1.09, baseProfile.speed + moodSpeedDelta + nightSpeedDelta)).toFixed(2));

  return {
    mood,
    emotion: baseProfile.emotion,
    speed,
    pitch: baseProfile.pitch,
    auraMoodValue: auraMood.value,
    isLateNight,
    source,
    text: sanitizeTextForTts(text),
  };
}

async function probeDuration(file) {
  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file,
    ], { timeout: 5000 });
    return Number(String(stdout || "").trim()) || 0;
  } catch {
    return 0;
  }
}

async function polishAudioClean(rawFile, outFile, isMiniMax = false) {
  const trimmed = rawFile + ".trim.wav";
  try {
    const preAf = isMiniMax
      ? [
          "highpass=f=75:poles=2",
          "silenceremove=start_periods=1:start_duration=0.02:start_threshold=-50dB",
          "areverse",
          "silenceremove=start_periods=1:start_duration=0.04:start_threshold=-50dB",
          "areverse",
          "aresample=24000:resampler=soxr:precision=28",
        ].join(",")
      : [
          "highpass=f=85:poles=2",
          "adeclick=w=40:o=75",
          "equalizer=f=6800:t=q:w=1.8:g=-3.0",
          "lowpass=f=9600:poles=2",
          "silenceremove=start_periods=1:start_duration=0.03:start_threshold=-46dB",
          "areverse",
          "silenceremove=start_periods=1:start_duration=0.05:start_threshold=-46dB",
          "areverse",
          "aresample=24000:resampler=soxr:precision=28",
        ].join(",");

    await execFileAsync("ffmpeg", [
      "-nostdin", "-y", "-i", rawFile,
      "-af", preAf,
      "-ar", "24000", "-ac", "1", "-c:a", "pcm_s16le",
      trimmed,
    ], { timeout: 10_000 });

    const dur = await probeDuration(trimmed);
    if (dur < 0.2) return false;

    const { stderr } = await execFileAsync("ffmpeg", [
      "-nostdin", "-i", trimmed, "-af", "volumedetect", "-f", "null", "-",
    ], { timeout: 6000 });
    const meanM = String(stderr || "").match(/mean_volume:\s*([-\d.]+)\s*dB/);
    const maxM = String(stderr || "").match(/max_volume:\s*([-\d.]+)\s*dB/);
    const meanDb = meanM ? Number(meanM[1]) : -19;
    const maxDb = maxM ? Number(maxM[1]) : -3;
    const wantGain = Math.min(-18.5 - meanDb, -2.5 - maxDb);
    const gainDb = Math.max(-8, Math.min(8, Number.isFinite(wantGain) ? wantGain : 0));
    const fadeOutStart = Math.max(0.05, dur - 0.03).toFixed(3);

    const postAf = [
      `volume=${gainDb.toFixed(2)}dB`,
      "alimiter=limit=0.76:attack=5:release=50:level=disabled",
      "afade=t=in:st=0:d=0.012",
      `afade=t=out:st=${fadeOutStart}:d=0.03`,
    ].join(",");

    await execFileAsync("ffmpeg", [
      "-nostdin", "-y", "-i", trimmed,
      "-af", postAf,
      "-ar", "24000", "-ac", "1", "-c:a", "pcm_s16le",
      outFile,
    ], { timeout: 10_000 });
    return existsSync(outFile) && statSync(outFile).size > 800;
  } catch {
    return false;
  } finally {
    try { unlinkSync(trimmed); } catch {}
  }
}

async function synthMiniMax(mm, parsed) {
  const hasKana = /[\u3040-\u30ff]/.test(parsed.text);
  const voiceSetting = {
    voice_id: mm.voiceId,
    speed: parsed.speed,
    vol: 1.0,
    pitch: parsed.pitch,
  };
  if (parsed.emotion) voiceSetting.emotion = parsed.emotion;

  const baseUrl = String(mm.baseUrl || "https://api.minimaxi.com/v1").replace(/\/+$/, "");
  const res = await fetch(`${baseUrl}/t2a_v2`, {
    method: "POST",
    headers: { Authorization: `Bearer ${mm.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: mm.model || "speech-2.8-hd",
      text: parsed.text,
      stream: false,
      language_boost: hasKana ? "Japanese" : "Chinese",
      voice_setting: voiceSetting,
      audio_setting: { sample_rate: 24000, bitrate: 128000, format: "wav", channel: 1 },
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j?.base_resp?.status_code !== 0 || !j?.data?.audio) {
    throw new Error(`MiniMax HTTP ${res.status} code=${j?.base_resp?.status_code} msg=${j?.base_resp?.status_msg || ""}`);
  }
  const buf = Buffer.from(j.data.audio, "hex");
  if (buf.length < 400) throw new Error(`MiniMax audio too short (${buf.length}B)`);
  recordTtsSpend("minimax", mm.model || "speech-2.8-hd", String(parsed.text || "").length, false);
  return buf;
}

async function synthSiliconFlow(sf, mood, cleanText) {
  const uri = sf.voices?.[mood] || sf.voices?.default || sf.voiceUri || "";
  if (!uri) throw new Error("No SiliconFlow voice URI");
  const hasKana = /[\u3040-\u30ff]/.test(cleanText);
  const finalInput = hasKana || cleanText.includes("<|endofprompt|>")
    ? cleanText
    : `${String(sf.instructPrefixZh || "用中文说。<|endofprompt|>")}${cleanText}`;
  const baseUrl = String(sf.baseUrl || "https://api.siliconflow.cn/v1").replace(/\/+$/, "");
  const res = await fetch(`${baseUrl}/audio/speech`, {
    method: "POST",
    headers: { Authorization: `Bearer ${sf.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: sf.model || "FunAudioLLM/CosyVoice2-0.5B",
      input: finalInput,
      voice: uri,
      response_format: "wav",
      sample_rate: 24000,
      speed: Number(sf.speed ?? 1.03),
      gain: 0,
    }),
    signal: AbortSignal.timeout(40_000),
  });
  if (!res.ok) throw new Error(`SiliconFlow HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 400) throw new Error("SiliconFlow audio too short");
  recordTtsSpend("siliconflow", sf.model || "FunAudioLLM/CosyVoice2-0.5B", String(cleanText || "").length, false);
  return buf;
}

export default async function tts({ text, outDir, log }) {
  const mm = readJsonSafe(MM_CFG_PATH);
  const sf = readJsonSafe(SF_CFG_PATH);
  const parsed = parseMoodAndText(text);
  const { mood, emotion, speed, auraMoodValue, source, text: cleanText } = parsed;
  if (!cleanText) throw new Error("空文本");

  const useMiniMax = Boolean(mm.enabled && mm.apiKey && mm.voiceId);
  const useSf = Boolean(sf.enabled && sf.apiKey);
  if (!useMiniMax && !useSf) throw new Error("未配置 MiniMax 或 SiliconFlow TTS，回退内置语音");

  // 1. Check SHA-256 disk cache (normalized punctuation/whitespace + 0.05 speed bucket for high catchphrase reuse)
  mkdirSync(CACHE_DIR, { recursive: true });
  const speedBucket = (Math.round(Number(speed || 1) * 20) / 20).toFixed(2);
  const normCacheText = cleanText.normalize("NFKC").replace(/[\s，、。！？!?…~～,.]+/gu, "").toLowerCase() || cleanText;
  const providerTag = useMiniMax ? `mm28:${mm.voiceId}:${emotion || "auto"}:${speedBucket}` : `sf:${sf.voices?.[mood] || sf.voiceUri}`;
  const cacheKey = createHash("sha256").update(`v52|${providerTag}|${mood}|${normCacheText}`).digest("hex").slice(0, 24);
  const cacheFile = join(CACHE_DIR, `${cacheKey}.wav`);
  if (existsSync(cacheFile) && Date.now() - statSync(cacheFile).mtimeMs < CACHE_TTL_MS) {
    const outFile = join(outDir, `kirino-tts-${Date.now()}-${randomUUID().slice(0, 6)}.wav`);
    copyFileSync(cacheFile, outFile);
    recordTtsSpend(
      useMiniMax ? "minimax" : "siliconflow",
      useMiniMax ? (mm.model || "speech-2.8-hd") : (sf.model || "FunAudioLLM/CosyVoice2-0.5B"),
      cleanText.length,
      true
    );
    log?.info(`[tts-v5.1] CACHE_HIT [${mood}/${emotion || "auto"} spd=${speed} auraMood=${auraMoodValue} src=${source}]: ${cleanText.slice(0, 24)}`);
    return outFile;
  }

  const rawFile = join(outDir, `kirino-raw-${Date.now()}-${randomUUID().slice(0, 6)}.wav`);
  const outFile = join(outDir, `kirino-tts-${Date.now()}-${randomUUID().slice(0, 6)}.wav`);

  let usedEngine = "";
  let buf = null;

  // 2. Primary: MiniMax Speech-2.8-HD
  if (useMiniMax) {
    try {
      buf = await synthMiniMax(mm, parsed);
      usedEngine = `minimax-2.8-hd`;
    } catch (err) {
      log?.warn?.(`[tts-v5.1] MiniMax failed (${err.message}), falling back to SiliconFlow CosyVoice2`);
    }
  }

  // 3. Fallback: SiliconFlow CosyVoice2 v5
  if (!buf && useSf) {
    buf = await synthSiliconFlow(sf, mood, cleanText);
    usedEngine = `siliconflow-cosyvoice2`;
  }
  if (!buf) throw new Error("MiniMax 与 SiliconFlow 均合成失败，回退内置语音");

  writeFileSync(rawFile, buf);
  const polished = await polishAudioClean(rawFile, outFile, usedEngine.startsWith("minimax"));
  if (!polished) copyFileSync(rawFile, outFile);

  try { unlinkSync(rawFile); } catch {}
  try { copyFileSync(outFile, cacheFile); } catch {}

  pruneDir(outDir, "kirino-tts-", 86400_000, 100);
  pruneDir(CACHE_DIR, "", CACHE_TTL_MS, CACHE_MAX_FILES);

  log?.info(`[tts-v5.1] ${usedEngine} [${mood}/${emotion || "auto"} spd=${speed} auraMood=${auraMoodValue} src=${source}] (${statSync(outFile).size}B): ${cleanText.slice(0, 28)}`);
  return outFile;
}
