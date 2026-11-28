// 仿 DTXingFeng/tingfeng：动图 GIF 自动抽取 4 个等距关键帧拼成 2×2 四格连环画，让视觉模型完整看懂动图剧情与笑点。
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export async function gifToStoryboardJpeg(gifBuf) {
  const id = randomUUID().slice(0, 10);
  const inFile = join(tmpdir(), `gif_in_${id}.gif`);
  const outFile = join(tmpdir(), `gif_grid_${id}.jpg`);
  try {
    writeFileSync(inFile, gifBuf);
    // Count frames via ffprobe
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error', '-count_frames', '-select_streams', 'v:0',
      '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', inFile,
    ], { timeout: 6000 });
    const frames = Number(String(stdout || '').trim()) || 0;
    if (frames < 3) return null;

    const step = Math.max(1, Math.floor(frames / 4));
    const vf = `select='not(mod(n\\,${step}))',scale='min(360,iw)':-2,tile=2x2:padding=4:margin=4:color=white`;
    await execFileAsync('ffmpeg', [
      '-y', '-i', inFile, '-vf', vf, '-frames:v', '1', '-q:v', '4', outFile,
    ], { timeout: 8000 });
    if (!existsSync(outFile)) return null;
    const outBuf = readFileSync(outFile);
    return outBuf.length > 500 ? { buf: outBuf, frames } : null;
  } catch {
    return null;
  } finally {
    try { unlinkSync(inFile); } catch {}
    try { unlinkSync(outFile); } catch {}
  }
}

export function registerGifGrid(api) {
  let convertedCount = 0;

  api.on('prompt', async (content, info) => {
    if (!Array.isArray(content) || !info?.chat || info.chat.kind === 'system') return content;
    let changed = false;
    const next = [];

    for (const part of content) {
      const isGif = part?.type === 'image' && typeof part.data === 'string' && (
        part.mediaType === 'image/gif' ||
        Number(part.frames || 0) >= 3 ||
        part.data.startsWith('R0lGOD')
      );
      if (!isGif) {
        next.push(part);
        continue;
      }
      try {
        const rawBuf = Buffer.from(part.data, 'base64');
        const grid = await gifToStoryboardJpeg(rawBuf);
        if (grid) {
          convertedCount++;
          changed = true;
          next.push({
            ...part,
            data: grid.buf.toString('base64'),
            mediaType: 'image/jpeg',
            frames: 1,
          });
          next.push({
            type: 'text',
            text: `（上面这张 ${grid.frames} 帧动图已自动展开为 2×2 四格时间顺序画面：左上→右上→左下→右下）`,
          });
          continue;
        }
      } catch {}
      next.push(part);
    }

    return changed ? next : content;
  });

  api.route('/gif/status', () => ({ ok: true, convertedCount }));
  return { gifToStoryboardJpeg };
}
