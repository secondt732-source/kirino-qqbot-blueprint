// 高坂桐乃二次元颜文字情绪同步引擎（基于 GitHub kaomojikan/kaomoji-data 精选 315 条）
// 1. 语音回复（<voice>[emo]</voice>）后的中文情绪意译，100% 同步配上对应情绪的日式二次元颜文字（自动替换系统 Emoji 💢😳 等）
// 2. 纯文字的颜文字和网聊符号共用低概率、冷却及最少轮次间隔
// 3. 按配置和冷却自动附发表情包；保留 `/颜文字 [情绪]` 查看词库指令

import { stickerReplySettings } from "./runtime.mjs";
import { outboundModesEnabled } from "./outbound-mode.mjs";
import { wantsSpace, correctsTurn } from "./turn-intent.mjs";
import { aurabotPath, gatewayExtensionsEnabled } from "./runtime.mjs";
import { voiceAsText } from "./voice-replies.mjs";
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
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

function loadBank(directory) {
  const bankFile = join(directory, 'kaomoji-bank.json');
  let bank;
  try {
    const p = existsSync(bankFile) ? bankFile : join(HERE, 'kaomoji-bank.json');
    bank = JSON.parse(readFileSync(p, 'utf8')).buckets || {};
  } catch {
    bank = {
      angry: ['(╬◣д◢)', '(＃`Д´)'],
      nag: ['╮(╯_╰)╭', '( 一_一)'],
      shy: ['(///ω///)', '(*ﾉωﾉ)'],
      excited: ['(*≧▽≦)', '(☆▽☆)'],
      smug: ['(￣^￣)', '(｀・ω・´)'],
      cry: ['(｡•́︿•̀｡)', '(；д；)'],
      default: ['(￣▽￣)', '(・ω・)'],
    };
  }
  return bank;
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

const NET_SYMBOL_RE = /ｗ{3,}|\/{4,}|～{2,}/g;

export function expressionChance(value) {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(0.15, Math.max(0, value)) : 0.14;
}

const MAX_DECORATION_CHANCE = 0.25;
const PROTECTED_TEXT = /(```[\s\S]*?(?:```|$)|`[^`\n]+`|\[[^\]\n]*\]\([^)]+\)|https?:\/\/[^\s<>()]+)/giu;
const BARE_FACES = /(?<![\p{Script=Latin}\p{N}_])(?:[TtQqOo][_.﹏][TtQqOo]|[Qq][AaWw][Qq]|\^_\^|>_<|；＿；|ಥ_ಥ|orz)(?![\p{Script=Latin}\p{N}_])/giu;
const PARENTHESIZED = /[╮ヽヾ٩┐]?[（(][^()（）\n]{2,24}[)）][╭ノ]?/gu;
const FACE_MARKS = /[◣◢･・ωдД╯╰｡¬≧≦ಠಥ﹏＿ヽ٩☉★☆￣▽ᴗ•皿εー∀´`益°⌒]|[（(](?:[TtQqOo0^;一ー￣`´][_.][TtQqOo0^;一ー￣`´]|>_<)[)）]/u;

function decorationChance(config) {
  const value = config?.ext?.["kirino-chat"]?.decorationMaxChance;
  return Number.isFinite(value) ? Math.max(0, Math.min(MAX_DECORATION_CHANCE, value)) : MAX_DECORATION_CHANCE;
}

export function chooseDecoration(weights, ceiling, draw) {
  const entries = Object.entries(weights).filter(([, weight]) => weight > 0);
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  const chance = Math.min(total, ceiling, MAX_DECORATION_CHANCE);
  if (!(draw < chance)) return "";
  let point = draw * total / chance;
  for (const [kind, weight] of entries) {
    if (point < weight) return kind;
    point -= weight;
  }
  return entries.at(-1)?.[0] || "";
}

