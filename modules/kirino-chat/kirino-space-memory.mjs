// 桐乃小屋（Kirino Space）↔ QQBOT 双向记忆桥子模块
// 仅监听本机回环（127.0.0.1 / ::1 / ::ffff:127.0.0.1）+ 共享私有内网 Token（timingSafeEqual，失败即拒）。
// 严格隔离铁规：
// - 主人私聊记忆（private:owner、owner-memory.json）仅核验通过的 ownerQQ 本人可读/可写；
// - 非主人只能读写自己与桐乃的 private:<qq> 记录（及本人 user:<qq> 自述事实），绝不跨人串台、绝不外泄群聊第三方消息；
// - 双向防回声：qq-bridge 来源记忆绝不回写；幂等键 + 内容归一化双重去重；尊重冻结/退出控制。

import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { activeFact, memberScope, memoryMetadata, normalizedText, qqId, scopeType } from "./memory-scope.mjs";
import { beijingDay, safeMemoryText } from "./profile-learner.mjs";
import { strictProfileText } from "./profile-facts.mjs";

const BRIDGE_STATE_LIMIT = 2000;
const BRIDGE_KEY_TTL_MS = 90 * 86_400_000;
const DEFAULT_PULL_LIMIT = 8;
const MAX_PULL_LIMIT = 12;
const MAX_GISTS = 3;
const ALLOWED_KINDS = new Set(["taboo", "promise", "thread", "preference", "milestone", "fact", "joke", "role"]);

export function isLoopbackRemote(addr = "") {
  const clean = String(addr || "").trim().toLowerCase();
  return clean === "127.0.0.1" || clean === "::1" || clean === "::ffff:127.0.0.1";
}

export function resolveBridgeConfig(cfg = {}, env = process.env) {
  const ext = cfg?.ext?.["kirino-chat"] || {};
  const enabled = ext.kirinoSpaceEnabled !== false && ext.kirinoSpaceBridgeEnabled !== false;
  const token = String(ext.kirinoSpaceToken || env.KIRINO_BOT_TOKEN || "").trim();
  return { enabled, token, configured: enabled && token.length >= 8 };
}

export function verifyBridgeToken(provided, expected) {
  const a = String(provided || "").trim();
  const b = String(expected || "").trim();
  if (!a || !b || b.length < 8) return false;
  const hashA = createHash("sha256").update(a, "utf8").digest();
  const hashB = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(hashA, hashB);
}

export function checkBridgeAccess(req, cfg = {}, env = process.env) {
  const remote = req?.socket?.remoteAddress || req?.connection?.remoteAddress || "";
  if (!remote || !isLoopbackRemote(remote)) {
    return { ok: false, status: 403, error: "loopback_only" };
  }
  const bridgeCfg = resolveBridgeConfig(cfg, env);
  if (!bridgeCfg.configured) {
    return { ok: false, status: 503, error: "bridge_not_configured" };
  }
  const headerToken = req?.headers?.["x-bot-token"] ?? req?.headers?.["X-Bot-Token"] ?? "";
  if (!verifyBridgeToken(Array.isArray(headerToken) ? headerToken[0] : headerToken, bridgeCfg.token)) {
    return { ok: false, status: 401, error: "unauthorized" };
  }
  return { ok: true, status: 200 };
}

export function sanitizeBridgeItem(raw, nowMs = Date.now()) {
  if (!raw || typeof raw !== "object") return null;
  if (String(raw.source || "").toLowerCase() === "qq-bridge") return null;
  const kind = ALLOWED_KINDS.has(raw.kind) ? raw.kind : "fact";
  const maxLen = kind === "taboo" || kind === "promise" ? 42 : 64;
  const text = strictProfileText(raw.text, maxLen);
  if (!text) return null;
  const quote = raw.quote ? strictProfileText(raw.quote, 120) : "";
  const dueDate = kind === "promise" && typeof raw.dueDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.dueDate)
    ? raw.dueDate
    : null;
  const importance = Number.isFinite(Number(raw.importance))
    ? Math.max(0.1, Math.min(1, Number(raw.importance)))
    : kind === "taboo" ? 0.9 : kind === "promise" ? 0.85 : kind === "milestone" ? 0.75 : 0.6;
  const at = Number.isFinite(Number(raw.at)) ? Number(raw.at) : nowMs;
  return { kind, text, quote, dueDate, importance, at };
}

