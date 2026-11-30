// P0 全局发图安全守卫：
// 1. 解决 Docker 版 NapCat 读不到宿主机本地路径导致 `ENOENT` 的问题（自动转为 base64://）
// 2. 解决 JPEG Base64 以 `/9j/` 开头拼成 `base64:///9j/` 三斜杠被 NapCat 误判成路径报 `ENAMETOOLONG` 的问题（自动转 PNG base64://iVBOR...）

import { probePython } from "./runtime.mjs";
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

async function jpegBufToPngBase64(buf, python) {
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
    return jpegBufToPngBase64(buf, python || probePython({}, "媒体防护", ["PIL"]));
  }

  // Case 2: Local host path (/home/... or file:///home/...) -> NapCat Docker cannot stat it!
  let localPath = '';
  if (raw.startsWith('file://')) localPath = raw.slice('file://'.length);
  else if (raw.startsWith('/')) localPath = raw;

  if (localPath && existsSync(localPath)) {
    const buf = readFileSync(localPath);
    const isJpeg = (buf[0] === 0xff && buf[1] === 0xd8) || /\.jpe?g$/i.test(localPath);
    if (isJpeg) return jpegBufToPngBase64(buf, python || probePython({}, "媒体防护", ["PIL"]));
    return 'base64://' + buf.toString('base64');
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
