// 仿 MeetWq/meme-generator 的轻量 QQ 头像表情包制作器 v1.0.0
// 支持群聊/私聊快捷触发（如 `敲打 @某人`、`垃圾桶 @某人`、`举牌 梅露露天下第一`）以及桐乃自主调用 tool。

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const PY_BIN = process.env.AURABOT_PYTHON || join(homedir(), 'Aurabot', 'pyenv', 'bin', 'python');
const RENDER_SCRIPT = join(HERE, 'render_meme.py');
const AVATAR_CACHE = '/tmp/kirino-meme-avatars';
const TMP_OUT = '/tmp/kirino-meme-out';

const GIF_CMDS = new Set(['敲打', '锤', 'bonk', '摸头', 'rua', 'pet', '旋转', '转圈', 'spin', '丢出去', '扔', 'throw', '爬', 'crawl']);
const ALL_CMDS = [
  '敲打', '锤', '摸头', 'rua', '旋转', '转圈', '丢出去', '扔', '爬',
  '垃圾桶', '逮捕', '抓起来', '膜拜', '问号', '禁止', '嫌弃', '举牌',
];
const CMD_RE = new RegExp(`^(?:[/／]?)(${ALL_CMDS.join('|')})(?:(?:\\s+|(?=@))([\\s\\S]*))?$`, 'i');

mkdirSync(AVATAR_CACHE, { recursive: true });
mkdirSync(TMP_OUT, { recursive: true });

