// P1 合并转发聊天记录自动展开器 v1.1：
// 1. 兼容 Aurabot msg.forwards（纯字符串 id 数组）与原始 OneBot forward 段
// 2. 支持直接发送合并转发，也支持「引用（回复）历史合并转发 + @桐乃」即时展开
// 3. 自动提取转发内的文本摘要 + 最多 2 张图片直传视觉模型，让桐乃文字+图片全看清！

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36';

function extractTextAndImgs(content, imgsOut) {
  if (typeof content === 'string') {
    return content.replace(/\[CQ:image[^\]]*\]/g, '[图片]').replace(/\[CQ:[^\]]*\]/g, '').trim();
  }
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const s of content) {
    if (s?.type === 'text' && s.data?.text) parts.push(String(s.data.text));
    else if (s?.type === 'image') {
      parts.push(s.data?.summary || '[图片]');
      const u = s.data?.url || '';
      if (u && /^https?:\/\//i.test(u) && imgsOut.length < 2) imgsOut.push(u);
    } else if (s?.type === 'record') parts.push('[语音]');
    else if (s?.type === 'video') parts.push('[视频]');
    else if (s?.type === 'forward') parts.push('[嵌套转发]');
  }
  return parts.join('').replace(/\s+/g, ' ').trim();
}

import { gatewayExtensionsEnabled } from "./runtime.mjs";
export function flattenForwardNodes(nodes, out = [], imgsOut = [], depth = 0) {
  if (!Array.isArray(nodes) || depth > 2 || out.length >= 25) return { lines: out, images: imgsOut };
  for (const n of nodes) {
    if (out.length >= 25) break;
    const d = n?.data || n;
    const sender = String(d?.sender?.card || d?.sender?.nickname || d?.nickname || d?.name || '群友').slice(0, 14);
    const body = d?.message || d?.content || d?.raw_message || '';
    const txt = extractTextAndImgs(body, imgsOut);
    if (txt) out.push(`${sender}：${txt.slice(0, 90)}`);
    if (Array.isArray(d?.content) && d.content.some((x) => x?.type === 'node')) {
      flattenForwardNodes(d.content, out, imgsOut, depth + 1);
    }
  }
  return { lines: out, images: imgsOut };
}

async function fetchForwardNodes(api, resId, inlineContent) {
  if (Array.isArray(inlineContent) && inlineContent.length) return inlineContent;
  if (!resId || !gatewayExtensionsEnabled(api)) return null;
  for (const params of [{ id: resId }, { message_id: resId }]) {
    try {
      const r = await api.onebot('get_forward_msg', params, { timeoutMs: 7000 });
      const nodes = r?.messages || r?.data?.messages || r?.data?.message || (Array.isArray(r) ? r : null);
      if (Array.isArray(nodes) && nodes.length) return nodes;
    } catch {}
  }
  return null;
}

async function downloadImagePart(url) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(7000) });
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 200 || buf.length > 5 * 1024 * 1024) return null;
    const ct = String(r.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
    const mediaType = ct.startsWith('image/') ? ct : 'image/jpeg';
    return { type: 'image', data: buf.toString('base64'), mediaType, frames: 1 };
  } catch {
    return null;
  }
}

export function registerForwardReader(api) {
  const pending = new Map(); // chatId -> { summary, count, imageUrls, at }
  let unpackedCount = 0;

  async function tryUnpackFromSegments(chatId, forwardsArr, rawSegs) {
    let resId = '';
    let inlineContent = null;

    // 1) Check Aurabot's parsed msg.forwards (array of string IDs!)
    if (Array.isArray(forwardsArr) && forwardsArr.length) {
      const f0 = forwardsArr[0];
      resId = typeof f0 === 'string' ? f0 : String(f0?.data?.id || f0?.id || '');
    }

    // 2) Also inspect raw OneBot segments for inline content or id
    const rawFwd = (Array.isArray(rawSegs) ? rawSegs : []).find((s) => s?.type === 'forward');
    if (rawFwd) {
      if (!resId) resId = String(rawFwd.data?.id || rawFwd.data?.resid || rawFwd.data?.res_id || '');
      if (Array.isArray(rawFwd.data?.content) && rawFwd.data.content.length) {
        inlineContent = rawFwd.data.content;
      }
    }

    if (!resId && !inlineContent) return false;
    const nodes = await fetchForwardNodes(api, resId, inlineContent);
    if (!nodes) return false;

    const { lines, images } = flattenForwardNodes(nodes);
    if (!lines.length && !images.length) return false;

    const summary = lines.join('\n').slice(0, 1200);
    unpackedCount++;
    pending.set(chatId, { summary, count: lines.length, imageUrls: images, at: Date.now() });
    api.log.info(`[forward-reader] 展开合并转发 (${lines.length} 条, ${images.length} 图) -> ${chatId}`);
    return true;
  }

  api.on('message', async (msg) => {
    const chatId = String(msg?.chatId || '');
    if (!chatId) return false;

    // Case A: Direct forward message
    const hit = await tryUnpackFromSegments(chatId, msg.forwards, msg.raw?.message);
    if (hit) return false;

    // Case B: Quoted (replied-to) forward message!
    if (msg.replyId) {
      try {
        const q = await api.onebot('get_msg', { message_id: Number(msg.replyId) }, { timeoutMs: 5000 });
        const qSegs = q?.message || q?.data?.message || [];
        await tryUnpackFromSegments(chatId, [], qSegs);
      } catch {}
    }
    return false;
  });

  api.on('prompt', async (content, info) => {
    if (!Array.isArray(content) || !info?.chat || info.chat.kind === 'system') return content;
    const chatId = String(info.chat.chatId || '');
    const item = pending.get(chatId);
    if (!item || Date.now() - item.at > 180_000) return content;
    pending.delete(chatId);

    const extraParts = [
      {
        type: 'text',
        text: `【刚刚对方发来/引用了一条合并转发聊天记录（共 ${item.count} 条），已为你完整展开内容，自然吃瓜/吐槽即可，绝对不要说“没展开/看不到转发内容”】\n${item.summary}`,
      },
    ];
    const imgResults = await Promise.allSettled(
      (item.imageUrls || []).slice(0, 2).map((u) => downloadImagePart(u))
    );
    for (const res of imgResults) {
      if (res.status === 'fulfilled' && res.value) extraParts.push(res.value);
    }
    return [...extraParts, ...content];
  });

  api.route('/forward/status', () => ({ ok: true, unpackedCount }));
}
