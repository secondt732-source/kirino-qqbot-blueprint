// 桐乃通用网页 / GitHub / 网易云音乐卡片静默读懂器 (0 额外 LLM 工具、严格防 SSRF)
// 群友发非 B 站/贴吧的公开网页、GitHub 仓库、音乐分享链接时，后台 3.5 秒自动抓取标题与摘要喂给主模型！

const URL_RE = /https?:\/\/[^\s<>"'\]）】》]+/i;
const SKIP_HOST_RE = /(?:^|\.)(?:bilibili\.com|b23\.tv|tieba\.baidu\.com|qpic\.cn|qlogo\.cn|gtimg\.com|multimedia\.nt\.qq\.com\.cn|localhost|local|internal)$/i;
const PRIVATE_IP_RE = /^(?:127\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.|169\.254\.|0\.|::1|fc|fd|fe80)/i;
const CACHE_TTL_MS = 120_000;
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36";

function isSafePublicUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const h = u.hostname.toLowerCase();
    if (!h || !h.includes(".") || SKIP_HOST_RE.test(h) || PRIVATE_IP_RE.test(h)) return false;
    if (/\.(?:jpg|jpeg|png|gif|webp|mp4|mp3|wav|zip|exe|apk|pdf)$/i.test(u.pathname)) return false;
    return true;
  } catch {
    return false;
  }
}

function decodeHtml(s) {
  return String(s || "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ").trim();
}

function extractUrlFromMsg(msg) {
  // 1. Check QQ JSON share card (NetEase Music / QQ Music / Web link cards)
  const segs = Array.isArray(msg?.raw?.message) ? msg.raw.message : [];
  for (const s of segs) {
    if (s?.type === "json" && s.data?.data) {
      try {
        const j = typeof s.data.data === "string" ? JSON.parse(s.data.data) : s.data.data;
        const m = j?.meta?.music || j?.meta?.news || j?.meta?.detail_1 || {};
        const title = String(m.title || j?.prompt || "").trim();
        const desc = String(m.desc || "").trim();
        const url = String(m.jumpUrl || m.qqdocurl || m.musicUrl || "").trim();
        if (title && !/bilibili|b23\.tv/i.test(url + title)) {
          return { cardSummary: `卡片标题：《${title.slice(0, 50)}》${desc ? `｜简介：${desc.slice(0, 70)}` : ""}${m.tag ? `｜来源：${m.tag}` : ""}`, url };
        }
      } catch {}
    }
  }
  // 2. Plain text URL
  const text = String(msg?.text || msg?.wakeText || "");
  const um = text.match(URL_RE);
  if (!um) return null;
  const url = um[0].replace(/[.,;!?，。！？）)]+$/, "");
  return isSafePublicUrl(url) ? { url } : null;
}

async function summarizePublicUrl(url) {
  try {
    const u = new URL(url);
    // Fast path 1: GitHub repository via public REST API
    const ghM = u.hostname.toLowerCase() === "github.com" && u.pathname.match(/^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/?$/);
    if (ghM) {
      const r = await fetch(`https://api.github.com/repos/${ghM[1]}/${ghM[2]}`, {
        headers: { "User-Agent": "KirinoBot", Accept: "application/vnd.github+json" },
        signal: AbortSignal.timeout(4000),
      });
      if (r.ok) {
        const d = await r.json();
        return `GitHub 开源项目：${d.full_name}（★${d.stargazers_count || 0}${d.language ? ` · ${d.language}` : ""}）｜简介：${String(d.description || "无简介").slice(0, 110)}`;
      }
    }

    // General public HTML metadata fetch (strict 3.5s timeout + max 220KB)
    const r = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml" },
      redirect: "follow",
      signal: AbortSignal.timeout(3500),
    });
    if (!r.ok) return "";
    const ct = String(r.headers.get("content-type") || "");
    if (!ct.includes("html") && !ct.includes("xml") && !ct.includes("text/plain")) return "";

    const reader = r.body?.getReader?.();
    let html = "";
    if (reader) {
      let bytes = 0;
      const dec = new TextDecoder("utf-8", { fatal: false });
      while (bytes < 180_000) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        html += dec.decode(value, { stream: true });
        if (html.includes("</head>") && bytes > 16_000) break;
      }
      try { reader.cancel(); } catch {}
    } else {
      html = (await r.text()).slice(0, 180_000);
    }

    const ogTitle = (html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
                     html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i))?.[1];
    const titleTag = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
    const ogDesc = (html.match(/<meta[^>]+(?:property=["']og:description["']|name=["']description["'])[^>]+content=["']([^"']+)["']/i) ||
                    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property=["']og:description["']|name=["']description["'])/i))?.[1];

    const title = decodeHtml(ogTitle || titleTag || "").slice(0, 70);
    const desc = decodeHtml(ogDesc || "").slice(0, 130);
    if (!title && !desc) return "";
    return `网页（${u.hostname}）：《${title || "无标题"}》${desc ? `｜摘要：${desc}` : ""}`;
  } catch {
    return "";
  }
}

export function registerLinkReader(api) {
  const recentByChat = new Map(); // chatId -> { summary, at }
  const stats = { parsed: 0, cards: 0 };

  api.on("message", async (msg) => {
    if (!msg || !msg.chatId) return false;
    const found = extractUrlFromMsg(msg);
    if (!found) return false;

    const chatId = String(msg.chatId);
    if (found.cardSummary) {
      recentByChat.set(chatId, { summary: found.cardSummary, at: Date.now() });
      stats.cards++;
      api.log.info(`[link-reader] 解析分享卡片 -> ${chatId}: ${found.cardSummary.slice(0, 45)}`);
      return false;
    }

    if (found.url) {
      summarizePublicUrl(found.url).then((summary) => {
        if (!summary) return;
        recentByChat.set(chatId, { summary, at: Date.now() });
        stats.parsed++;
        api.log.info(`[link-reader] 解析链接 -> ${chatId}: ${summary.slice(0, 50)}`);
      }).catch(() => {});
    }
    return false;
  });

  api.on("prompt", (content, info) => {
    if (!Array.isArray(content) || !info?.chat || info.chat.kind === "system") return content;
    const entry = recentByChat.get(String(info.chat.chatId || ""));
    if (!entry) return content;
    recentByChat.delete(String(info.chat.chatId || ""));
    if (Date.now() - entry.at > CACHE_TTL_MS) return content;
    return [
      { type: "text", text: `【群里刚分享的外部链接/卡片情报（已静默为你读懂，自然接话点评即可，别像机器人念元数据）】${entry.summary}` },
      ...content,
    ];
  });

  api.route("/link-reader/status", () => ({ ok: true, ...stats }));

  api.route("/link-reader/test", async () => {
    const s = await summarizePublicUrl("https://github.com/secondt732-source/kirino-qqbot-blueprint");
    return { ok: Boolean(s), sample: s };
  });
}