export function registerKirinoExpressions(api, replyContext, { experience, clock = Date.now, random = Math.random } = {}) {
  api.rule?.(() => "【挑表情审美】只有画质清晰、好玩、贴合二次元/动漫/萌系/傲娇吐槽风格的表情包才用 qq_add_sticker 收进库；若图中是《俺妹》角色（桐乃/黑猫/绫濑/沙织/麻奈实/加奈子/京介/梅露露），命名必须标出角色名（如「桐乃炸毛」「黑猫冷笑」）并把角色名放进 tags；糊图、土味图、低俗图、广告截图、陌生真人照一律无视不收（哥哥明确让你收的除外）。");
  const bank = loadBank(api.dir || HERE);
  const faces = [...new Set(Object.values(bank).flat().filter((word) => typeof word === "string" && word))];
  const bankFaces = faces.length ? new RegExp(faces.sort((a, b) => b.length - a.length).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gu") : null;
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


  const OREIMO_CAPTION_PROMPT =
    "你是《我的妹妹哪有这么可爱》（俺妹 / Oreimo）资深二次元表情包标注员。请仔细看这张表情包图片，先判断图中是否为《俺妹》角色：\n" +
    "- 桐乃（高坂桐乃）：暖金棕/浅茶色长直发、左太阳穴两枚细长粉紫发夹、蓝青色眼睛、傲娇/生气/害羞/得意/哭泣等。\n" +
    "- 黑猫（五更琉璃）：黑长直齐刘海、常穿黑白哥特萝莉洋装或校服、紫红/暗红眼、眼角泪痣、有时戴猫耳。\n" +
    "- 绫濑（新垣绫濑）：黑长直、温柔模特少女或黑化病娇眼神。\n" +
    "- 沙织（槙岛沙织）：大圆厚眼镜或摘镜御姐、宅女大姐头。\n" +
    "- 麻奈实（田村麻奈实）：圆眼镜棕发土妹子风格。\n" +
    "- 加奈子（来栖加奈子）：双马尾娇小毒舌/偶像风。\n" +
    "- 京介（高坂京介）：深棕短发普通男高中生。\n" +
    "- 梅露露（星尘☆小魔女梅露露）：粉色双马尾魔法少女、星星发饰。\n" +
    "【标注规则】\n" +
    "1) 如果是《俺妹》角色，name 必须以角色简称开头（如「桐乃炸毛」「黑猫冷笑」「绫濑黑化」「梅露露卖萌」「京介无语」），总长 4–10 字；tags 第一项必须是该角色简称（如 [\"桐乃\",\"生气\",\"傲娇\"]）。\n" +
    "2) 如果明显不是《俺妹》角色（如其他番剧/猫猫/纯文字梗），绝不要硬套俺妹角色，直接按画面角色/情绪起 4–10 字简短名和 2–3 个标签。\n" +
    "只输出严格 JSON：{\"character\":\"角色名或无\",\"name\":\"4-10字名字\",\"tags\":[\"标签1\",\"标签2\",\"标签3\"]}";

  function getSfVisionKey() {
    try {
      const c = api.config?.() || {};
      return String(c.imageGen?.apiKey || c.memory?.vector?.apiKey || "").trim();
    } catch { return ""; }
  }

  function detectMime(buf) {
    if (buf[0] === 0x89 && buf[1] === 0x50) return "image/png";
    if (buf[0] === 0x47 && buf[1] === 0x49) return "image/gif";
    if (buf[0] === 0x52 && buf[1] === 0x49) return "image/webp";
    return "image/jpeg";
  }

  async function captionStickerOreimo(buf) {
    const apiKey = getSfVisionKey();
    if (!apiKey || !Buffer.isBuffer(buf) || buf.length < 200) return null;
    const mime = detectMime(buf);
    const dataUri = `data:${mime};base64,${buf.toString("base64")}`;
    try {
      const res = await fetch("https://api.siliconflow.cn/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "Qwen/Qwen3-VL-30B-A3B-Instruct",
          messages: [{
            role: "user",
            content: [
              { type: "image_url", image_url: { url: dataUri } },
              { type: "text", text: OREIMO_CAPTION_PROMPT },
            ],
          }],
          max_tokens: 140,
          temperature: 0.2,
        }),
        signal: AbortSignal.timeout(25_000),
      });
      if (!res.ok) return null;
      const j = await res.json();
      const raw = String(j?.choices?.[0]?.message?.content || "").trim();
      const m = raw.match(/\{[\s\S]*\}/);
      if (!m) return null;
      const parsed = JSON.parse(m[0]);
      const name = String(parsed.name || "").trim().slice(0, 12);
      const tags = (Array.isArray(parsed.tags) ? parsed.tags : [])
        .map((t) => String(t || "").trim().slice(0, 10))
        .filter(Boolean)
        .slice(0, 3);
      return name ? { character: String(parsed.character || ""), name, tags } : null;
    } catch {
      return null;
    }
  }

  async function fetchStickerBuffer(seg) {
    const d = seg?.data || {};
    let url = String(d.url || "").trim();
    if (!url && d.file) {
      try {
        const r = await api.onebot("get_image", { file: String(d.file) }, { timeoutMs: 8000 });
        url = String(r?.url || r?.data?.url || "").trim();
        const localFile = String(r?.file || r?.data?.file || "").trim();
        if (!url && localFile && existsSync(localFile)) return readFileSync(localFile);
      } catch {}
    }
    if (!url) return null;
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length >= 200 && buf.length <= 5 * 1024 * 1024 ? buf : null;
  }

  async function saveOwnerStickerSeg(seg, fromChatId, { syncCaption = false } = {}) {
    const store = api.use?.("stickers");
    if (!store?.addFromBuffer) return { ok: false, reason: "no stickers store" };
    const buf = await fetchStickerBuffer(seg);
    if (!buf) return { ok: false, reason: "download failed" };
    const r = await store.addFromBuffer(buf, { from: fromChatId || "owner-private", toQQ: false });
    if (!r?.ok || !r.item?.md5) return r;
    const md5 = r.item.md5;
    const needCaption = !r.item.name || !/桐乃|黑猫|绫濑|沙织|麻奈实|加奈子|京介|梅露露/.test(r.item.name);
    const runCap = async () => {
      const cap = await captionStickerOreimo(buf);
      if (cap?.name) {
        await store.rename?.(md5, cap.name, cap.tags);
        api.log?.info?.(`[stickers-oreimo] 标注完成 ${md5.slice(0, 8)} -> 「${cap.name}」 #${cap.tags.join(" #")}`);
        return cap;
      }
      return null;
    };
    if (needCaption) {
      if (syncCaption) {
        const cap = await runCap();
        return { ...r, captioned: cap };
      }
      runCap().catch(() => {});
    }
    return r;
  }

  async function importOwnerRecentStickers(count = 40) {
    if (!gatewayExtensionsEnabled(api)) return { ok: false, message: "当前网关未启用历史消息扩展" };
    const ownerQQ = String(api.config?.()?.ownerQQ || "");
    if (!ownerQQ) return { ok: false, message: "no ownerQQ" };
    const res = await api.onebot("get_friend_msg_history", { user_id: Number(ownerQQ), count }, { timeoutMs: 12_000 });
    const msgs = Array.isArray(res?.messages) ? res.messages : (Array.isArray(res?.data?.messages) ? res.data.messages : []);
    let found = 0, added = 0, existed = 0, failed = 0;
    const items = [];
    for (const m of msgs) {
      if (String(m?.user_id || m?.sender?.user_id || "") !== ownerQQ) continue;
      const segs = Array.isArray(m?.message) ? m.message : [];
      for (const seg of segs) {
        if (seg?.type !== "image") continue;
        const d = seg.data || {};
        const isSticker = Number(d.sub_type ?? d.subType ?? 0) === 1 || /表情/.test(String(d.summary || "")) || String(d.file || "").toLowerCase().endsWith(".gif");
        if (!isSticker) continue;
        found++;
        const r = await saveOwnerStickerSeg(seg, `private:${ownerQQ}`, { syncCaption: true });
        if (r?.ok && r.existed) {
          existed++;
          items.push({ md5: r.item?.md5?.slice(0, 8), status: "existed", name: r.captioned?.name || r.item?.name || "", tags: r.captioned?.tags || r.item?.tags || [] });
        } else if (r?.ok) {
          added++;
          items.push({ md5: r.item?.md5?.slice(0, 8), status: "added", name: r.captioned?.name || r.item?.name || "", tags: r.captioned?.tags || r.item?.tags || [] });
        } else {
          failed++;
        }
      }
    }
    return { ok: true, found, added, existed, failed, items };
  }

  // Owner private chat: auto-collect ALL stickers Brother sends + Oreimo character-aware labeling!
  api.on("message", (msg) => {
    const isPrivate = msg?.kind === "private" || String(msg?.chatId || "").startsWith("private:");
    if (!msg || !isPrivate || !api.isOwner?.(msg.userId)) return false;
    const rawSegs = Array.isArray(msg.raw?.message) ? msg.raw.message : [];
    const stickerSegs = Array.isArray(msg.stickers) && msg.stickers.length
      ? msg.stickers
      : rawSegs.filter((s) => s?.type === "image" && (Number(s.data?.sub_type ?? s.data?.subType ?? 0) === 1 || /表情/.test(String(s.data?.summary || ""))));
    if (!stickerSegs.length) return false;
    for (const seg of stickerSegs) {
      saveOwnerStickerSeg(seg, msg.chatId || `private:${msg.userId}`, { syncCaption: false })
        .then((r) => {
          if (r?.ok && !r.existed) api.log?.info?.(`[stickers-owner] 已自动收下哥哥私聊表情 ${r.item?.md5?.slice(0, 8) || ""}`);
        })
        .catch(() => {});
    }
    return false;
  });

  api.route("/expressions/import-owner-recent", async (req) => {
    const q = api.core?.http?.query?.(req) || {};
    return importOwnerRecentStickers(Math.min(60, Math.max(5, Number(q.count) || 40)));
  });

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

  const STICKER_INDEX_FILE = aurabotPath(api, 'stickers', 'index.json');
  const EMO_STICKER_KW = {
    angry: ['炸毛', '生气', '瞪眼', '叉叉', '拒绝', '嘲讽'],
    shy: ['害羞', '捂脸', '咬笔', '脸红', '微笑', '捂嘴'],
    smug: ['吐舌', '得意', '嘲讽', '点赞', '卖萌'],
    nag: ['累', '躺平', '疲惫', '叉叉', '拒绝', '委屈', '思考'],
    excited: ['卖萌', '微笑', '萌', '捂嘴', '点赞', '开心'],
    cry: ['委屈', '泪', '呆萌', '疲惫'],
    default: ['微笑', '呆萌', '思考', '卖萌', '猫门', '捂嘴', '确认'],
  };
  let cachedStickers = { mtime: 0, items: [] };
  const lastStickerAt = new Map();
  const recentStickersByChat = new Map();

  function loadStickerItems() {
    try {
      if (!existsSync(STICKER_INDEX_FILE)) return [];
      const st = statSync(STICKER_INDEX_FILE);
      if (st.mtimeMs !== cachedStickers.mtime) {
        const d = JSON.parse(readFileSync(STICKER_INDEX_FILE, 'utf8'));
        cachedStickers = {
          mtime: st.mtimeMs,
          items: Array.isArray(d?.items) ? d.items.filter((x) => x?.file && !(x.tags || []).includes('不随机发')) : [],
        };
      }
      return cachedStickers.items;
    } catch {
      return [];
    }
  }

  function pickSmartSticker(chatId, replyText, emo) {
    const items = loadStickerItems();
    if (!items.length) return null;
    const recent = recentStickersByChat.get(chatId) || [];
    const fresh = items.filter((it) => !recent.includes(it.md5));
    const pool = fresh.length >= 3 ? fresh : items;

    const kws = EMO_STICKER_KW[emo] || EMO_STICKER_KW.default;
    const mentionsKirino = /桐乃|本姑娘/.test(replyText);
    const mentionsKuroneko = /黑猫|琉璃/.test(replyText);

    let bestScore = -1;
    let bestBucket = [];
    for (const it of pool) {
      const hay = `${it.name || ''} ${(it.tags || []).join(' ')}`;
      let score = 0;
      for (const kw of kws) {
        if (hay.includes(kw)) score += 3;
      }
      if (mentionsKirino && hay.includes('桐乃')) score += 4;
      if (mentionsKuroneko && hay.includes('黑猫')) score += 4;
      if (/累|躺平|不想动|困/.test(replyText) && /累|躺平/.test(hay)) score += 6;
      if (/滚|闭嘴|别来|烦|吵死了|笨蛋/.test(replyText) && /炸毛|生气|叉叉|瞪眼|拒绝/.test(hay)) score += 4;
      if (/才不是|脸红|害羞|别盯/.test(replyText) && /害羞|捂脸|脸红|咬笔/.test(hay)) score += 4;
      if (/好|行|对|OK|可以|确认/.test(replyText) && /确认|点赞|微笑/.test(hay)) score += 3;
      if (score > bestScore) {
        bestScore = score;
        bestBucket = [it];
      } else if (score === bestScore) {
        bestBucket.push(it);
      }
    }
    const chosen = (bestBucket.length ? bestBucket : pool)[Math.floor(random() * (bestBucket.length || pool.length))];
    if (chosen?.md5) {
      recentStickersByChat.set(chatId, [chosen.md5, ...recent].slice(0, 8));
    }
    return chosen || null;
  }

  const repliesSinceKm = new Map(); // chatId -> plain replies since last kaomoji
  const KAOMOJI_STRIP_RE = new RegExp(`\\s*(?:${HAS_KAOMOJI_RE.source})\\s*`, "g");
  const plain = (text) => String(text || '').replace(KAOMOJI_STRIP_RE, ' ').replace(NET_SYMBOL_RE, '').replace(/ +/g, ' ').trim();
  function withoutDecorations(items) {
    const plainItems = items.map((item) => {
      if (item?.kind !== 'text' || /https?:\/\/|```/.test(String(item.value))) return item;
      return { ...item, value: plain(item.value) };
    }).filter((item) => item?.kind !== 'text' || item.value);
    return plainItems.length ? plainItems : [{ ...items[0], value: "嗯" }];
  }

  function gatedItems(items, info, cfg) {
    const chatId = String(info?.chatId || "");
    const voice = cfg?.voice?.enabled !== false && items.find((item) => item?.kind === "voice");
    const voices = items.filter((item) => item?.kind === "voice");
    const sticker = cfg?.stickers?.enabled !== false && items.find((item) => item?.kind === "sticker");
    const normalized = new Map();
    const stripped = items.flatMap((item) => {
      if (!item || item.kind === "voice" || item.kind === "sticker") return [];
      if (item.kind !== "text") return [item];
      const value = String(item.value ?? "").split(PROTECTED_TEXT)
        .map((chunk, i) => {
          if (i % 2) return chunk;
          const withoutBank = bankFaces ? chunk.replace(bankFaces, "") : chunk;
          return withoutBank.replace(PARENTHESIZED, (part) => FACE_MARKS.test(part) ? " " : part)
            .replace(BARE_FACES, "").replace(NET_SYMBOL_RE, "").replace(/ {2,}/g, " ");
        }).join("").trim();
      if (!value) return [];
      const next = { ...item, value };
      normalized.set(item, next);
      return [next];
    });
    const captions = stripped.filter((item) => item.kind === "text");
    const plain = voices.length ? voiceAsText(captions, voices, chatId) : captions;
    if (stripped.length > captions.length) {
      if (!voices.length) return stripped;
      if (!captions.length) return [...plain, ...stripped];
      let index = 0;
      return stripped.map((item) => item.kind === "text" ? plain[index++] : item);
    }
    const tail = plain.at(-1);
    const value = String(tail?.value || "");
    const now = clock();
    const gap = repliesSinceKm.get(chatId) ?? 99;
    const tier = replyContext?.(info);
    const inner = ["L2", "L2_PARTNER", "L3"].includes(tier?.tier);
    const emotional = inferTextEmotion(value, tier?.state);
    const canAttach = Boolean(value) && !/https?:\/\/|```/.test(value);
    const stickerOptions = experience?.read().stickerReplies ?? stickerReplySettings(cfg);
    const autoSticker = canAttach && cfg?.stickers?.enabled !== false && value.length >= 2 && value.length <= 55 &&
      now - (lastStickerAt.get(chatId) || 0) >= stickerOptions.cooldownSec * 1000 && loadStickerItems().length > 0;
    const kaomoji = canAttach && emotional && value.length >= 2 && value.length <= 50 &&
      (!chatId.startsWith("group:") || inner) && gap >= 4 && now - (lastTextKaomojiAt.get(chatId) || 0) >= 180_000;
    const explicitVoiceReq = /发(?:条|个|段)?语音|语音(?:说|聊|骂|夸|哄)|用语音|开口说话|听听你声音|想听你声音|想听你说话/.test(String(info?.userText || ""));
    if (voice && explicitVoiceReq) {
      return items.flatMap((item) => item === voice ? [voice] : normalized.has(item) ? [normalized.get(item)] : []);
    }
    const picked = chooseDecoration({ voice: voice ? 1 : 0,
      sticker: sticker ? 1 : autoSticker ? (emotional ? stickerOptions.highEmotionChance : stickerOptions.normalChance) : 0,
      kaomoji: kaomoji ? expressionChance(api.settings?.()?.textKaomojiChance) : 0,
    }, decorationChance(cfg), random());
    repliesSinceKm.set(chatId, gap + 1);
    if (picked === "voice") return items.flatMap((item) => item === voice ? [voice] : normalized.has(item) ? [normalized.get(item)] : []);
    if (picked === "sticker") {
      const item = sticker || { kind: "sticker", value: pickSmartSticker(chatId, value, emotional || "default") };
      if (item.value) {
        lastStickerAt.set(chatId, now);
        return [...plain, item];
      }
    }
    if (picked === "kaomoji") {
      const net = (chatId.startsWith("private:") || inner) && random() < 0.25;
      const suffix = net ? ({ shy: "////", excited: "～～" }[emotional] || "ｗｗｗ") : pickKaomoji(chatId, emotional);
      lastTextKaomojiAt.set(chatId, now);
      repliesSinceKm.set(chatId, 0);
      return [...plain.slice(0, -1), { ...tail, value: appendKaomoji(value, suffix) }];
    }
    return plain.length ? plain : [{ kind: "text", value: "嗯" }];
  }

  api.on('reply/items', (items, info) => {
    if (!Array.isArray(items) || !items.length) return items;
    const config = api.config?.();
    if (outboundModesEnabled(config) && (["guide", "serious"].includes(info?.outboundMode) ||
        wantsSpace(info?.userText) || correctsTurn(info?.userText))) {
      const plain = items.filter(item => !["voice", "sticker", "face", "poke"].includes(item.kind));
      const voices = items.filter(item => item.kind === "voice");
      if (!voices.length) return plain.length === items.length ? items : plain;
      return [...voiceAsText(plain, voices, info?.chatId), ...plain.filter(item => item.kind !== "text")];
    }
    if (config?.ext?.["kirino-chat"]?.decorationGateEnabled !== false) return gatedItems(items, info, config);
    const chatId = String(info?.chatId || '');
    const voiceItem = items.find((i) => i?.kind === 'voice');

    // Case 1: Voice reply -> respect kaomoji cooldown so higher voice weight never causes kaomoji spam
    if (voiceItem) {
      const nowV = clock();
      const elapsedV = nowV - (lastTextKaomojiAt.get(chatId) || 0);
      const gapV = repliesSinceKm.get(chatId) ?? 99;
      const allowKm = elapsedV >= 120_000 && gapV >= 2 && random() < 0.35;
      const emo = extractVoiceEmotion(voiceItem.value);
      const km = allowKm ? pickKaomoji(chatId, emo) : '';
      let handled = false;
      const next = items
        .filter((i) => i?.kind !== 'sticker')
        .map((it) => {
          if (!handled && it?.kind === 'text' && String(it.value || '').trim()) {
            handled = true;
            const rawV = plain(it.value).replace(TRAILING_EMOJI_RE, '').trim() || '嗯';
            if (allowKm) return { ...it, value: appendKaomoji(rawV, km) };
            // Strip excess LLM kaomoji on voice subtitles during cooldown
            return { ...it, value: rawV };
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
      return withoutDecorations(items.filter((it) => {
        if (it?.kind !== 'sticker') return true;
        if (stickerKept) return false;
        stickerKept = true;
        return true;
      }));
    }

    items = withoutDecorations(items);
    const textIdx = items.findLastIndex((i) => i?.kind === 'text' && String(i.value || '').trim().length >= 2);
    if (textIdx < 0) return items;
    const val = String(items[textIdx].value || '');
    if (/https?:\/\/|```/.test(val)) return items;

    const now = clock();
    const elapsed = now - (lastTextKaomojiAt.get(chatId) || 0);
    const gapTurns = repliesSinceKm.get(chatId) ?? 99;
    const turn = replyContext?.(info);
    const inner = ["L2", "L2_PARTNER", "L3"].includes(turn?.tier);
    const surfaceGroup = chatId.startsWith('group:') && !inner;

    // Case 2-Sticker: keep automatic stickers on short plain-text replies.
    const inferredEmo = inferTextEmotion(val, turn?.state || {});
    const stickerElapsed = now - (lastStickerAt.get(chatId) || 0);
    const cfg = api.config?.();
    const sticker = experience?.read().stickerReplies ?? stickerReplySettings(cfg);
    const stickerChance = inferredEmo ? sticker.highEmotionChance : sticker.normalChance;
    if (
      cfg?.stickers?.enabled !== false &&
      val.length <= 55 &&
      stickerElapsed >= sticker.cooldownSec * 1000 &&
      random() < stickerChance
    ) {
      const pickedSticker = pickSmartSticker(chatId, val, inferredEmo || 'default');
      if (pickedSticker) {
        lastStickerAt.set(chatId, now);
        repliesSinceKm.set(chatId, gapTurns + 1);
        return [...items, { kind: 'sticker', value: pickedSticker }];
      }
    }

    const chance = expressionChance(api.settings?.()?.textKaomojiChance);
    if (surfaceGroup || elapsed < 180_000 || gapTurns < 4 || val.length > 50 ||
        !inferredEmo || random() >= chance) {
      repliesSinceKm.set(chatId, gapTurns + 1);
      return items;
    }
    const net = (chatId.startsWith('private:') || inner) && random() < 0.25;
    const suffix = net ? ({ shy: '////', excited: '～～' }[inferredEmo] || 'ｗｗｗ') : pickKaomoji(chatId, inferredEmo);
    lastTextKaomojiAt.set(chatId, now);
    repliesSinceKm.set(chatId, 0);
    return items.map((item, index) => index === textIdx ? { ...item, value: appendKaomoji(item.value, suffix) } : item);
  });

  api.route('/expressions/status', () => ({
    ok: true,
    mode: 'kaomoji_or_sticker_exclusive',
    totalKaomoji: Object.values(bank).reduce((a, b) => a + b.length, 0),
    counts: Object.fromEntries(Object.entries(bank).map(([k, v]) => [k, v.length])),
    samples: Object.fromEntries(Object.keys(bank).map((k) => [k, pickKaomoji('status', k)])),
  }));
}