async function fetchAvatar(qq) {
  const cleanQQ = String(qq || '').replace(/\D/g, '');
  if (!cleanQQ) throw new Error('invalid qq');
  const cacheFile = join(AVATAR_CACHE, `${cleanQQ}.jpg`);
  if (existsSync(cacheFile)) {
    try {
      const st = statSync(cacheFile);
      if (Date.now() - st.mtimeMs < 10 * 60_000 && st.size > 500) {
        return cacheFile;
      }
    } catch {}
  }
  const url = `https://q1.qlogo.cn/g?b=qq&nk=${cleanQQ}&s=640`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`avatar HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 200) throw new Error('avatar too small');
  writeFileSync(cacheFile, buf);
  return cacheFile;
}

async function renderMeme(template, targetQQ, extraText = '') {
  const avPath = await fetchAvatar(targetQQ);
  const ext = GIF_CMDS.has(String(template).toLowerCase()) ? 'gif' : 'png';
  const outPath = join(TMP_OUT, `meme_${randomUUID().slice(0, 10)}.${ext}`);
  try {
    await execFileAsync(PY_BIN, [RENDER_SCRIPT, template, avPath, outPath, String(extraText || '').trim()], {
      timeout: 15_000,
    });
    const buf = readFileSync(outPath);
    return { buf, ext, bytes: buf.length };
  } finally {
    try { unlinkSync(outPath); } catch {}
  }
}

async function sendImageToChat(api, chatId, buf) {
  const seg = [{ type: 'image', data: { file: 'base64://' + buf.toString('base64') } }];
  if (chatId.startsWith('group:')) {
    await api.onebot('send_group_msg', { group_id: Number(chatId.slice(6)), message: seg });
  } else if (chatId.startsWith('private:')) {
    await api.onebot('send_private_msg', { user_id: Number(chatId.slice(8)), message: seg });
  }
}

export default {
  id: 'meme-maker',
  name: '桐乃 QQ 头像表情包制作器',
  version: '1.0.0',
  api: 1,
  setup(api) {
    const lastChatAt = new Map();

    // Fast chat trigger: 敲打 @某人 / 垃圾桶 @某人 / 举牌 文字 / 回复某人发 `摸头`
    api.on('message', async (msg) => {
      const rawText = String(msg?.text || msg?.wakeText || '').trim();
      if (!rawText) return false;

      const cleanedLine = rawText.replace(/^@\S+\s*/, '').trim();
      const m = cleanedLine.match(CMD_RE) || rawText.match(CMD_RE);
      if (!m) return false;

      const cmd = m[1];
      let extraText = String(m[2] || '').trim();
      const chatId = String(msg.chatId || '');
      if (!chatId) return false;

      // 3s anti-flood cooldown per chat
      if (Date.now() - (lastChatAt.get(chatId) || 0) < 3000) return true;

      // Resolve target QQ: 1) @mention in raw message (prefer non-bot), 2) quoted reply sender, 3) QQ digits, 4) sender self
      const selfId = String(api.config()?.selfId || '<YOUR_BOT_QQ>');
      const ats = [];
      for (const seg of msg.raw?.message || []) {
        if (seg?.type === 'at' && seg.data?.qq && seg.data.qq !== 'all') {
          ats.push(String(seg.data.qq));
        }
      }
      let targetQQ = ats.find((q) => q !== selfId) || ats[0] || '';

      if (!targetQQ && msg.replyId) {
        try {
          const q = await api.onebot('get_msg', { message_id: Number(msg.replyId) });
          const uid = q?.sender?.user_id || q?.data?.sender?.user_id;
          if (uid) targetQQ = String(uid);
        } catch {}
      }

      if (!targetQQ) {
        const qqMatch = extraText.match(/\b(\d{5,12})\b/);
        if (qqMatch) {
          targetQQ = qqMatch[1];
          extraText = extraText.replace(qqMatch[0], '').trim();
        }
      }

      if (!targetQQ) targetQQ = String(msg.userId || '');
      extraText = extraText.replace(/@\S+/g, '').trim();

      try {
        lastChatAt.set(chatId, Date.now());
        const res = await renderMeme(cmd, targetQQ, extraText);
        await sendImageToChat(api, chatId, res.buf);
        api.log.info(`[meme-maker] 生成 [${cmd}] target=${targetQQ} (${res.bytes}B) -> ${chatId}`);
      } catch (err) {
        api.log.warn(`[meme-maker] 生成失败 [${cmd}]: ${err.message}`);
        await api.reply(msg, '切 表情包没生成出来 换个姿势再试一次');
      }
      return true;
    });

    // Expose as an LLM tool so Kirino can spontaneously roast/bonk someone
    api.tool(({ chat }) => {
      if (chat?.kind === 'system') return [];
      const chatId = String(chat?.chatId || '');
      return [
        api.defineTool({
          name: 'make_avatar_meme',
          description: '用指定群友的 QQ 头像现场生成搞笑表情包并直接发到当前聊天（支持模板：敲打、摸头、旋转、丢出去、爬、垃圾桶、逮捕、膜拜、问号、禁止、嫌弃、举牌）。只在群友让你做图或特别适合整活吐槽时调用。',
          properties: {
            template: { type: 'string', description: '模板名：敲打/摸头/旋转/丢出去/爬/垃圾桶/逮捕/膜拜/问号/禁止/嫌弃/举牌' },
            target_qq: { type: 'string', description: '目标 QQ 号' },
            caption: { type: 'string', description: '可选自定义文字（如举牌内容或吐槽配字，不超过12字）' },
          },
          required: ['template', 'target_qq'],
          execute: async ({ template, target_qq, caption = '' }) => {
            if (!chatId) return { ok: false, error: '缺少当前会话 chatId' };
            try {
              const res = await renderMeme(template, target_qq, caption);
              await sendImageToChat(api, chatId, res.buf);
              return { ok: true, result: `已把 QQ ${target_qq} 做成「${template}」表情包发到聊天里了（${res.bytes}B）` };
            } catch (err) {
              return { ok: false, error: err.message };
            }
          },
        }),
      ];
    });

    api.rule(() => [
      '【头像表情包】群友让你把某人做成敲打/摸头/垃圾桶/举牌/逮捕等表情包时，直接调 make_avatar_meme 发图，发完用极短傲娇口吻补一句即可。',
    ]);

    api.route('/smoke', async () => {
      const ownerQQ = String(api.config()?.ownerQQ || '<YOUR_OWNER_QQ>');
      const gif = await renderMeme('敲打', ownerQQ, '敲醒笨蛋');
      const png = await renderMeme('垃圾桶', ownerQQ, '分类完毕');
      const sign = await renderMeme('举牌', ownerQQ, '梅露露天下第一');
      return {
        ok: true,
        templates: ALL_CMDS,
        gifBytes: gif.bytes,
        pngBytes: png.bytes,
        signBytes: sign.bytes,
        fontPresent: existsSync('/usr/share/fonts/truetype/wqy/wqy-microhei.ttc'),
      };
    });

    api.log.info('[meme-maker] loaded v1.0.0: 12 QQ avatar meme templates ready');
  },
};
