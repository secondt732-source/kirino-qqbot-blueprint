// 仿 OpenMiQ/makeitaquote + nonebot_plugin_quote：
// 引用消息发「入典」或「语录」，自动生成 Make-it-a-Quote 黑白渐隐头像金句海报并按群严格隔离存档！

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const PY_BIN = process.env.AURABOT_PYTHON || join(homedir(), 'Aurabot', 'pyenv', 'bin', 'python');
const RENDER_SCRIPT = join(HERE, 'render_quote.py');
const AVATAR_CACHE = '/tmp/kirino-meme-avatars';
const TMP_OUT = '/tmp/kirino-quote-out';

mkdirSync(AVATAR_CACHE, { recursive: true });
mkdirSync(TMP_OUT, { recursive: true });

async function fetchAvatar(qq) {
  const cleanQQ = String(qq || '').replace(/\D/g, '') || '<YOUR_BOT_QQ>';
  const cacheFile = join(AVATAR_CACHE, `${cleanQQ}.jpg`);
  if (existsSync(cacheFile)) {
    try {
      const st = statSync(cacheFile);
      if (Date.now() - st.mtimeMs < 10 * 60_000 && st.size > 500) return cacheFile;
    } catch {}
  }
  const r = await fetch(`https://q1.qlogo.cn/g?b=qq&nk=${cleanQQ}&s=640`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`avatar HTTP ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  writeFileSync(cacheFile, buf);
  return cacheFile;
}

async function renderPoster(qq, text, author, dateStr) {
  const av = await fetchAvatar(qq);
  const out = join(TMP_OUT, `quote_${randomUUID().slice(0, 10)}.png`);
  try {
    await execFileAsync(PY_BIN, [RENDER_SCRIPT, av, out, text, author, dateStr], { timeout: 12_000 });
    return readFileSync(out);
  } finally {
    try { unlinkSync(out); } catch {}
  }
}

function loadChatQuotes(file) {
  try {
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) || [];
  } catch {}
  return [];
}

function saveChatQuotes(file, arr) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  writeFileSync(tmp, JSON.stringify(arr, null, 2), 'utf8');
  renameSync(tmp, file);
}

function todayStr() {
  const d = new Date(Date.now() + 8 * 3600_000);
  return d.toISOString().slice(0, 10);
}

function extractTextFromSegments(segs) {
  if (!Array.isArray(segs)) return '';
  return segs
    .filter((s) => s?.type === 'text')
    .map((s) => String(s.data?.text || ''))
    .join('')
    .trim();
}

export default {
  id: 'quote-wall',
  name: '入典！群友名言语录墙',
  version: '1.0.0',
  api: 1,
  setup(api) {
    function quoteFileFor(chatId) {
      const safe = String(chatId || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_');
      return api.dataDir('quotes', `${safe}.json`);
    }

    api.on('message', async (msg) => {
      const rawText = String(msg.text || msg.wakeText || '').trim();
      const text = rawText.replace(/^@\S+\s*/, '').trim();
      const chatId = String(msg.chatId || '');
      if (!text || !chatId) return false;

      // 1) Delete quote (owner only): `删语录 <id>`
      const delM = text.match(/^[/／]?删语录\s+(\d+)$/);
      if (delM) {
        if (!api.isOwner(msg.userId)) return false;
        const idx = Number(delM[1]) - 1;
        const f = quoteFileFor(chatId);
        const list = loadChatQuotes(f);
        if (idx < 0 || idx >= list.length) {
          await api.reply(msg, `没找到第 ${idx + 1} 条语录 当前共 ${list.length} 条`);
          return true;
        }
        const [removed] = list.splice(idx, 1);
        saveChatQuotes(f, list);
        await api.reply(msg, `删掉了「${removed.text.slice(0, 20)}」 当前还剩 ${list.length} 条`);
        return true;
      }

      // 2) List quotes: `语录列表`
      if (/^[/／]?(语录列表|典籍|群语录列表)$/.test(text)) {
        const list = loadChatQuotes(quoteFileFor(chatId));
        if (!list.length) {
          await api.reply(msg, '本群还没人入典 引用一句逆天发言发「入典」就能存档');
          return true;
        }
        const recent = list.slice(-8).map((q, i) => `#${list.length - Math.min(8, list.length) + i + 1} ${q.author}：「${q.text.slice(0, 28)}」`);
        await api.reply(msg, `【本群入典语录 共 ${list.length} 条】\n` + recent.join('\n'));
        return true;
      }

      // 3) Random quote: `随机语录` / `群语录` / `来条语录` (optional @someone filter)
      if (/^[/／]?(随机语录|群语录|来条语录|处刑)(?:\s+.*)?$/.test(text)) {
        const list = loadChatQuotes(quoteFileFor(chatId));
        if (!list.length) {
          await api.reply(msg, '本群语录库还是空的 先引用条消息发「入典」吧');
          return true;
        }
        const selfId = String(api.config()?.selfId || '<YOUR_BOT_QQ>');
        const atQQ = (msg.raw?.message || [])
          .filter((s) => s?.type === 'at' && s.data?.qq && s.data.qq !== 'all' && String(s.data.qq) !== selfId)
          .map((s) => String(s.data.qq))[0] || '';
        const pool = atQQ ? list.filter((q) => String(q.qq) === atQQ) : list;
        if (!pool.length) {
          await api.reply(msg, '这个人还没在本群留下黑历史呢');
          return true;
        }
        const picked = pool[Math.floor(Math.random() * pool.length)];
        try {
          const buf = await renderPoster(picked.qq, picked.text, picked.author, picked.date || '');
          await api.sendSegments(chatId, [{ type: 'image', data: { file: 'base64://' + buf.toString('base64') } }], 'quote-random');
        } catch (err) {
          await api.reply(msg, `语录海报渲染失败：${err.message}`);
        }
        return true;
      }

      // 4) Archive & render quote: reply + `入典`/`语录`/`记入史册`, OR `入典 @某人 <文字>`
      const addM = text.match(/^[/／]?(入典|语录|记入史册|quote)(?:\s+([\s\S]*))?$/i);
      if (!addM) return false;
      const arg = String(addM[2] || '').replace(/@\S+/g, '').trim();

      let targetQQ = '';
      let targetName = '';
      let quoteText = '';

      if (msg.replyId && !arg) {
        try {
          const q = await api.onebot('get_msg', { message_id: Number(msg.replyId) });
          const data = q?.data || q;
          targetQQ = String(data?.sender?.user_id || '');
          targetName = String(data?.sender?.card || data?.sender?.nickname || targetQQ);
          quoteText = extractTextFromSegments(data?.message) || String(data?.raw_message || '').replace(/\[CQ:[^\]]+\]/g, '').trim();
        } catch {}
      } else if (arg) {
        const selfId = String(api.config()?.selfId || '<YOUR_BOT_QQ>');
        const atQQ = (msg.raw?.message || [])
          .filter((s) => s?.type === 'at' && s.data?.qq && s.data.qq !== 'all' && String(s.data.qq) !== selfId)
          .map((s) => String(s.data.qq))[0] || '';
        targetQQ = atQQ || String(msg.userId || '');
        targetName = atQQ ? `群友${atQQ.slice(-4)}` : String(msg.nickname || targetQQ);
        if (atQQ && msg.kind === 'group') {
          try {
            const info = await api.onebot('get_group_member_info', { group_id: Number(msg.groupId), user_id: Number(atQQ) });
            const d = info?.data || info;
            targetName = d?.card || d?.nickname || targetName;
          } catch {}
        }
        quoteText = arg;
      }

      if (!quoteText || !targetQQ) {
        await api.reply(msg, '引用一条带文字的消息发「入典」，或者发「入典 @某人 暴论内容」');
        return true;
      }

      const item = { qq: targetQQ, author: targetName, text: quoteText.slice(0, 140), date: todayStr(), at: Date.now() };
      const f = quoteFileFor(chatId);
      const list = loadChatQuotes(f);
      // Avoid exact duplicate spam
      if (!list.some((x) => x.qq === item.qq && x.text === item.text)) {
        list.push(item);
        saveChatQuotes(f, list.slice(-200));
      }

      try {
        const buf = await renderPoster(item.qq, item.text, item.author, item.date);
        await api.sendSegments(chatId, [{ type: 'image', data: { file: 'base64://' + buf.toString('base64') } }], 'quote-add');
        api.log.info(`[quote-wall] 入典成功 (${chatId}): ${item.author} -> "${item.text.slice(0, 30)}"`);
      } catch (err) {
        await api.reply(msg, `海报生成失败：${err.message}`);
      }
      return true;
    });

    api.route('/smoke', async () => {
      const ownerQQ = String(api.config()?.ownerQQ || '<YOUR_OWNER_QQ>');
      const buf = await renderPoster(ownerQQ, '什么嘛 这种程度就想难倒我高坂桐乃？', '高坂桐乃', todayStr());
      return { ok: true, posterBytes: buf.length };
    });

    api.log.info('[quote-wall] loaded v1.0.0: Make-it-a-Quote + per-group archive');
  },
};
