// 仿 nonebot-plugin-bilichat + nonebot-plugin-resolver：
// 自动解析群聊/私聊里的 B站小程序 JSON 卡片、b23.tv 短链、BV号，把视频标题/UP主/数据/简介/热评喂给桐乃，并支持 `解析` 快捷卡片！

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
const BV_RE = /\b(BV[0-9A-Za-z]{10})\b/;
const AV_RE = /(?:bilibili\.com\/video\/|^\s*)av(\d{4,12})\b/i;
const B23_RE = /https?:\/\/b23\.tv\/[0-9A-Za-z_-]+/i;

let cachedBuvid3 = '';
let cachedBuvidAt = 0;

async function getBuvid3() {
  if (cachedBuvid3 && Date.now() - cachedBuvidAt < 6 * 3600_000) return cachedBuvid3;
  try {
    const r = await fetch('https://api.bilibili.com/x/frontend/finger/spi', {
      headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/' },
      signal: AbortSignal.timeout(5000),
    });
    if (r.ok) {
      const j = await r.json();
      if (j?.data?.b_3) {
        cachedBuvid3 = String(j.data.b_3);
        cachedBuvidAt = Date.now();
        return cachedBuvid3;
      }
    }
  } catch {}
  return cachedBuvid3;
}

function fmtNum(n) {
  const num = Number(n || 0);
  if (num >= 10000) return (num / 10000).toFixed(1).replace(/\.0$/, '') + '万';
  return String(num);
}

