// 桐乃「先发图、后补文字」跨消息视觉桥接 (0 额外工具、25秒内存窗口)
// 解决群友先发图片、几秒后再补一句「笑死 / 桐乃怎么看」时主模型看不到上一张图的问题！

const BRIDGE_TTL_MS = 25_000;
const MAX_IMG_BYTES = 4 * 1024 * 1024;

function extractImageUrls(msg) {
  const urls = [];
  const rawSegs = Array.isArray(msg?.raw?.message) ? msg.raw.message : [];
  for (const seg of rawSegs) {
    if (seg?.type === "image") {
      const u = String(seg.data?.url || seg.data?.file || "").trim();
      if (/^https?:\/\//i.test(u)) urls.push(u);
    }
  }
  if (!urls.length && Array.isArray(msg?.images)) {
    for (const im of msg.images) {
      const u = typeof im === "string" ? im : String(im?.url || im?.src || "");
      if (/^https?:\/\//i.test(u)) urls.push(u);
    }
  }
  return urls.slice(0, 2);
}

async function fetchImagePart(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) return null;
    const ct = String(res.headers.get("content-type") || "image/jpeg").split(";")[0].trim();
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 300 || buf.length > MAX_IMG_BYTES) return null;
    const mediaType = /^image\/(png|jpeg|jpg|webp|gif)$/i.test(ct)
      ? (ct === "image/jpg" ? "image/jpeg" : ct)
      : "image/jpeg";
    return { type: "image", data: buf.toString("base64"), mediaType };
  } catch {
    return null;
  }
}

export function registerImgBridge(api) {
  const recentImgByUser = new Map(); // `${chatId}:${uid}` -> { urls, parts, at }
  const stats = { cached: 0, bridged: 0 };

  // 1. Passively cache recent image URLs per (chatId, userId)
  api.on("message", (msg) => {
    if (!msg || !msg.chatId || !msg.userId) return false;
    const urls = extractImageUrls(msg);
    if (!urls.length) return false;
    const k = `${msg.chatId}:${msg.userId}`;
    recentImgByUser.set(k, { urls, parts: null, at: Date.now() });
    stats.cached++;
    if (recentImgByUser.size > 120) {
      const now = Date.now();
      for (const [key, v] of recentImgByUser) {
        if (now - v.at > BRIDGE_TTL_MS) recentImgByUser.delete(key);
      }
    }
    return false;
  });

  // 2. If same user follows up with text-only within 25s, bridge their just-sent image into prompt!
  api.on("prompt", async (content, info) => {
    if (!Array.isArray(content) || !info?.chat || info.chat.kind === "system" || !info.senderId) return content;
    const k = `${info.chat.chatId}:${info.senderId}`;
    const hasCurrentImage = content.some((c) => c?.type === "image");

    if (hasCurrentImage) {
      // Cache already-decoded image parts too in case user sends a follow-up text right after!
      const decoded = content.filter((c) => c?.type === "image" && typeof c.data === "string").slice(0, 2);
      if (decoded.length) {
        recentImgByUser.set(k, { urls: [], parts: decoded, at: Date.now() });
      }
      return content;
    }

    const entry = recentImgByUser.get(k);
    if (!entry) return content;
    recentImgByUser.delete(k);
    if (Date.now() - entry.at > BRIDGE_TTL_MS) return content;

    let imgParts = entry.parts;
    if (!imgParts || !imgParts.length) {
      const fetched = [];
      for (const u of entry.urls || []) {
        const p = await fetchImagePart(u);
        if (p) fetched.push(p);
      }
      imgParts = fetched;
    }
    if (!imgParts.length) return content;

    stats.bridged++;
    api.log.info(`[img-bridge] 跨消息视觉桥接 (${imgParts.length}图) -> ${k}`);
    return [
      { type: "text", text: "【刚发图片的衔接上下文】对方几秒前刚发了下面这张图，紧接着补发了本条文字，请结合图片一起自然回应：" },
      ...imgParts,
      ...content,
    ];
  });

  api.route("/img-bridge/status", () => ({
    ok: true,
    activeCached: recentImgByUser.size,
    ttlSec: BRIDGE_TTL_MS / 1000,
    ...stats,
  }));
}
