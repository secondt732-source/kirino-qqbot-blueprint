// P0 全局发图安全守卫：
// 1. 解决 Docker 版 NapCat 读不到宿主机本地路径导致 `ENOENT` 的问题（自动转为 base64://）
// 2. 解决 JPEG Base64 以 `/9j/` 开头拼成 `base64:///9j/` 三斜杠被 NapCat 误判成路径报 `ENAMETOOLONG` 的问题（自动转 PNG base64://iVBOR...）

import { probePython } from "./runtime.mjs";
import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const CACHE_MAX_ENTRIES = 32;
const CACHE_MAX_ENTRY_CHARS = 4 * 1024 * 1024;
const CACHE_TTL_MS = 10 * 60 * 1000;
const FFMPEG_MAX_OUTPUT_BYTES = 24 * 1024 * 1024;
const imageCache = new Map();
let ffmpegMissing = false;

function cacheGet(key) {
  const hit = imageCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    imageCache.delete(key);
    return null;
  }
  imageCache.delete(key);
  imageCache.set(key, hit);
  return hit.value;
}

function cacheSet(key, value) {
  if (typeof value !== 'string' || value.length > CACHE_MAX_ENTRY_CHARS) return value;
  if (imageCache.has(key)) imageCache.delete(key);
  imageCache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  while (imageCache.size > CACHE_MAX_ENTRIES) {
    const oldest = imageCache.keys().next().value;
    if (oldest === undefined) break;
    imageCache.delete(oldest);
  }
  return value;
}

function isPngBuffer(buf) {
  return (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  );
}

function jpegBufToPngViaFfmpeg(buf) {
  if (ffmpegMissing) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const chunks = [];
    let total = 0;
    const done = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };

    let child;
    try {
      child = spawn(
        'ffmpeg',
        ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1'],
        { stdio: ['pipe', 'pipe', 'ignore'] },
      );
    } catch (err) {
      if (err?.code === 'ENOENT') ffmpegMissing = true;
      done(null);
      return;
    }

    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      done(null);
    }, 8000);

    child.on('error', (err) => {
      if (err?.code === 'ENOENT') ffmpegMissing = true;
      done(null);
    });
    child.stdout.on('data', (chunk) => {
      total += chunk.length;
      if (total > FFMPEG_MAX_OUTPUT_BYTES) {
        try { child.kill('SIGKILL'); } catch {}
        done(null);
        return;
      }
      chunks.push(chunk);
    });
    child.on('close', (code) => {
      if (code !== 0 || !chunks.length) {
        done(null);
        return;
      }
      const out = Buffer.concat(chunks);
      done(isPngBuffer(out) ? 'base64://' + out.toString('base64') : null);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(buf);
  });
}

async function jpegBufToPngBase64(buf, python) {
  const viaFfmpeg = await jpegBufToPngViaFfmpeg(buf);
  if (viaFfmpeg) return viaFfmpeg;
  if (!python.ok) throw new Error(python.error);
  const id = randomUUID().slice(0, 10);
  const inF = join(tmpdir(), `mg_${id}.jpg`);
  const outF = join(tmpdir(), `mg_${id}.png`);
  try {
    writeFileSync(inF, buf);
    await execFileAsync(python.bin, [
      '-c',
      'import sys; from PIL import Image; Image.open(sys.argv[1]).convert("RGBA").save(sys.argv[2], "PNG", optimize=True)',
      inF, outF,
    ], { timeout: 8000 });
    return 'base64://' + readFileSync(outF).toString('base64');
  } finally {
    try { unlinkSync(inF); } catch {}
    try { unlinkSync(outF); } catch {}
  }
}

export async function sanitizeImageFileSpec(fileSpec, python) {
  const raw = String(fileSpec || '').trim();
  if (!raw) return raw;

  // Case 1: base64:///9j/... (JPEG triple slash bug in NapCat)
  if (raw.startsWith('base64:///9j/') || raw.startsWith('base64:///9J/')) {
    const buf = Buffer.from(raw.slice('base64://'.length), 'base64');
    const cacheKey = `b64:${createHash('sha256').update(buf).digest('hex')}`;
    const cached = cacheGet(cacheKey);
    if (cached) return cached;
    const converted = await jpegBufToPngBase64(buf, python || probePython({}, "媒体防护", ["PIL"]));
    return cacheSet(cacheKey, converted);
  }

  // Case 2: Local host path (/home/... or file:///home/...) -> NapCat Docker cannot stat it!
  let localPath = '';
  if (raw.startsWith('file://')) localPath = raw.slice('file://'.length);
  else if (raw.startsWith('/')) localPath = raw;

  if (localPath && existsSync(localPath)) {
    let cacheKey = '';
    try {
      const st = statSync(localPath);
      if (!st.isFile()) return raw;
      cacheKey = `file:${localPath}:${st.size}:${st.mtimeMs}`;
      const cached = cacheGet(cacheKey);
      if (cached) return cached;
    } catch {}
    const buf = readFileSync(localPath);
    const isJpeg = (buf[0] === 0xff && buf[1] === 0xd8) || /\.jpe?g$/i.test(localPath);
    const result = isJpeg
      ? await jpegBufToPngBase64(buf, python || probePython({}, "媒体防护", ["PIL"]))
      : 'base64://' + buf.toString('base64');
    return cacheKey ? cacheSet(cacheKey, result) : result;
  }

  return raw;
}

export function registerMediaGuard(api) {
  const python = probePython(api, "媒体防护", ["PIL"]);
  let fixedLocal = 0;
  let fixedJpegB64 = 0;

  api.on('send', async (segments) => {
    if (!Array.isArray(segments) || !segments.length) return segments;
    let changed = false;
    const out = [];

    for (const seg of segments) {
      if (seg?.type === 'image' && typeof seg.data?.file === 'string') {
        const orig = seg.data.file;
        const needsFix =
          orig.startsWith('base64:///9j/') ||
          orig.startsWith('base64:///9J/') ||
          orig.startsWith('file://') ||
          orig.startsWith('/');
        if (needsFix) {
          try {
            const fixed = await sanitizeImageFileSpec(orig, python);
            if (fixed !== orig) {
              changed = true;
              if (orig.startsWith('base64://')) fixedJpegB64++; else fixedLocal++;
              out.push({ ...seg, data: { ...seg.data, file: fixed } });
              continue;
            }
          } catch (err) {
            api.log.warn(`[media-guard] 转码失败: ${err.message}`);
          }
        }
      }
      out.push(seg);
    }

    return changed ? out : segments;
  });

  const status = () => ({ ok: python.ok, python, fixedLocal, fixedJpegB64 });
  api.route('/media-guard/status', status);
  return { sanitizeImageFileSpec: (fileSpec) => sanitizeImageFileSpec(fileSpec, python), status };
}