function fmtDur(sec) {
  const s = Math.max(0, Number(sec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function collectStrings(obj, out = []) {
  if (typeof obj === 'string') { out.push(obj); return out; }
  if (Array.isArray(obj)) { for (const x of obj) collectStrings(x, out); return out; }
  if (obj && typeof obj === 'object') {
    for (const v of Object.values(obj)) collectStrings(v, out);
  }
  return out;
}

export function extractBiliTarget(msg) {
  const texts = [String(msg?.text || ''), String(msg?.wakeText || '')];
  for (const seg of msg?.raw?.message || []) {
    if (seg?.type === 'json' && seg.data?.data) {
      const rawJson = String(seg.data.data);
      texts.push(rawJson);
      try {
        collectStrings(JSON.parse(rawJson), texts);
      } catch {}
    } else if (seg?.type === 'text' && seg.data?.text) {
      texts.push(String(seg.data.text));
    }
  }
  const joined = texts.join('\n').replace(/\\\//g, '/');
  const bv = joined.match(BV_RE);
  if (bv) return { kind: 'bvid', value: bv[1] };
  const b23 = joined.match(B23_RE);
  if (b23) return { kind: 'b23', value: b23[0] };
  const av = joined.match(AV_RE);
  if (av) return { kind: 'aid', value: av[1] };
  return null;
}

export async function fetchBiliVideo(target) {
  let bvid = '';
  let aid = '';
  if (typeof target === 'string') {
    const bv = target.match(BV_RE);
    const b23 = target.match(B23_RE);
    const av = target.match(AV_RE);
    if (bv) target = { kind: 'bvid', value: bv[1] };
    else if (b23) target = { kind: 'b23', value: b23[0] };
    else if (av) target = { kind: 'aid', value: av[1] };
    else return null;
  }

  if (target.kind === 'b23') {
    const r = await fetch(target.value, {
      headers: { 'User-Agent': UA },
      redirect: 'follow',
      signal: AbortSignal.timeout(8000),
    });
    const finalUrl = r.url || '';
    const bv = finalUrl.match(BV_RE);
    const av = finalUrl.match(AV_RE);
    if (bv) bvid = bv[1];
    else if (av) aid = av[1];
    else return null;
  } else if (target.kind === 'bvid') {
    bvid = target.value;
  } else if (target.kind === 'aid') {
    aid = target.value;
  }

  const query = bvid ? `bvid=${encodeURIComponent(bvid)}` : `aid=${encodeURIComponent(aid)}`;
  const buvid3 = await getBuvid3();
  let d = null;
  try {
    const headers = {
      'User-Agent': UA,
      Referer: 'https://www.bilibili.com/',
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': 'zh-CN,zh;q=0.9',
    };
    if (buvid3) headers.Cookie = `buvid3=${buvid3}`;
    const res = await fetch(`https://api.bilibili.com/x/web-interface/view?${query}`, {
      headers,
      signal: AbortSignal.timeout(8000),
    });
    const text = await res.text();
    if (res.ok && text.trim().startsWith('{')) {
      const json = JSON.parse(text);
      if (json?.code === 0 && json?.data) d = json.data;
    }
  } catch {}

  // Fallback: mobile video page HTML (m.bilibili.com rarely WAF-blocks)
  if (!d) {
    try {
      const pageUrl = bvid ? `https://m.bilibili.com/video/${bvid}` : `https://m.bilibili.com/video/av${aid}`;
      const pr = await fetch(pageUrl, {
        headers: { 'User-Agent': MOBILE_UA, 'Accept-Language': 'zh-CN,zh;q=0.9' },
        signal: AbortSignal.timeout(8000),
      });
      const html = await pr.text();
      const tm = html.match(/<title[^>]*>([^<]+)<\/title>/i);
      const dm = html.match(/<meta[^>]+name="description"[^>]+content="([^"]+)"/i);
      const pm = html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i);
      if (tm && !/出错啦/.test(tm[1])) {
        d = {
          bvid: bvid || '',
          aid: aid || 0,
          title: tm[1].replace(/_哔哩哔哩_bilibili$/i, '').trim(),
          owner: { name: 'B站UP主' },
          tname: 'B站视频',
          duration: 0,
          pic: pm?.[1] || '',
          desc: dm?.[1] || '',
          stat: {},
        };
      }
    } catch {}
  }

  if (!d) return null;

  // Try fetching top 3 hot comments gracefully
  const hotComments = [];
  try {
    const cr = await fetch(`https://api.bilibili.com/x/v2/reply?type=1&oid=${d.aid}&sort=2&ps=3`, {
      headers: { 'User-Agent': UA, Referer: `https://www.bilibili.com/video/${d.bvid}` },
      signal: AbortSignal.timeout(4000),
    });
    if (cr.ok) {
      const cj = await cr.json();
      for (const rep of (cj?.data?.replies || []).slice(0, 3)) {
        const msg = String(rep?.content?.message || '').replace(/\s+/g, ' ').trim();
        if (msg) hotComments.push(msg.slice(0, 60));
      }
    }
  } catch {}

  return {
    bvid: d.bvid,
    aid: d.aid,
    title: String(d.title || '').trim(),
    owner: String(d.owner?.name || '未知UP').trim(),
    tname: String(d.tname || '').trim(),
    duration: fmtDur(d.duration),
    pic: String(d.pic || '').replace(/^http:\/\//i, 'https://'),
    desc: String(d.desc || '').replace(/\s+/g, ' ').trim().slice(0, 180),
    stat: {
      view: fmtNum(d.stat?.view),
      like: fmtNum(d.stat?.like),
      coin: fmtNum(d.stat?.coin),
      favorite: fmtNum(d.stat?.favorite),
      danmaku: fmtNum(d.stat?.danmaku),
    },
    hotComments,
    url: `https://www.bilibili.com/video/${d.bvid}`,
  };
}

function formatCardText(v) {
  const lines = [
    `📺 ${v.title}`,
    `UP：${v.owner} ｜ 分区：${v.tname} ｜ 时长：${v.duration}`,
    `▶ ${v.stat.view}  👍 ${v.stat.like}  🪙 ${v.stat.coin}  ⭐ ${v.stat.favorite}`,
  ];
  if (v.desc && v.desc !== '-') lines.push(`简介：${v.desc.slice(0, 100)}`);
  lines.push(v.url);
  return lines.join('\n');
}

export function registerBiliParser(api) {
  const recentByChat = new Map(); // chatId -> { video, at }
  let parsedCount = 0;

  // Capture Bilibili links/JSON cards silently for LLM context + handle explicit `解析` command
  api.on('message', async (msg) => {
    const chatId = String(msg.chatId || '');
    if (!chatId) return false;
    const text = String(msg.text || msg.wakeText || '').trim();

    // Explicit command: `解析 <BV/链接>` or reply to a Bili card with `解析`
    const explicitMatch = text.match(/^[/／]?解析(?:\s+([\s\S]+))?$/i);
    if (explicitMatch) {
      let target = explicitMatch[1] ? extractBiliTarget({ text: explicitMatch[1] }) : null;
      if (!target && msg.replyId) {
        try {
          const q = await api.onebot('get_msg', { message_id: Number(msg.replyId) });
          target = extractBiliTarget({ raw: q?.data || q });
        } catch {}
      }
      let video = target ? await fetchBiliVideo(target).catch(() => null) : null;
      if (!video && recentByChat.has(chatId) && Date.now() - recentByChat.get(chatId).at < 10 * 60_000) {
        video = recentByChat.get(chatId).video;
      }
      if (!video) {
        await api.reply(msg, '没找到 B站视频链接 贴个 BV号/b23短链或者引用视频卡片再发解析');
        return true;
      }
      parsedCount++;
      const segs = [];
      if (video.pic) {
        try {
          const ir = await fetch(video.pic, { headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/' }, signal: AbortSignal.timeout(6000) });
          if (ir.ok) {
            const b64 = Buffer.from(await ir.arrayBuffer()).toString('base64');
            segs.push({ type: 'image', data: { file: 'base64://' + b64 } });
          }
        } catch {}
      }
      segs.push({ type: 'text', text: formatCardText(video) });
      await api.sendSegments(chatId, segs, 'bili-card');
      return true;
    }

    // Passive silent detection on any Bili link / QQ mini-app JSON card
    const target = extractBiliTarget(msg);
    if (target) {
      try {
        const video = await fetchBiliVideo(target);
        if (video) {
          parsedCount++;
          recentByChat.set(chatId, { video, at: Date.now() });
          api.log.info(`[bili-parser] 已静默解析 ${video.bvid} (${video.title.slice(0, 30)}) -> ${chatId}`);
        }
      } catch {}
    }
    return false;
  });

  // Inject freshly shared Bilibili video context into Kirino's prompt
  api.on('prompt', (content, info) => {
    if (!Array.isArray(content) || !info?.chat || info.chat.kind === 'system') return content;
    const chatId = String(info.chat.chatId || '');
    const entry = recentByChat.get(chatId);
    if (!entry || Date.now() - entry.at > 120_000) return content;
    const v = entry.video;
    const commentsStr = v.hotComments.length ? `｜高赞热评：${v.hotComments.join(' / ')}` : '';
    const note = `【本群刚分享的 B站视频情报（自然顺着内容吐槽或聊即可，不要像机器人念数据）】标题：《${v.title}》｜UP主：${v.owner}｜分区：${v.tname}｜播放：${v.stat.view} 点赞：${v.stat.like}｜简介：${v.desc || '无'}${commentsStr}`;
    return [{ type: 'text', text: note }, ...content];
  });
  // 群聊/私聊 B站卡片与 BV/b23 链接已通过 message+prompt 自动静默解析，不额外占用 LLM 工具位。

  api.route('/bili/test', async (req) => {
    const bvid = req?.query?.bvid || 'BV1GJ411x7h7';
    const v = await fetchBiliVideo(bvid);
    return { ok: Boolean(v), parsedCount, video: v ? { bvid: v.bvid, title: v.title, owner: v.owner, view: v.stat.view } : null };
  });

  return { fetchBiliVideo };
}
