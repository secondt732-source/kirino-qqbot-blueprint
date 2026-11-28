// 仿 FunAudioLLM/SenseVoice：听懂 QQ 语音条 + 识别说话人情绪标签，自动注入桐乃上下文
// 直接复用 SiliconFlow API (FunAudioLLM/SenseVoiceSmall) + ffmpeg 16k WAV 归一化。

import { execFile } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const SF_CFG_PATH = '/home/ubuntu/.dsh/plugins-data/aurabot/local/siliconflow-tts.json';
const STT_MODEL = 'FunAudioLLM/SenseVoiceSmall';

const EMO_MAP = {
  HAPPY: '开心/笑意',
  ANGRY: '生气/激动',
  SAD: '难过/低落',
  FEARFUL: '紧张/害怕',
  DISGUSTED: '嫌弃/无语',
  SURPRISED: '惊讶',
  NEUTRAL: '',
};

function getSfKey() {
  try {
    if (!existsSync(SF_CFG_PATH)) return '';
    return String(JSON.parse(readFileSync(SF_CFG_PATH, 'utf8')).apiKey || '').trim();
  } catch { return ''; }
}

function parseSenseVoiceText(rawText) {
  let s = String(rawText || '').trim();
  const emotions = [];
  for (const [k, label] of Object.entries(EMO_MAP)) {
    if (s.includes(`<|${k}|>`) && label) emotions.push(label);
  }
  if (s.includes('<|Laughter|>')) emotions.push('带笑声');
  if (s.includes('<|Crying|>')) emotions.push('带哭腔');
  // Strip SenseVoice special tokens <|...|>
  const clean = s.replace(/<\|[^|>]+\|>/g, '').trim();
  return { text: clean, emotion: [...new Set(emotions)].join('、'), raw: s };
}

export async function transcribeAudioFile(filePath) {
  const apiKey = getSfKey();
  if (!apiKey) return null;
  const id = randomUUID().slice(0, 10);
  const wavPath = join(tmpdir(), `stt_${id}.wav`);
  try {
    // Normalize audio to 16kHz mono WAV via ffmpeg
    await execFileAsync('ffmpeg', [
      '-y', '-i', filePath, '-ac', '1', '-ar', '16000', '-f', 'wav', wavPath,
    ], { timeout: 12_000 });
    const wavBuf = readFileSync(wavPath);
    if (wavBuf.length < 400) return null;

    const form = new FormData();
    form.append('model', STT_MODEL);
    form.append('file', new Blob([wavBuf], { type: 'audio/wav' }), 'voice.wav');

    const res = await fetch('https://api.siliconflow.cn/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const parsed = parseSenseVoiceText(data?.text || '');
    return parsed.text ? parsed : null;
  } catch {
    return null;
  } finally {
    try { unlinkSync(wavPath); } catch {}
  }
}

async function resolveRecordLocalFile(api, seg) {
  const fileArg = seg?.data?.file || '';
  const urlArg = seg?.data?.url || '';
  const tmpIn = join(tmpdir(), `rec_${randomUUID().slice(0, 10)}.bin`);

  // 1) Try OneBot get_record with mp3/wav conversion (best for QQ SILK v3)
  if (fileArg) {
    for (const fmt of ['mp3', 'wav']) {
      try {
        const res = await api.onebot('get_record', { file: fileArg, out_format: fmt }, { timeoutMs: 8000 });
        const b64 = res?.base64 || res?.data?.base64;
        const p = res?.file || res?.data?.file || res?.url || res?.data?.url;
        if (b64) {
          writeFileSync(tmpIn, Buffer.from(b64, 'base64'));
          return { path: tmpIn, cleanup: true };
        }
        if (p && existsSync(p)) return { path: p, cleanup: false };
        if (p && /^https?:\/\//i.test(p)) {
          const r = await fetch(p, { signal: AbortSignal.timeout(8000) });
          if (r.ok) {
            writeFileSync(tmpIn, Buffer.from(await r.arrayBuffer()));
            return { path: tmpIn, cleanup: true };
          }
        }
      } catch {}
    }
    if (existsSync(fileArg)) return { path: fileArg, cleanup: false };
  }

  // 2) Fallback: download direct URL
  if (urlArg && /^https?:\/\//i.test(urlArg)) {
    try {
      const r = await fetch(urlArg, { signal: AbortSignal.timeout(8000) });
      if (r.ok) {
        writeFileSync(tmpIn, Buffer.from(await r.arrayBuffer()));
        return { path: tmpIn, cleanup: true };
      }
    } catch {}
  }
  return null;
}

export function registerVoiceStt(api) {
  const pending = new Map(); // chatId -> { text, emotion, userId, nickname, at }
  let transcribedCount = 0;

  // Capture incoming QQ voice records and pre-transcribe before LLM prompt runs
  api.on('message', async (msg) => {
    const recSegs = [
      ...(Array.isArray(msg.records) ? msg.records : []),
      ...((msg.raw?.message || []).filter((s) => s?.type === 'record')),
    ];
    if (!recSegs.length) return false;
    const seg = recSegs[0];
    const chatId = String(msg.chatId || '');
    if (!chatId) return false;

    const resolved = await resolveRecordLocalFile(api, seg);
    if (!resolved) return false;
    try {
      const stt = await transcribeAudioFile(resolved.path);
      if (stt?.text) {
        transcribedCount++;
        pending.set(chatId, {
          text: stt.text,
          emotion: stt.emotion,
          userId: String(msg.userId || ''),
          nickname: String(msg.nickname || '对方'),
          at: Date.now(),
        });
        api.log.info(`[voice-stt] 听懂语音 (${chatId}): "${stt.text.slice(0, 60)}" emo=${stt.emotion || 'neutral'}`);
      }
    } finally {
      if (resolved.cleanup) {
        try { unlinkSync(resolved.path); } catch {}
      }
    }
    return false; // Let Aurabot continue normal reply pipeline!
  });

  // Inject freshly transcribed voice content into Kirino's prompt
  api.on('prompt', (content, info) => {
    if (!Array.isArray(content) || !info?.chat || info.chat.kind === 'system') return content;
    const chatId = String(info.chat.chatId || '');
    const item = pending.get(chatId);
    if (!item || Date.now() - item.at > 60_000) return content;
    pending.delete(chatId);

    const emoNote = item.emotion ? `（听上去语气偏：${item.emotion}）` : '';
    const hint = `【刚刚${item.nickname}发来一条 QQ 语音，你已经听清了内容】「${item.text}」${emoNote}（直接自然顺着话回应，不要提“语音转写/识别系统”）`;
    return [{ type: 'text', text: hint }, ...content];
  });

  api.route('/voice/stt-status', () => ({ ok: true, model: STT_MODEL, transcribedCount }));
  return { transcribeAudioFile };
}