function readLedger(file) {
  if (!file || !existsSync(file)) return { seenKeys: {}, seenHashes: {} };
  try {
    const obj = JSON.parse(readFileSync(file, "utf8"));
    return {
      seenKeys: obj?.seenKeys && typeof obj.seenKeys === "object" ? obj.seenKeys : {},
      seenHashes: obj?.seenHashes && typeof obj.seenHashes === "object" ? obj.seenHashes : {},
    };
  } catch {
    return { seenKeys: {}, seenHashes: {} };
  }
}

function saveLedger(file, ledger, nowMs = Date.now()) {
  if (!file) return;
  const trim = (map) => {
    const alive = Object.entries(map)
      .filter(([, ts]) => Number.isFinite(ts) && nowMs - Number(ts) < BRIDGE_KEY_TTL_MS)
      .sort((a, b) => Number(b[1]) - Number(a[1]))
      .slice(0, BRIDGE_STATE_LIMIT);
    return Object.fromEntries(alive);
  };
  const next = {
    seenKeys: trim(ledger.seenKeys),
    seenHashes: trim(ledger.seenHashes),
  };
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(next) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
  return next;
}

function readOwnerMemorySafe(file) {
  if (!file || !existsSync(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"));
    return raw && typeof raw === "object" ? raw : null;
  } catch {
    return null;
  }
}

function itemContentHash(scope, kind, text) {
  return createHash("sha256").update(`${scope}|${kind}|${normalizedText(text)}`).digest("hex").slice(0, 24);
}

/**
 * 纯函数：按严格 QQ 号 + 作用域组装 QQ → 小屋记忆载荷
 * - ownerQQ：仅 private:owner + private:<ownerQQ> + owner 本人 user:<ownerQQ> 自述 + owner-memory 摘要
 * - 普通用户：仅 private:<qq> + 本人 user:<qq> 自述；绝不泄露主人记忆、他人私聊或任何群聊第三方消息
 */
export function buildBridgePullPayload({
  qq,
  ownerQQ,
  memoryItems = [],
  gists = [],
  store = null,
  ownerMemory = null,
  limit = DEFAULT_PULL_LIMIT,
  nowMs = Date.now(),
}) {
  const uid = qqId(qq);
  if (!uid || uid.length < 5 || uid.length > 15) {
    return { ok: false, error: "invalid_qq" };
  }
  const cleanOwner = qqId(ownerQQ);
  const isOwner = Boolean(cleanOwner && uid === cleanOwner);
  const privateChatId = `private:${uid}`;
  const targetScope = memberScope(privateChatId, uid, cleanOwner);
  const globalScope = `user:${uid}`;
  const maxItems = Math.max(1, Math.min(MAX_PULL_LIMIT, Number(limit) || DEFAULT_PULL_LIMIT));

  // Respect user freeze / opt-out controls
  const ctrl = store?.control?.(targetScope) || {};
  if (ctrl.frozenAt || ctrl.profileOptedOutAt) {
    return {
      ok: true,
      qq: uid,
      isOwner: false,
      scope: targetScope,
      items: [],
      recentSummary: [],
      skipped: "opted_out_or_frozen",
    };
  }
  const forgottenAt = Number(ctrl.forgottenAt || 0);
  const isBlocked = (text) => Boolean(store?.blockedText?.(targetScope, text));

  const seenNorm = new Set();
  const collected = [];

  const pushCandidate = (cand) => {
    const cleanText = safeMemoryText(cand.text, cand.kind === "taboo" || cand.kind === "promise" ? 42 : 64);
    if (!cleanText || isBlocked(cleanText)) return;
    const norm = normalizedText(cleanText);
    if (!norm || seenNorm.has(norm)) return;
    seenNorm.add(norm);
    collected.push({
      kind: ALLOWED_KINDS.has(cand.kind) ? cand.kind : "fact",
      text: cleanText,
      dueDate: typeof cand.dueDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(cand.dueDate) ? cand.dueDate : null,
      importance: Number.isFinite(Number(cand.importance)) ? Math.max(0.1, Math.min(1, Number(cand.importance))) : 0.6,
      lastSeenAt: Number.isFinite(Number(cand.lastSeenAt)) ? Number(cand.lastSeenAt) : 0,
      source: "qq-bridge",
    });
  };

  // 1) Scoped memory.sqlite items (strictly private:<uid> or owner private:owner or self-stated user:<uid>)
  for (const row of Array.isArray(memoryItems) ? memoryItems : []) {
    if (!row || typeof row !== "object") continue;
    // Skip items pushed from kirino-space to avoid echo back
    if (row.source === "kirino-space" || (Array.isArray(row.tags) && row.tags.includes("kirino-space"))) continue;
    const rowChat = String(row.chatId || "");
    if (rowChat.startsWith("group:")) continue; // Never leak group chat / third-party content

    const meta = memoryMetadata(row, cleanOwner);
    const sType = scopeType(meta.scope);
    if (!activeFact(row, meta, nowMs)) continue;
    if (Number(row.saidAt || row.at || 0) <= forgottenAt) continue;

    if (isOwner) {
      const ownerAllowed =
        (sType === "owner" && (!row.about || String(row.about) === cleanOwner)) ||
        (rowChat === privateChatId && (!row.about || String(row.about) === cleanOwner)) ||
        (meta.scope === globalScope && meta.source === "self-stated");
      if (!ownerAllowed) continue;
    } else {
      if (sType === "owner" || sType === "legacy" || sType === "group" || sType === "member") continue;
      if (cleanOwner && (String(row.about || "") === cleanOwner || rowChat === `private:${cleanOwner}`)) continue;
      const userAllowed =
        (meta.scope === targetScope && rowChat === privateChatId && (!row.about || String(row.about) === uid)) ||
        (meta.scope === globalScope && meta.source === "self-stated" && String(row.about || "") === uid);
      if (!userAllowed) continue;
    }

    pushCandidate({
      kind: meta.kind,
      text: row.text,
      dueDate: row.due || meta.due || null,
      importance: row.importance ?? 0.6,
      lastSeenAt: meta.lastSeenAt || Number(row.at || 0),
    });
  }

  // 2) Profile facts strictly from targetScope
  const profile = store?.entries?.(targetScope);
  if (profile) {
    for (const v of Array.isArray(profile.taboos) ? profile.taboos : []) {
      pushCandidate({ kind: "taboo", text: typeof v === "string" ? v : v?.text, importance: 0.95, lastSeenAt: profile.updatedAt });
    }
    for (const v of Array.isArray(profile.promises) ? profile.promises : []) {
      pushCandidate({ kind: "promise", text: v?.text, dueDate: v?.due || null, importance: 0.9, lastSeenAt: profile.updatedAt });
    }
    for (const v of Array.isArray(profile.likes) ? profile.likes : []) {
      pushCandidate({ kind: "preference", text: typeof v === "string" ? v : v?.text, importance: 0.72, lastSeenAt: profile.updatedAt });
    }
    for (const v of Array.isArray(profile.threads) ? profile.threads : []) {
      pushCandidate({ kind: "thread", text: v?.topic || v?.text, importance: 0.65, lastSeenAt: profile.updatedAt });
    }
    if (profile.role) {
      pushCandidate({ kind: "role", text: typeof profile.role === "string" ? profile.role : profile.role?.text, importance: 0.6, lastSeenAt: profile.updatedAt });
    }
  }

  // 3) Owner-only hand-book summary (never readable by non-owners)
  if (isOwner && ownerMemory && typeof ownerMemory === "object") {
    for (const m of Array.isArray(ownerMemory.milestones) ? ownerMemory.milestones.slice(-4) : []) {
      const label = typeof m === "string" ? m : m?.title || m?.text || "";
      if (label) pushCandidate({ kind: "milestone", text: label, importance: 0.8, lastSeenAt: Number(m?.at || 0) });
    }
    for (const c of Array.isArray(ownerMemory.concerns) ? ownerMemory.concerns.slice(-3) : []) {
      const label = typeof c === "string" ? c : c?.text || c?.topic || "";
      if (label) pushCandidate({ kind: "thread", text: label, importance: 0.7, lastSeenAt: Number(c?.at || 0) });
    }
  }

  // Prioritize taboo/promise, then importance + recency
  collected.sort((a, b) => {
    const pin = (k) => (k === "taboo" ? 2 : k === "promise" ? 1 : 0);
    const diff = pin(b.kind) - pin(a.kind);
    if (diff !== 0) return diff;
    return b.importance - a.importance || b.lastSeenAt - a.lastSeenAt;
  });

  // 4) Recent private-chat gists ONLY (strictly matching private:<uid>, never group gists)
  const recentSummary = [];
  const seenGist = new Set();
  const sortedGists = (Array.isArray(gists) ? gists : [])
    .filter((g) => {
      if (!g || typeof g !== "object") return false;
      const gChat = String(g.chatId || "");
      if (gChat !== privateChatId) return false;
      if (g.about && String(g.about) !== uid) return false;
      if (!isOwner && cleanOwner && String(g.about || "") === cleanOwner) return false;
      if (Number(g.saidAt || g.at || 0) <= forgottenAt) return false;
      return true;
    })
    .sort((a, b) => Number(b.at || b.saidAt || 0) - Number(a.at || a.saidAt || 0));

  for (const g of sortedGists) {
    const text = safeMemoryText(g.text, 64);
    if (!text || isBlocked(text)) continue;
    const norm = normalizedText(text);
    if (!norm || seenGist.has(norm)) continue;
    seenGist.add(norm);
    recentSummary.push({
      text,
      at: Number(g.at || g.saidAt || 0),
      day: beijingDay(Number(g.at || g.saidAt || nowMs)),
    });
    if (recentSummary.length >= MAX_GISTS) break;
  }

  return {
    ok: true,
    qq: uid,
    isOwner,
    scope: targetScope,
    items: collected.slice(0, maxItems),
    recentSummary,
  };
}

/**
 * 纯函数：安全脱敏、幂等去重并回写 小屋/桌宠 → QQ 记忆
 */
export function applyBridgePushPayload({
  payload = {},
  ownerQQ,
  memory,
  store = null,
  ledger,
  existingItems = [],
  nowMs = Date.now(),
}) {
  const uid = qqId(payload.qq);
  if (!uid || uid.length < 5 || uid.length > 15) {
    return { ok: false, status: 400, error: "invalid_qq", written: 0, skipped: 0, deduped: false };
  }
  const idempotencyKey = String(payload.idempotencyKey || "").trim();
  if (!idempotencyKey || idempotencyKey.length < 8 || idempotencyKey.length > 128) {
    return { ok: false, status: 400, error: "invalid_idempotency_key", written: 0, skipped: 0, deduped: false };
  }
  if (String(payload.source || "").toLowerCase() === "qq-bridge") {
    return { ok: true, status: 200, deduped: true, written: 0, skipped: 0, reason: "echo_blocked" };
  }

  const cleanOwner = qqId(ownerQQ);
  const isOwner = Boolean(cleanOwner && uid === cleanOwner);
  const targetChatId = `private:${uid}`;
  const targetScope = memberScope(targetChatId, uid, cleanOwner);

  // Respect user freeze / opt-out controls
  const ctrl = store?.control?.(targetScope) || {};
  if (ctrl.frozenAt || ctrl.profileOptedOutAt) {
    return { ok: true, status: 200, deduped: false, written: 0, skipped: 0, reason: "opted_out_or_frozen" };
  }

  const scopedIdempKey = `${uid}:${idempotencyKey}`;
  if (ledger.seenKeys[scopedIdempKey]) {
    return { ok: true, status: 200, deduped: true, written: 0, skipped: 0, reason: "idempotency_key_seen" };
  }

  const rawItems = Array.isArray(payload.items) ? payload.items.slice(0, 8) : [];
  if (!rawItems.length) {
    return { ok: true, status: 200, deduped: false, written: 0, skipped: 0, reason: "empty_items" };
  }

  // Index existing active private items for this user to avoid duplicate facts
  const existingNorm = new Set();
  for (const row of Array.isArray(existingItems) ? existingItems : []) {
    if (!row || typeof row !== "object") continue;
    if (String(row.chatId || "") !== targetChatId) continue;
    if (row.about && String(row.about) !== uid) continue;
    if (row.invalidAt) continue;
    existingNorm.add(`${row.kind || "fact"}|${normalizedText(row.text)}`);
  }

  let written = 0;
  let skipped = 0;
  for (const raw of rawItems) {
    const clean = sanitizeBridgeItem(raw, nowMs);
    if (!clean) {
      skipped += 1;
      continue;
    }
    if (store?.blockedText?.(targetScope, clean.text)) {
      skipped += 1;
      continue;
    }
    const contentHash = itemContentHash(targetScope, clean.kind, clean.text);
    const normKey = `${clean.kind}|${normalizedText(clean.text)}`;
    if (ledger.seenHashes[contentHash] || existingNorm.has(normKey)) {
      skipped += 1;
      continue;
    }
    if (memory?.add) {
      const result = memory.add({
        text: clean.text,
        about: uid,
        aboutName: isOwner ? "主人" : `群友(${uid.slice(-4)})`,
        importance: clean.importance,
        tags: ["kirino-space", clean.kind],
        source: "kirino-space",
        chatId: targetChatId,
        saidAt: clean.at,
        speaker: uid,
        status: "fact",
        scope: targetScope,
        kind: clean.kind,
        meta: { origin: "kirino-space", idempotencyKey: idempotencyKey.slice(0, 32) },
      });
      if (result && result.ok === false) {
        skipped += 1;
        continue;
      }
      written += 1;
      existingNorm.add(normKey);
      ledger.seenHashes[contentHash] = nowMs;
    } else {
      skipped += 1;
    }
  }

  ledger.seenKeys[scopedIdempKey] = nowMs;
  return { ok: true, status: 200, deduped: written === 0 && skipped > 0, written, skipped, scope: targetScope };
}

export function registerKirinoSpaceMemoryBridge(api, { store } = {}) {
  const ledgerFile = api.dataDir?.("kirino-space-bridge.json") || "";
  const ownerMemoryFile = api.dataDir?.("owner-memory.json") || "";
  const ledger = readLedger(ledgerFile);
  const stats = {
    pullCount: 0,
    pushCount: 0,
    dedupeCount: 0,
    writtenCount: 0,
    lastPullAt: null,
    lastPushAt: null,
    lastError: null,
  };

  function sendJson(res, status, body) {
    if (api.core?.http?.send) {
      api.core.http.send(res, status, body);
      return;
    }
    return body;
  }

  async function readJsonBody(req) {
    if (api.core?.http?.body) {
      return await api.core.http.body(req);
    }
    return req?.body || {};
  }

  api.route?.("/kirino-space/memory/pull", async (req, res) => {
    const cfg = api.config?.() || {};
    const access = checkBridgeAccess(req, cfg);
    if (!access.ok) {
      return sendJson(res, access.status, { ok: false, error: access.error });
    }
    if (req?.method && req.method !== "POST") {
      return sendJson(res, 405, { ok: false, error: "method_not_allowed" });
    }
    try {
      const body = await readJsonBody(req);
      const memory = api.use?.("memory");
      const scoped = memory?.scopedState?.() || {};
      const memoryItems = Array.isArray(scoped.items) ? scoped.items : (memory?.list?.("") || []);
      const gists = typeof memory?.gists === "function" ? memory.gists({}) : [];
      const qq = qqId(body?.qq);
      const ownerMemory = qq && qq === qqId(cfg.ownerQQ) ? readOwnerMemorySafe(ownerMemoryFile) : null;

      const payload = buildBridgePullPayload({
        qq,
        ownerQQ: cfg.ownerQQ,
        memoryItems,
        gists,
        store,
        ownerMemory,
        limit: body?.limit,
        nowMs: Date.now(),
      });
      if (!payload.ok) {
        return sendJson(res, 400, payload);
      }
      stats.pullCount += 1;
      stats.lastPullAt = Date.now();
      return sendJson(res, 200, payload);
    } catch (err) {
      stats.lastError = String(err?.code || err?.name || "pull_error");
      api.log?.warn?.(`[kirino-space-bridge] pull 异常: ${stats.lastError}`);
      return sendJson(res, 500, { ok: false, error: "pull_failed" });
    }
  });

  api.route?.("/kirino-space/memory/push", async (req, res) => {
    const cfg = api.config?.() || {};
    const access = checkBridgeAccess(req, cfg);
    if (!access.ok) {
      return sendJson(res, access.status, { ok: false, error: access.error });
    }
    if (req?.method && req.method !== "POST") {
      return sendJson(res, 405, { ok: false, error: "method_not_allowed" });
    }
    try {
      const body = await readJsonBody(req);
      const memory = api.use?.("memory");
      const scoped = memory?.scopedState?.() || {};
      const existingItems = Array.isArray(scoped.items) ? scoped.items : (memory?.list?.("") || []);
      const result = applyBridgePushPayload({
        payload: body,
        ownerQQ: cfg.ownerQQ,
        memory,
        store,
        ledger,
        existingItems,
        nowMs: Date.now(),
      });
      if (!result.ok) {
        return sendJson(res, result.status, result);
      }
      stats.pushCount += 1;
      stats.lastPushAt = Date.now();
      if (result.deduped) stats.dedupeCount += 1;
      stats.writtenCount += result.written || 0;
      if (result.written > 0 || result.reason !== "idempotency_key_seen") {
        const trimmed = saveLedger(ledgerFile, ledger, Date.now());
        if (trimmed) {
          ledger.seenKeys = trimmed.seenKeys;
          ledger.seenHashes = trimmed.seenHashes;
        }
      }
      return sendJson(res, 200, result);
    } catch (err) {
      stats.lastError = String(err?.code || err?.name || "push_error");
      api.log?.warn?.(`[kirino-space-bridge] push 异常: ${stats.lastError}`);
      return sendJson(res, 500, { ok: false, error: "push_failed" });
    }
  });

  api.route?.("/kirino-space/memory/status", (req, res) => {
    const remote = req?.socket?.remoteAddress || req?.connection?.remoteAddress || "";
    if (!remote || !isLoopbackRemote(remote)) {
      return sendJson(res, 403, { ok: false, error: "loopback_only" });
    }
    const cfg = api.config?.() || {};
    const bridgeCfg = resolveBridgeConfig(cfg);
    return sendJson(res, 200, {
      ok: true,
      enabled: bridgeCfg.enabled,
      configured: bridgeCfg.configured,
      ...stats,
      ledgerKeyCount: Object.keys(ledger.seenKeys).length,
      ledgerHashCount: Object.keys(ledger.seenHashes).length,
    });
  });
}
