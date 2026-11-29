// 高坂桐乃二次元颜文字情绪同步引擎（基于 GitHub kaomojikan/kaomoji-data 精选 315 条）
// 1. 语音回复（<voice>[emo]</voice>）后的中文情绪意译，100% 同步配上对应情绪的日式二次元颜文字（自动替换系统 Emoji 💢😳 等）
// 2. 高情绪纯文字回复按自然节奏（~38% + 25s 冷却）自动点缀匹配颜文字，不刷屏、不连续重复
// 3. 停用自动附发图片表情包；保留 `/颜文字 [情绪]` 查看词库指令

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const BANK_FILE = join(HERE, 'kaomoji-bank.json');
const TRAILING_EMOJI_RE = /[\s\u200d\ufe0f]*(?:[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}][\ufe0f\u200d]*)+$/u;
const HAS_KAOMOJI_RE = /[（(][^()（）\u4e00-\u9fff]{2,14}[)）]|╮\(|\(╯|ヽ\(|ヾ\(|٩\(|┐\(/;

const EMO_ALIASES = {
  angry: 'angry', 炸毛: 'angry', 生气: 'angry', 发火: 'angry', 骂人: 'angry',
  nag: 'nag', annoyed: 'nag', 无语: 'nag', 白眼: 'nag', 嫌弃: 'nag', 烦: 'nag',
  shy: 'shy', 害羞: 'shy', 脸红: 'shy', 傲娇: 'shy', 别扭: 'shy',
  excited: 'excited', 兴奋: 'excited', 开心: 'excited', 安利: 'excited', 梅露露: 'excited',
  smug: 'smug', 得意: 'smug', 骄傲: 'smug', 自信: 'smug', 挑衅: 'smug',
  cry: 'cry', 哭: 'cry', 委屈: 'cry', 怕打雷: 'cry', 难过: 'cry',
  default: 'default', 日常: 'default',
};

let BANK = null;
function loadBank() {
  if (!BANK) {
    try {
      const p = existsSync(BANK_FILE) ? BANK_FILE : '/home/ubuntu/.dsh/plugins-data/aurabot/modules/kirino-chat/kaomoji-bank.json';
      BANK = JSON.parse(readFileSync(p, 'utf8')).buckets || {};
    } catch {
      BANK = {
        angry: ['(╬◣д◢)', '(＃`Д´)'],
        nag: ['╮(╯_╰)╭', '( 一_一)'],
        shy: ['(///ω///)', '(*ﾉωﾉ)'],
        excited: ['(*≧▽≦)', '(☆▽☆)'],
        smug: ['(￣^￣)', '(｀・ω・´)'],
        cry: ['(｡•́︿•̀｡)', '(；д；)'],
        default: ['(￣▽￣)', '(・ω・)'],
      };
    }
  }
  return BANK;
}

function extractVoiceEmotion(voiceVal) {
  const s = String(voiceVal || '').trim();
  const m = s.match(/^\[(default|angry|nag|shy|excited|smug)\]/i);
  if (m) return m[1].toLowerCase();
  if (/ばか|バカ|うるさい|黙れ|！！/.test(s)) return 'angry';
  if (/お兄ちゃん|おにいちゃん|別に|ありがと|…/.test(s)) return 'shy';
  if (/メルル|超かわい|最高/.test(s)) return 'excited';
  if (/ふふん|当然|余裕/.test(s)) return 'smug';
  if (/もう|ほら|あんた|しょうがない/.test(s)) return 'nag';
  return 'default';
}

function inferTextEmotion(text, axes = {}) {
  const t = String(text || '');
  if (/哈？！|再说一遍|笨蛋|闭嘴|滚|气死|吵死了|！！/.test(t) || axes.tsun >= 9) return 'angry';
  if (/才不是|……|别一直盯|谢了|谢谢|才不怕|别走|欧尼酱|哥 /.test(t) || axes.dere >= 6) return 'shy';
  if (/梅露露|超可爱|神回|太棒|绝了|必须看/.test(t)) return 'excited';
  if (/那当然|不服来辩|轻轻松松|哼 |余裕/.test(t) || axes.rival >= 7) return 'smug';
  if (/无聊|烦死了|关我什么事|切 |懒得理|无语/.test(t)) return 'nag';
  if (/知道了|算了|打雷|好怕/.test(t) && axes.tsun <= 3) return 'cry';
  return '';
}

export function registerKirinoExpressions(api, getAxes) {
  api.rule?.(() => "【挑表情审美】只有画质清晰、好玩、贴合二次元/动漫/萌系/傲娇吐槽风格的表情包才用 qq_add_sticker 收进库并起简短贴切名字；糊图、土味图、低俗图、文字截图、广告和陌生真人照一律无视不收（哥哥明确让你收的除外）。");
  const bank = loadBank();
  const recentByChat = new Map(); // chatId -> string[] (last 8 used)
  const lastTextKaomojiAt = new Map();

  function pickKaomoji(chatId, mood) {
    const key = EMO_ALIASES[String(mood || 'default').toLowerCase()] || 'default';
    const pool = bank[key] || bank.default || ['(￣▽￣)'];
    const recent = recentByChat.get(chatId) || [];
    // Bias slightly toward top curated 15 entries (65%) while still exploring full 45-entry pool (35%)
    const subPool = Math.random() < 0.65 ? pool.slice(0, Math.min(15, pool.length)) : pool;
    const fresh = subPool.filter((k) => !recent.includes(k));
    const candidates = fresh.length ? fresh : pool;
    const picked = candidates[Math.floor(Math.random() * candidates.length)];
    recentByChat.set(chatId, [picked, ...recent].slice(0, 8));
    return picked;
  }

  function appendKaomoji(text, kaomoji) {
    let s = String(text || '').trim();
    if (!s || HAS_KAOMOJI_RE.test(s) || /https?:\/\/|```/.test(s)) return s;
    // Replace trailing raw system emojis (💢😳✨) with clean kaomoji
    s = s.replace(TRAILING_EMOJI_RE, '').trim();
    return s ? `${s} ${kaomoji}` : kaomoji;
  }

  // Optional browse command: /颜文字 [情绪]
  api.on('message', async (msg) => {
    const raw = String(msg?.text || msg?.wakeText || '').trim().replace(/^@\S+\s*/, '').trim();
    const m = raw.match(/^[/／]颜文字(?:\s+(.*))?$/);
    if (!m) return false;
    const arg = String(m[1] || '').trim();
    if (!arg) {
      const lines = Object.entries(bank).map(([k, v]) => `- ${k} (${v.length}条): ${v.slice(0, 4).join('  ')}`);
      await api.reply(msg, '【桐乃二次元颜文字库】\n' + lines.join('\n'));
      return true;
    }
    const key = EMO_ALIASES[arg.toLowerCase()] || EMO_ALIASES[arg];
    if (!key || !bank[key]) {
      await api.reply(msg, '支持情绪：炸毛(angry) / 无语(nag) / 害羞(shy) / 兴奋(excited) / 得意(smug) / 委屈(cry) / 日常(default)');
      return true;
    }
    await api.reply(msg, `【${key}】` + bank[key].slice(0, 12).join('  '));
    return true;
  });

  // Global kaomoji rate limiter: keep kaomoji rare & tasteful (~10-15% max, never back-to-back!)
  const repliesSinceKm = new Map(); // chatId -> plain replies since last kaomoji
  const KAOMOJI_STRIP_RE = new RegExp(`\\s*(?:${HAS_KAOMOJI_RE.source})\\s*`, "g");

  api.on('reply/items', (items, info) => {
    if (!Array.isArray(items) || !items.length) return items;
    const chatId = String(info?.chatId || '');
    const voiceItem = items.find((i) => i?.kind === 'voice');

    // Case 1: Voice reply -> respect kaomoji cooldown so higher voice weight never causes kaomoji spam
    if (voiceItem) {
      const nowV = Date.now();
      const elapsedV = nowV - (lastTextKaomojiAt.get(chatId) || 0);
      const gapV = repliesSinceKm.get(chatId) ?? 99;
      const allowKm = elapsedV >= 120_000 && gapV >= 2 && Math.random() < 0.35;
      const emo = extractVoiceEmotion(voiceItem.value);
      const km = allowKm ? pickKaomoji(chatId, emo) : '';
      let handled = false;
      const next = items
        .filter((i) => i?.kind !== 'sticker')
        .map((it) => {
          if (!handled && it?.kind === 'text' && String(it.value || '').trim()) {
            handled = true;
            const rawV = String(it.value || '').replace(TRAILING_EMOJI_RE, '').trim();
            if (allowKm) return { ...it, value: appendKaomoji(rawV, km) };
            // Strip excess LLM kaomoji on voice subtitles during cooldown
            const strippedV = rawV.replace(KAOMOJI_STRIP_RE, ' ').replace(/\s{2,}/g, ' ').trim();
            return { ...it, value: strippedV || rawV };
          }
          return it;
        });
      if (handled) {
        if (allowKm) {
          lastTextKaomojiAt.set(chatId, nowV);
          repliesSinceKm.set(chatId, 0);
        } else {
          repliesSinceKm.set(chatId, gapV + 1);
        }
      }
      return next;
    }

    // Case 2: Normal reply WITH sticker(s) -> strict mutual exclusion (表情包与颜文字二选一：有表情包就不带颜文字，且单轮最多1张表情包)
    const hasSticker = items.some((i) => i?.kind === 'sticker');
    if (hasSticker) {
      let stickerKept = false;
      const gapS = repliesSinceKm.get(chatId) ?? 99;
      repliesSinceKm.set(chatId, gapS + 1);
      return items
        .filter((it) => {
          if (it?.kind !== 'sticker') return true;
          if (stickerKept) return false;
          stickerKept = true;
          return true;
        })
        .map((it) => {
          if (it?.kind !== 'text') return it;
          const rawS = String(it.value || '');
          const cleanedS = rawS.replace(KAOMOJI_STRIP_RE, ' ').replace(/\s{2,}/g, ' ').trim();
          return { ...it, value: cleanedS || rawS };
        });
    }

    const textIdx = items.findLastIndex((i) => i?.kind === 'text' && String(i.value || '').trim().length >= 2);
    if (textIdx < 0) return items;
    const val = String(items[textIdx].value || '');
    if (/https?:\/\/|```/.test(val)) return items;

    const now = Date.now();
    const elapsed = now - (lastTextKaomojiAt.get(chatId) || 0);
    const gapTurns = repliesSinceKm.get(chatId) ?? 99;
    const existingM = val.match(new RegExp(HAS_KAOMOJI_RE.source));

    // Case 2A: LLM itself typed a kaomoji -> strip it if within 120s OR fewer than 3 plain replies since last kaomoji!
    if (existingM) {
      if (elapsed < 120_000 || gapTurns < 3) {
        const stripped = val.replace(KAOMOJI_STRIP_RE, ' ').replace(/\s{2,}/g, ' ').trim();
        repliesSinceKm.set(chatId, gapTurns + 1);
        return stripped ? items.map((it, idx) => (idx === textIdx ? { ...it, value: stripped } : it)) : items;
      }
      // Allowed this time -> deduplicate if exact same kaomoji was used recently
      const kmFound = existingM[0];
      const recent = recentByChat.get(chatId) || [];
      lastTextKaomojiAt.set(chatId, now);
      repliesSinceKm.set(chatId, 0);
      if (recent.slice(0, 6).includes(kmFound)) {
        const axes2 = typeof getAxes === 'function' ? getAxes(chatId) : {};
        const emo2 = inferTextEmotion(val, axes2) || 'default';
        const freshKm = pickKaomoji(chatId, emo2);
        return items.map((it, idx) => (idx === textIdx ? { ...it, value: val.replace(kmFound, freshKm) } : it));
      }
      recentByChat.set(chatId, [kmFound, ...recent].slice(0, 10));
      return items;
    }

    // Case 2B: Pure text without kaomoji -> rare tasteful sprinkle (12% chance, >=180s cooldown, >=4 plain replies!)
    if (elapsed < 180_000 || gapTurns < 4 || val.length > 50) {
      repliesSinceKm.set(chatId, gapTurns + 1);
      return items;
    }
    const axes = typeof getAxes === 'function' ? getAxes(chatId) : {};
    const emo = inferTextEmotion(val, axes);
    if (!emo || Math.random() > 0.12) {
      repliesSinceKm.set(chatId, gapTurns + 1);
      return items;
    }

    const km = pickKaomoji(chatId, emo);
    lastTextKaomojiAt.set(chatId, now);
    repliesSinceKm.set(chatId, 0);
    return items.map((it, idx) => (idx === textIdx ? { ...it, value: appendKaomoji(it.value, km) } : it));
  });

  api.route('/expressions/status', () => ({
    ok: true,
    mode: 'kaomoji_or_sticker_exclusive',
    totalKaomoji: Object.values(bank).reduce((a, b) => a + b.length, 0),
    counts: Object.fromEntries(Object.entries(bank).map(([k, v]) => [k, v.length])),
    samples: Object.fromEntries(Object.keys(bank).map((k) => [k, pickKaomoji('status', k)])),
  }));
}
