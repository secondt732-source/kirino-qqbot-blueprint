import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { NextApiRequest } from "next";
import {
  BASE_EMOTION,
  beijingDay,
  beijingHour,
  buildL1Snapshot,
  buildL2EventSummary,
  createDefaultEmotion,
  EmotionState,
  getBeijingSlot,
  LIGHT_HALF_LIFE_MS,
  nextEmotionForInteract,
  normalizedText,
  resolveRelationshipTier,
} from "./kirinoPrompt";
import { makeBridgeIdempotencyKey, pushMemoryToQqAsync } from "./qqBridge";

// Node 22.5+ / 24 built-in SQLite (loaded dynamically so webpack doesn't try to bundle node:sqlite)
const sqliteMod = eval("require")("node:sqlite") as {
  DatabaseSync: new (filePath: string) => any;
};

const DATA_DIR = process.env.KIRINO_DATA_DIR || path.resolve(process.cwd(), "data");
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = path.join(DATA_DIR, "kirino-space.sqlite");

const globalForDb = globalThis as unknown as { __kirinoSpaceDb?: any };
export const db = globalForDb.__kirinoSpaceDb ?? new sqliteMod.DatabaseSync(DB_PATH);
globalForDb.__kirinoSpaceDb = db;

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS invite_codes (
    code TEXT PRIMARY KEY,
    qq TEXT NOT NULL,
    nickname TEXT NOT NULL DEFAULT '',
    group_id TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at INTEGER
  );

  CREATE INDEX IF NOT EXISTS idx_invite_qq ON invite_codes(qq);

  CREATE TABLE IF NOT EXISTS adoptions (
    qq TEXT PRIMARY KEY,
    nickname TEXT NOT NULL DEFAULT '',
    kirino_name TEXT NOT NULL DEFAULT '高坂桐乃',
    password_hash TEXT NOT NULL DEFAULT '',
    affection INTEGER NOT NULL DEFAULT 10,
    mood INTEGER NOT NULL DEFAULT 75,
    energy INTEGER NOT NULL DEFAULT 85,
    hunger INTEGER NOT NULL DEFAULT 80,
    coins INTEGER NOT NULL DEFAULT 180,
    closet_unlocked INTEGER NOT NULL DEFAULT 0,
    closet_open INTEGER NOT NULL DEFAULT 0,
    active_model_id TEXT NOT NULL DEFAULT 'kirino-vrm1-uniform',
    owned_items_json TEXT NOT NULL DEFAULT '[]',
    room_state_json TEXT NOT NULL DEFAULT '{}',
    last_checkin_date TEXT NOT NULL DEFAULT '',
    last_active_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    qq TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS events_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    qq TEXT NOT NULL,
    actor_qq TEXT NOT NULL,
    actor_name TEXT NOT NULL DEFAULT '',
    type TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_events_qq ON events_log(qq, id DESC);

  CREATE TABLE IF NOT EXISTS feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    qq TEXT NOT NULL,
    nickname TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL,
    content TEXT NOT NULL,
    outfit TEXT NOT NULL DEFAULT '',
    viewport TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_feedback_created ON feedback(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_feedback_qq ON feedback(qq, id DESC);

  CREATE TABLE IF NOT EXISTS kirino_emotion (
    qq TEXT PRIMARY KEY,
    tsun REAL NOT NULL DEFAULT 7,
    dere REAL NOT NULL DEFAULT 2,
    rival REAL NOT NULL DEFAULT 4,
    tail_left INTEGER NOT NULL DEFAULT 0,
    tail_until INTEGER NOT NULL DEFAULT 0,
    soft_until INTEGER NOT NULL DEFAULT 0,
    half_life_ms INTEGER NOT NULL DEFAULT 1800000,
    last_interaction_at INTEGER,
    idle_halved INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS kirino_prompt_cache (
    qq TEXT PRIMARY KEY,
    l1_text TEXT NOT NULL DEFAULT '',
    l2_text TEXT NOT NULL DEFAULT '',
    slot_bucket TEXT NOT NULL DEFAULT '',
    role_tag TEXT NOT NULL DEFAULT '',
    state_version INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS kirino_memories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    qq TEXT NOT NULL,
    scope TEXT NOT NULL,
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    quote TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'self-stated',
    confidence REAL NOT NULL DEFAULT 1.0,
    importance REAL NOT NULL DEFAULT 0.6,
    due_date TEXT,
    embedding_json TEXT,
    last_shown_at INTEGER NOT NULL DEFAULT 0,
    last_seen_at INTEGER NOT NULL,
    expires_at INTEGER,
    invalid_at INTEGER,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_kmem_qq_active ON kirino_memories(qq, invalid_at, kind);

  CREATE TABLE IF NOT EXISTS kirino_chat_turns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    qq TEXT NOT NULL,
    user_text TEXT NOT NULL,
    assistant_text TEXT NOT NULL,
    extracted_at INTEGER,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_kturns_qq ON kirino_chat_turns(qq, id DESC);
`);

// Safe forward-compatible migrations for existing cloud DBs
function ensureColumn(table: string, col: string, defSql: string) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c: any) => c.name);
  if (!cols.includes(col)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${defSql}`);
  }
}
ensureColumn("adoptions", "password_hash", "TEXT NOT NULL DEFAULT ''");
ensureColumn("adoptions", "hunger", "INTEGER NOT NULL DEFAULT 80");
ensureColumn("adoptions", "room_state_json", "TEXT NOT NULL DEFAULT '{}'");
ensureColumn("events_log", "meta_json", "TEXT NOT NULL DEFAULT '{}'");
ensureColumn("kirino_prompt_cache", "slot_bucket", "TEXT NOT NULL DEFAULT ''");
ensureColumn("kirino_prompt_cache", "role_tag", "TEXT NOT NULL DEFAULT ''");
// Only completed, acknowledged turns get receipts. No backfill of old chats or screen descriptions.
ensureColumn("kirino_chat_turns", "receipt", "TEXT");
db.exec("CREATE INDEX IF NOT EXISTS idx_kturn_receipt ON kirino_chat_turns(qq, receipt) WHERE receipt IS NOT NULL");

export const CLOSET_UNLOCK_AFFECTION = 30;

export const OUTFIT_CATALOG = [
  {
    id: "uniform",
    name: "夏季水手校服",
    desc: "清爽百褶裙配水手领结，桐乃最常穿的日常校服。",
    vrmUrl: "/vrm/kirino_uniform.vrm",
    thumbUrl: "/vrm/thumb-kirino_uniform.vrm.jpg",
    lockedByCloset: false,
  },
  {
    id: "casual",
    name: "时尚墨镜私服",
    desc: "天蓝针织背心、头顶墨镜与过膝靴，杂志模特出街穿搭。",
    vrmUrl: "/vrm/kirino_casual.vrm",
    thumbUrl: "/vrm/thumb-kirino_casual.vrm.jpg",
    lockedByCloset: false,
  },
  {
    id: "maid",
    name: "精品女仆装",
    desc: "经典黑白荷叶边女仆装与蕾丝发箍，杂志拍摄限定款。",
    vrmUrl: "/vrm/kirino_maid.vrm",
    thumbUrl: "/vrm/thumb-kirino_maid.vrm.jpg",
    lockedByCloset: false,
  },
] as const;

export const OUTFIT_LABELS: Record<string, string> = {
  uniform: "夏季水手校服",
  casual: "时尚墨镜私服",
  maid: "精品女仆装",
};

export const OUTFIT_REPLIES: Record<string, string[]> = {
  uniform: [
    "换回清爽的夏季水手校服！领结和百褶裙都熨得平平整整，这才是最自在的日常搭配啦～",
    "哼，校服才是我的本体！整理好水手领，模特的气场立刻回来了！",
  ],
  casual: [
    "时尚私服登场！天蓝针织背心、头顶墨镜配过膝靴，怎么样，杂志模特的私服品味没得挑吧？",
    "这套墨镜私服可是我私下最爱的出街搭配……哼，便宜你先饱眼福啦！",
  ],
  maid: [
    "呜哇……！这、这套荷叶边女仆装居然被你挑出来了！发箍和围裙都系好了……只、只准你看这一小会儿，不许截图发群里啦！",
    "欢迎回来……咳！才、才不是特意穿女仆装伺候你呢，只是杂志拍摄剩下的服装顺手试穿一下，笨蛋！",
  ],
};

export const GIFT_CATALOG = [
  { id: "flowers", label: "桌边粉玫瑰花瓶" },
  { id: "meruru_fig", label: "梅露露限定小手办" },
  { id: "star_pillow", label: "床头星星抱枕" },
  { id: "game_box", label: "初回限定收藏盒" },
] as const;

export const BADGE_CATALOG = [
  { id: "first_adopt", icon: "🏠", name: "初次领养", desc: "拥有属于自己的桐乃小屋", hint: "用邀请码解锁桐乃小屋" },
  { id: "daily_checkin", icon: "📅", name: "每日报到", desc: "完成每日签到打卡", hint: "点击「每日签到」" },
  { id: "sweet_tooth", icon: "🍰", name: "甜点投喂官", desc: "成功投喂限定甜点", hint: "投喂一次限定甜点" },
  { id: "fashionista", icon: "👗", name: "衣柜换装师", desc: "给桐乃换过新衣服", hint: "在换装面板换一套穿搭" },
  { id: "secret_keeper", icon: "🔐", name: "隐藏柜守护者", desc: "亲近度达标解锁隐藏柜", hint: "亲近度达到 30 解锁隐藏柜" },
  { id: "gift_giver", icon: "🎁", name: "周边收藏家", desc: "送出实体限定礼物摆进房间", hint: "送出一次限定周边" },
  { id: "chat_buddy", icon: "💬", name: "傲娇听众", desc: "和桐乃认真聊过天", hint: "和桐乃聊一句天" },
  { id: "photographer", icon: "📸", name: "杂志摄影师", desc: "给桐乃拍过一次拍立得纪念照", hint: "按一次「📸 拍照」" },
] as const;

const BADGE_BY_ID = Object.fromEntries(BADGE_CATALOG.map((b) => [b.id, b]));
const GIFT_IDS = new Set<string>(GIFT_CATALOG.map((g) => g.id));

export const FEED_OPTIONS = [
  { itemName: "草莓布丁", reply: "草莓布丁！算你有点眼光嘛，虽然模特要控糖……但今天破例吃一口！" },
  { itemName: "限定款马卡龙", reply: "哇，是限定款马卡龙！我收进桌上的零食盒里慢慢吃，哼！" },
  { itemName: "焦糖奶油蛋糕", reply: "好吃！……咳，我是说味道还算及格啦，下次继续保持！" },
] as const;

const ALLOWED_FEED_NAMES = new Set<string>([
  "草莓布丁",
  "限定款马卡龙",
  "焦糖奶油蛋糕",
  "布丁",
  "马卡龙",
  "蛋糕",
  "奶茶",
  "泡芙",
  "草莓蛋糕",
]);

export interface RoomState {
  lampOn: boolean;
  curtainOpen: boolean;
  tvOn: boolean;
  gifts: string[];
  outfit: "uniform" | "casual" | "maid";
  badges: string[];
}

export function isDemoBotEnabled(): boolean {
  if (process.env.KIRINO_DEMO_BOT === "0" || process.env.DEMO_BOT_BUTTON === "0") return false;
  if (process.env.KIRINO_DEMO_BOT === "1" || process.env.DEMO_BOT_BUTTON === "1") return true;
  return process.env.NODE_ENV !== "production";
}

export function isAdminQq(qq: string | null): boolean {
  if (!qq) return false;
  const raw = process.env.KIRINO_ADMIN_QQ || "";
  if (!raw.trim()) return false;
  const set = new Set(raw.split(",").map((s) => s.trim()).filter(Boolean));
  return set.has(qq);
}

export function parseRoomState(raw: string | null | undefined): RoomState {
  const defaults: RoomState = {
    lampOn: true,
    curtainOpen: true,
    tvOn: true,
    gifts: [],
    outfit: "uniform",
    badges: [],
  };
  try {
    const parsed = JSON.parse(raw || "{}");
    const outfit = ["uniform", "casual", "maid"].includes(parsed.outfit)
      ? parsed.outfit
      : "uniform";
    return {
      lampOn: parsed.lampOn !== undefined ? Boolean(parsed.lampOn) : defaults.lampOn,
      curtainOpen: parsed.curtainOpen !== undefined ? Boolean(parsed.curtainOpen) : defaults.curtainOpen,
      tvOn: parsed.tvOn !== undefined ? Boolean(parsed.tvOn) : defaults.tvOn,
      gifts: Array.isArray(parsed.gifts) ? parsed.gifts : [],
      outfit,
      badges: Array.isArray(parsed.badges) ? parsed.badges : [],
    };
  } catch {
    return defaults;
  }
}

export function getTodayBeijing(): string {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}

export function beijingHourNow(): number {
  return new Date(Date.now() + 8 * 3600 * 1000).getUTCHours();
}

function pick<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

export function randomCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let body = "";
  const bytes = crypto.randomBytes(6);
  for (let i = 0; i < 6; i++) {
    body += alphabet[bytes[i] % alphabet.length];
  }
  return `KRN-${body.slice(0, 3)}${body.slice(3)}`;
}

export function parseCookies(req: NextApiRequest): Record<string, string> {
  const header = req.headers.cookie || "";
  const out: Record<string, string> = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}

export function getAuthToken(req: NextApiRequest): string {
  const auth = req.headers.authorization || "";
  if (auth.startsWith("Bearer ")) return auth.slice(7).trim();
  const cookies = parseCookies(req);
  return cookies.kirino_token || "";
}

/**
 * 聊天路由专用会话校验：优先读取 HttpOnly Cookie（避免前端 openAiChat 默认发送的
 * `Authorization: Bearer server-managed` 盖住真实登录态），同时兼容自动化测试的 Bearer token。
 */
export function getRequestSessionQq(req: NextApiRequest): string | null {
  return getChatSession(req)?.qq ?? null;
}

export function getChatSession(req: NextApiRequest) {
  // A delayed BYOK reply must not be synced into a different session after account switching.
  const session = (qq: string, token: string) => ({
    qq,
    scope: crypto.createHash("sha256").update("kirino-dialogue:" + token).digest("hex"),
  });
  const cookies = parseCookies(req);
  if (cookies.kirino_token) {
    const fromCookie = getSessionQq(cookies.kirino_token);
    if (fromCookie) return session(fromCookie, cookies.kirino_token);
  }
  const auth = req.headers.authorization || "";
  if (auth.startsWith("Bearer ")) {
    const bearer = auth.slice(7).trim();
    if (bearer && bearer !== "server-managed") {
      const fromBearer = getSessionQq(bearer);
      if (fromBearer) return session(fromBearer, bearer);
    }
  }
  return null;
}

export function createInviteCode({
  qq,
  nickname = "",
  groupId = "",
  ttlMinutes = 30,
}: {
  qq: string;
  nickname?: string;
  groupId?: string;
  ttlMinutes?: number;
}) {
  const cleanQq = String(qq || "").trim();
  if (!/^\d{5,15}$/.test(cleanQq)) {
    throw new Error("QQ 号格式不正确（需要 5-15 位数字）");
  }
  const now = Date.now();
  const expiresAt = now + ttlMinutes * 60 * 1000;
  let code = randomCode();
  for (let i = 0; i < 5; i++) {
    const exists = db.prepare("SELECT 1 FROM invite_codes WHERE code = ?").get(code);
    if (!exists) break;
    code = randomCode();
  }
  db.prepare(`
    INSERT INTO invite_codes (code, qq, nickname, group_id, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(code, cleanQq, String(nickname || "").slice(0, 32), String(groupId || "").slice(0, 32), now, expiresAt);

  const existingAdoption = db.prepare("SELECT qq, password_hash FROM adoptions WHERE qq = ?").get(cleanQq);
  const alreadyAdopted = Boolean(existingAdoption);
  const hasPassword = Boolean(existingAdoption?.password_hash);
  return { code, qq: cleanQq, expiresAt, alreadyAdopted, hasPassword };
}

export function addEvent(
  qq: string,
  actorQq: string,
  actorName: string,
  type: string,
  text: string,
  meta: Record<string, any> = {}
) {
  let metaJson = "{}";
  try {
    metaJson = JSON.stringify(meta || {});
  } catch {
    metaJson = "{}";
  }
  db.prepare(`
    INSERT INTO events_log (qq, actor_qq, actor_name, type, text, meta_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(qq, actorQq, actorName || "", type, text, metaJson, Date.now());
}

export function getRecentEvents(qq: string, limit = 15) {
  return db
    .prepare(`
      SELECT id, actor_qq, actor_name, type, text, created_at
      FROM events_log WHERE qq = ? ORDER BY id DESC LIMIT ?
    `)
    .all(qq, limit);
}

export function getRecentNonChatEventsWithMeta(qq: string, limit = 12) {
  return db
    .prepare(`
      SELECT id, type, text, meta_json, created_at
      FROM events_log WHERE qq = ? AND type != 'chat' ORDER BY id DESC LIMIT ?
    `)
    .all(qq, limit);
}

export function getEmotionRow(qq: string): EmotionState | null {
  const row = db.prepare("SELECT * FROM kirino_emotion WHERE qq = ?").get(qq);
  if (!row) return null;
  return {
    tsun: Number(row.tsun ?? BASE_EMOTION.tsun),
    dere: Number(row.dere ?? BASE_EMOTION.dere),
    rival: Number(row.rival ?? BASE_EMOTION.rival),
    tailLeft: Number(row.tail_left ?? 0),
    tailUntil: Number(row.tail_until ?? 0),
    softUntil: Number(row.soft_until ?? 0),
    halfLifeMs: Number(row.half_life_ms ?? LIGHT_HALF_LIFE_MS),
    lastInteractionAt: row.last_interaction_at != null ? Number(row.last_interaction_at) : null,
    idleHalved: Boolean(row.idle_halved),
    updatedAt: Number(row.updated_at ?? Date.now()),
  };
}

export function saveEmotionRow(qq: string, state: EmotionState) {
  db.prepare(`
    INSERT INTO kirino_emotion (
      qq, tsun, dere, rival, tail_left, tail_until, soft_until, half_life_ms,
      last_interaction_at, idle_halved, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(qq) DO UPDATE SET
      tsun = excluded.tsun,
      dere = excluded.dere,
      rival = excluded.rival,
      tail_left = excluded.tail_left,
      tail_until = excluded.tail_until,
      soft_until = excluded.soft_until,
      half_life_ms = excluded.half_life_ms,
      last_interaction_at = excluded.last_interaction_at,
      idle_halved = excluded.idle_halved,
      updated_at = excluded.updated_at
  `).run(
    qq,
    state.tsun,
    state.dere,
    state.rival,
    state.tailLeft,
    state.tailUntil,
    state.softUntil,
    state.halfLifeMs,
    state.lastInteractionAt,
    state.idleHalved ? 1 : 0,
    state.updatedAt
  );
}

function slotBucketAt(nowMs: number): string {
  return `dialogue2:${beijingDay(nowMs)}:${getBeijingSlot(beijingHour(nowMs)).id}`;
}

export function refreshPromptCache(qq: string, providedRow?: any, nowMs = Date.now()) {
  const row = providedRow ?? db.prepare("SELECT * FROM adoptions WHERE qq = ?").get(qq);
  if (!row) return null;
  const isAdmin = isAdminQq(qq);
  const roomState = parseRoomState(row.room_state_json);
  const emotion = getEmotionRow(qq) ?? createDefaultEmotion(nowMs);
  const l1Text = buildL1Snapshot(
    {
      qq: String(row.qq),
      affection: Number(row.affection ?? 10),
      mood: Number(row.mood ?? 75),
      energy: Number(row.energy ?? 85),
      hunger: Number(row.hunger ?? 80),
      coins: Number(row.coins ?? 180),
      closetUnlocked: Boolean(row.closet_unlocked),
      closetOpen: Boolean(row.closet_unlocked) && Boolean(row.closet_open),
      roomState,
    },
    emotion,
    isAdmin,
    nowMs
  );
  // Only fresh events can be phrased as “刚才”. Older milestones live in long-term memory.
  const recentRows = getRecentNonChatEventsWithMeta(qq, 12)
    .filter((event: any) => nowMs - event.created_at < 30 * 60_000);
  const l2Text = buildL2EventSummary(
    recentRows.map((ev: any) => ({
      type: String(ev.type || ""),
      text: String(ev.text || ""),
      metaJson: ev.meta_json ? String(ev.meta_json) : "{}",
      createdAt: Number(ev.created_at || 0),
    })),
    5
  );
  const slotBucket = slotBucketAt(nowMs);
  const roleTag = resolveRelationshipTier(Number(row.affection ?? 10), isAdmin).id;

  db.prepare(`
    INSERT INTO kirino_prompt_cache (qq, l1_text, l2_text, slot_bucket, role_tag, state_version, updated_at)
    VALUES (?, ?, ?, ?, ?, 1, ?)
    ON CONFLICT(qq) DO UPDATE SET
      l1_text = excluded.l1_text,
      l2_text = excluded.l2_text,
      slot_bucket = excluded.slot_bucket,
      role_tag = excluded.role_tag,
      state_version = kirino_prompt_cache.state_version + 1,
      updated_at = excluded.updated_at
  `).run(qq, l1Text, l2Text, slotBucket, roleTag, nowMs);

  return { l1Text, l2Text, slotBucket, roleTag, updatedAt: nowMs };
}

export function getOrRefreshPromptCache(qq: string, nowMs = Date.now()) {
  const row = getAdoption(qq, nowMs);
  if (!row) return null;
  const cached = db.prepare("SELECT * FROM kirino_prompt_cache WHERE qq = ?").get(qq);
  const expectedBucket = slotBucketAt(nowMs);
  const expectedRole = resolveRelationshipTier(Number(row.affection ?? 10), isAdminQq(qq)).id;
  if (
    cached &&
    cached.l1_text &&
    cached.slot_bucket === expectedBucket &&
    nowMs - cached.updated_at < 5 * 60_000 &&
    cached.role_tag === expectedRole
  ) {
    return {
      l1Text: String(cached.l1_text),
      l2Text: String(cached.l2_text || ""),
      slotBucket: String(cached.slot_bucket),
      roleTag: String(cached.role_tag),
      updatedAt: Number(cached.updated_at || nowMs),
    };
  }
  return refreshPromptCache(qq, row, nowMs);
}

function recordMilestoneMemory(qq: string, text: string, nowMs = Date.now()) {
  try {
    const scope = `space:${qq}`;
    const norm = normalizedText(text);
    const existing = db
      .prepare("SELECT id, text FROM kirino_memories WHERE qq = ? AND scope = ? AND kind = 'milestone' AND invalid_at IS NULL")
      .all(qq, scope);
    if (existing.some((r: any) => normalizedText(r.text) === norm)) return;
    db.prepare(`
      INSERT INTO kirino_memories (qq, scope, kind, text, quote, source, confidence, importance, last_shown_at, last_seen_at, created_at)
      VALUES (?, ?, 'milestone', ?, '', 'observed', 1.0, 0.85, 0, ?, ?)
    `).run(qq, scope, text, nowMs, nowMs);
  } catch {
    // 里程碑记忆写入失败不影响主流程
  }
}

export function listPlaza(limit = 30) {
  return db
    .prepare(`
      SELECT qq, nickname, kirino_name, affection, mood, closet_unlocked, active_model_id, room_state_json, last_active_at
      FROM adoptions ORDER BY affection DESC, last_active_at DESC LIMIT ?
    `)
    .all(limit);
}

const authFailMap = new Map<string, { count: number; resetAt: number }>();
const AUTH_RATE_WINDOW_MS = 10 * 60 * 1000;
const AUTH_RATE_MAX_FAILS = 8;

function checkAuthRateLimit(key: string): string | null {
  const now = Date.now();
  const rec = authFailMap.get(key);
  if (!rec) return null;
  if (now > rec.resetAt) {
    authFailMap.delete(key);
    return null;
  }
  if (rec.count >= AUTH_RATE_MAX_FAILS) {
    const mins = Math.max(1, Math.ceil((rec.resetAt - now) / 60000));
    return `尝试次数过多，请 ${mins} 分钟后再试（忘记密码可在群里 @桐乃 领养桐乃 获取一次性邀请码重置）`;
  }
  return null;
}

function recordAuthFail(key: string) {
  const now = Date.now();
  const rec = authFailMap.get(key);
  if (!rec || now > rec.resetAt) {
    authFailMap.set(key, { count: 1, resetAt: now + AUTH_RATE_WINDOW_MS });
  } else {
    rec.count += 1;
  }
}

function clearAuthFail(key: string) {
  authFailMap.delete(key);
}

export function validatePassword(password: string): string | null {
  if (typeof password !== "string" || password.length < 6 || password.length > 32) {
    return "密码长度需要 6～32 位（请设置本站专用密码，切勿使用真实 QQ 密码）";
  }
  if (!password.trim()) {
    return "密码不能全是空格哦";
  }
  return null;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  if (!stored || !password) return false;
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const actual = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHex, "hex");
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function consumeInviteCode({ qq, code }: { qq: string; code: string }) {
  const cleanQq = String(qq || "").trim();
  const cleanCode = String(code || "").trim().toUpperCase();
  if (!/^\d{5,15}$/.test(cleanQq)) {
    return { ok: false as const, error: "请输入正确的 QQ 号（5-15 位数字）" };
  }
  if (!cleanCode) {
    return { ok: false as const, error: "请输入一次性注册邀请码（在群里 @桐乃 领养桐乃 获取）" };
  }
  const row = db.prepare("SELECT * FROM invite_codes WHERE code = ?").get(cleanCode);
  if (!row) {
    return { ok: false as const, error: "邀请码无效，请在群里 @桐乃 领养桐乃 重新获取" };
  }
  if (row.qq !== cleanQq) {
    return { ok: false as const, error: "这个邀请码不是绑定给这个 QQ 号的哦，别想抢别人的钥匙！" };
  }
  if (row.used_at) {
    return { ok: false as const, error: "这个一次性邀请码已经用过了，如需重置密码请在群里重新 @桐乃 领养桐乃" };
  }
  const now = Date.now();
  if (now > row.expires_at) {
    return { ok: false as const, error: "邀请码已过期（30 分钟有效），请在群里重新 @桐乃 领养桐乃" };
  }
  return { ok: true as const, row, cleanQq, cleanCode, now };
}

export function registerWithInvite({
  qq,
  password,
  code,
}: {
  qq: string;
  password: string;
  code: string;
}) {
  const cleanQq = String(qq || "").trim();
  if (!/^\d{5,15}$/.test(cleanQq)) {
    return { ok: false as const, error: "请输入正确的 QQ 号（5-15 位数字）" };
  }
  const pwdErr = validatePassword(password);
  if (pwdErr) return { ok: false as const, error: pwdErr };

  const existing = db.prepare("SELECT * FROM adoptions WHERE qq = ?").get(cleanQq);
  if (existing && existing.password_hash) {
    return {
      ok: false as const,
      error: "这个 QQ 号已经注册过啦！请切到「密码登录」直接进屋；忘记密码请点「用邀请码重置密码」。",
      alreadyRegistered: true,
    };
  }

  const check = consumeInviteCode({ qq: cleanQq, code });
  if (!check.ok) return check;
  const { row, cleanCode, now } = check;

  const passwordHash = hashPassword(password);
  db.prepare("UPDATE invite_codes SET used_at = ? WHERE code = ?").run(now, cleanCode);

  let adoption = existing;
  let isNew = false;
  if (!adoption) {
    isNew = true;
    const nick = row.nickname || `群友${cleanQq.slice(-4)}`;
    db.prepare(`
      INSERT INTO adoptions (qq, nickname, password_hash, last_active_at, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(cleanQq, nick, passwordHash, now, now);
    addEvent(cleanQq, cleanQq, nick, "adopt", "哼，勉为其难让你进我的房间吧，别乱翻我的书架！");
    adoption = db.prepare("SELECT * FROM adoptions WHERE qq = ?").get(cleanQq);
  } else {
    const nick = row.nickname || adoption.nickname || `群友${cleanQq.slice(-4)}`;
    db.prepare("UPDATE adoptions SET nickname = ?, password_hash = ?, last_active_at = ? WHERE qq = ?")
      .run(nick, passwordHash, now, cleanQq);
    addEvent(cleanQq, cleanQq, nick, "security", "完成了小屋账号密码设置（原养成存档已完整保留）");
    adoption = db.prepare("SELECT * FROM adoptions WHERE qq = ?").get(cleanQq);
  }

  clearAuthFail(`login:${cleanQq}`);
  refreshPromptCache(cleanQq, adoption, now);
  const token = crypto.randomBytes(24).toString("hex");
  db.prepare("INSERT INTO sessions (token, qq, created_at, last_seen_at) VALUES (?, ?, ?, ?)")
    .run(token, cleanQq, now, now);

  return { ok: true as const, token, isNew, adoption };
}

export function loginWithPassword({ qq, password }: { qq: string; password: string }) {
  const cleanQq = String(qq || "").trim();
  if (!/^\d{5,15}$/.test(cleanQq)) {
    return { ok: false as const, error: "请输入正确的 QQ 号（5-15 位数字）" };
  }
  if (!password) {
    return { ok: false as const, error: "请输入你设置的本站密码" };
  }

  const rateKey = `login:${cleanQq}`;
  const rateErr = checkAuthRateLimit(rateKey);
  if (rateErr) return { ok: false as const, error: rateErr };

  const row = db.prepare("SELECT * FROM adoptions WHERE qq = ?").get(cleanQq);
  if (!row) {
    recordAuthFail(rateKey);
    return {
      ok: false as const,
      error: "这个 QQ 号还没注册哦！请先切到「邀请码注册」，用群里 @桐乃 领养桐乃 获取的一次性邀请码完成注册。",
    };
  }
  if (!row.password_hash) {
    return {
      ok: false as const,
      error: "你的旧版小屋账号还没有设置密码，请点下方「用邀请码重置密码」，在群里 @桐乃 领养桐乃 领码设密码（存档完整保留）。",
      needsPasswordSetup: true,
    };
  }
  if (!verifyPassword(password, row.password_hash)) {
    recordAuthFail(rateKey);
    return {
      ok: false as const,
      error: "QQ 号或密码不对哦，再检查一下？（忘记密码可在群里 @桐乃 领养桐乃 获取一次性邀请码重置）",
    };
  }

  clearAuthFail(rateKey);
  const now = Date.now();
  const token = crypto.randomBytes(24).toString("hex");
  db.prepare("INSERT INTO sessions (token, qq, created_at, last_seen_at) VALUES (?, ?, ?, ?)")
    .run(token, cleanQq, now, now);

  const adoption = getAdoption(cleanQq) || row;
  return { ok: true as const, token, adoption };
}

export function resetPasswordWithInvite({
  qq,
  password,
  code,
}: {
  qq: string;
  password: string;
  code: string;
}) {
  const cleanQq = String(qq || "").trim();
  if (!/^\d{5,15}$/.test(cleanQq)) {
    return { ok: false as const, error: "请输入正确的 QQ 号（5-15 位数字）" };
  }
  const pwdErr = validatePassword(password);
  if (pwdErr) return { ok: false as const, error: pwdErr };

  const check = consumeInviteCode({ qq: cleanQq, code });
  if (!check.ok) return check;
  const { row, cleanCode, now } = check;

  const passwordHash = hashPassword(password);
  db.prepare("UPDATE invite_codes SET used_at = ? WHERE code = ?").run(now, cleanCode);

  let adoption = db.prepare("SELECT * FROM adoptions WHERE qq = ?").get(cleanQq);
  let isNew = false;
  if (!adoption) {
    isNew = true;
    const nick = row.nickname || `群友${cleanQq.slice(-4)}`;
    db.prepare(`
      INSERT INTO adoptions (qq, nickname, password_hash, last_active_at, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(cleanQq, nick, passwordHash, now, now);
    addEvent(cleanQq, cleanQq, nick, "adopt", "哼，勉为其难让你进我的房间吧，别乱翻我的书架！");
    adoption = db.prepare("SELECT * FROM adoptions WHERE qq = ?").get(cleanQq);
  } else {
    const nick = row.nickname || adoption.nickname || `群友${cleanQq.slice(-4)}`;
    db.prepare("UPDATE adoptions SET nickname = ?, password_hash = ?, last_active_at = ? WHERE qq = ?")
      .run(nick, passwordHash, now, cleanQq);
    db.prepare("DELETE FROM sessions WHERE qq = ?").run(cleanQq);
    addEvent(cleanQq, cleanQq, nick, "security", "通过一次性邀请码重置了小屋登录密码");
    adoption = db.prepare("SELECT * FROM adoptions WHERE qq = ?").get(cleanQq);
  }

  clearAuthFail(`login:${cleanQq}`);
  refreshPromptCache(cleanQq, adoption, now);
  const token = crypto.randomBytes(24).toString("hex");
  db.prepare("INSERT INTO sessions (token, qq, created_at, last_seen_at) VALUES (?, ?, ?, ?)")
    .run(token, cleanQq, now, now);

  return { ok: true as const, token, isNew, adoption };
}

export function redeemInviteCode({ qq, code, password }: { qq: string; code: string; password?: string }) {
  if (password) {
    return registerWithInvite({ qq, password, code });
  }
  return {
    ok: false as const,
    error: "本站已升级为「一次性邀请码注册 + QQ 号密码登录」，请刷新页面填写自设密码完成注册（请勿使用真实 QQ 密码）！",
  };
}

export function getSessionQq(token: string): string | null {
  if (!token) return null;
  const row = db.prepare("SELECT qq FROM sessions WHERE token = ?").get(token);
  if (!row) return null;
  db.prepare("UPDATE sessions SET last_seen_at = ? WHERE token = ?").run(Date.now(), token);
  return row.qq;
}

export function getAdoption(qq: string, nowMs = Date.now()) {
  const row = db.prepare("SELECT * FROM adoptions WHERE qq = ?").get(qq);
  if (!row) return null;

  const now = nowMs;
  const elapsedHours = Math.max(0, (now - row.last_active_at) / 3600000);
  if (elapsedHours >= 3) {
    const moodDrop = Math.min(25, Math.floor(elapsedHours / 4) * 3);
    const hungerDrop = Math.min(40, Math.floor(elapsedHours / 2.5) * 4);
    const energyRecover = Math.min(40, Math.floor(elapsedHours / 3) * 8);
    const newMood = Math.max(35, row.mood - moodDrop);
    const newHunger = Math.max(25, (row.hunger ?? 80) - hungerDrop);
    const newEnergy = Math.min(100, row.energy + energyRecover);
    db.prepare("UPDATE adoptions SET mood = ?, hunger = ?, energy = ?, last_active_at = ? WHERE qq = ?")
      .run(newMood, newHunger, newEnergy, now, qq);
    row.mood = newMood;
    row.hunger = newHunger;
    row.energy = newEnergy;
    row.last_active_at = now;
    refreshPromptCache(qq, row, now);
  }
  return row;
}

export function evaluateBadges(
  roomState: RoomState,
  flags: {
    lastCheckinDate?: string;
    outfitChanged?: boolean;
    closetUnlocked?: boolean;
    chatted?: boolean;
    photoTaken?: boolean;
  } = {}
): string[] {
  if (!Array.isArray(roomState.badges)) roomState.badges = [];
  const newly: string[] = [];
  const award = (id: string) => {
    if (!roomState.badges.includes(id)) {
      roomState.badges.push(id);
      newly.push(id);
    }
  };
  award("first_adopt");
  if (flags.lastCheckinDate) award("daily_checkin");
  if (roomState.gifts.includes("snackbox")) award("sweet_tooth");
  if (flags.outfitChanged || roomState.outfit !== "uniform") award("fashionista");
  if (flags.closetUnlocked) award("secret_keeper");
  if (roomState.gifts.some((g) => GIFT_IDS.has(g))) award("gift_giver");
  if (flags.chatted) award("chat_buddy");
  if (flags.photoTaken) award("photographer");
  return newly;
}

export function syncRowBadges(row: any) {
  if (!row) return { newBadges: [] as string[], roomState: null as RoomState | null };
  const roomState = parseRoomState(row.room_state_json);
  const newBadges = evaluateBadges(roomState, {
    lastCheckinDate: row.last_checkin_date,
    closetUnlocked: Boolean(row.closet_unlocked),
  });
  if (newBadges.length) {
    const raw = JSON.stringify(roomState);
    db.prepare("UPDATE adoptions SET room_state_json = ? WHERE qq = ?").run(raw, row.qq);
    row.room_state_json = raw;
  }
  return { newBadges, roomState };
}

export function formatAdoption(row: any, isOwner = true) {
  const roomState = parseRoomState(row.room_state_json);
  const outfitInfo = OUTFIT_CATALOG.find((o) => o.id === roomState.outfit) || OUTFIT_CATALOG[0];
  return {
    qq: row.qq,
    nickname: row.nickname,
    kirinoName: row.kirino_name,
    affection: row.affection,
    mood: row.mood,
    energy: row.energy,
    hunger: row.hunger ?? 80,
    coins: isOwner ? row.coins : undefined,
    closetUnlocked: Boolean(row.closet_unlocked),
    closetOpen: Boolean(row.closet_unlocked) && Boolean(row.closet_open),
    closetUnlockThreshold: CLOSET_UNLOCK_AFFECTION,
    activeModelId: row.active_model_id,
    vrmUrl: outfitInfo.vrmUrl,
    roomState,
    checkedInToday: row.last_checkin_date === getTodayBeijing(),
    lastActiveAt: row.last_active_at,
    createdAt: row.created_at,
  };
}

export function handleInteract(qq: string, body: Record<string, any>) {
  const row = getAdoption(qq);
  if (!row) return { status: 404, payload: { ok: false, error: "未找到领养档案" } };

  const action = String(body.action || "").trim();
  const now = Date.now();
  let { affection, mood, energy, hunger, coins, closet_unlocked, closet_open, active_model_id, last_checkin_date } = row;
  hunger = hunger ?? 80;
  const roomState = parseRoomState(row.room_state_json);

  let reply = "";
  let vrma = "";
  let expression = "neutral";
  let newlyUnlockedCloset = false;
  let chatted = false;
  let photoTaken = false;
  let outfitChanged = false;

  if (action === "checkin") {
    const today = getTodayBeijing();
    if (last_checkin_date === today) {
      return {
        status: 200,
        payload: {
          ok: false,
          error: "今天已经签过到啦，别想重复薅零花钱！",
          reply: "今天不是给过你了吗？明天再来！",
          vrma: "",
          expression: "angry",
          adoption: formatAdoption(row, true),
        },
      };
    }
    last_checkin_date = today;
    coins += 120;
    mood = Math.min(100, mood + 8);
    energy = Math.min(100, energy + 15);
    affection = Math.min(100, affection + 3);
    vrma = "peaceSign.vrma";
    expression = "happy";
    reply = pick([
      "算你准时！诺，今天份的 120 零花钱，记得给我买新款甜点哦。",
      "哼，还以为你今天不来了呢。拿好 120 零花钱，陪我逛会儿吧！",
    ]);
    addEvent(qq, qq, row.nickname, "checkin", "每日打卡 +120 零花钱", { outfit: roomState.outfit });
  } else if (action === "pat" || action === "poke") {
    const part = String(body.part || "head");
    const combo = Math.min(3, Math.max(1, Number(body.combo || 1)));
    if (energy < 5) {
      return {
        status: 200,
        payload: {
          ok: false,
          error: "桐乃有点困了，先投喂点甜点或让她歇会儿吧。",
          reply: "唔……好困，眼睛都要睁不开了，先别戳我啦！",
          vrma: "",
          expression: "sad",
          adoption: formatAdoption(row, true),
        },
      };
    }
    energy = Math.max(0, energy - 4);
    mood = Math.min(100, mood + 5);
    affection = Math.min(100, affection + (combo === 3 ? 4 : 2));

    if (part === "face") {
      expression = combo >= 2 ? "angry" : "surprised";
      reply = [
        "呀！干嘛突然戳我脸啦，妆都要花掉了！",
        "都说了别捏我脸……好烫，再戳我要生气了哦！",
        "喂！！连续戳三次你是小学生吗！……哼，也就只准你戳一下下！",
      ][combo - 1];
    } else if (part === "body") {
      expression = combo >= 2 ? "angry" : "surprised";
      reply = [
        "喂，戳肩膀干嘛？有事直接说啦！",
        "别老戳我校服袖子，今天刚熨平的！",
        "再乱戳我要赶你出门了哦，真是拿你没办法！",
      ][combo - 1];
    } else {
      if (affection < 30 && combo < 3) {
        expression = combo === 2 ? "angry" : "surprised";
        reply = [
          "喂！别随便乱摸我头发啦，今天可是刚做好的发型！",
          "都说别揉了，刘海都被你弄翘起来啦！",
        ][combo - 1];
      } else {
        vrma = combo === 2 ? "peaceSign.vrma" : "";
        expression = combo === 3 ? "relaxed" : "happy";
        reply = [
          "唔……头发会乱掉的啦！不过……就给你摸一下下好了。",
          "真是拿你没办法，手法还算凑合吧，哼！",
          "嘿嘿——不对！我才没觉得舒服呢，只是懒得躲开而已！",
        ][combo - 1];
      }
    }
    addEvent(qq, qq, row.nickname, "pat", `互动(${part})：${reply}`, { part, combo, outfit: roomState.outfit });
  } else if (action === "feed") {
    const cost = 35;
    if (coins < cost) {
      return {
        status: 200,
        payload: {
          ok: false,
          error: `零花钱不够（需要 ${cost}），可以先每日签到领取哦。`,
          reply: "钱包空空的还想请我吃甜点？先去签到攒点零花钱啦！",
          vrma: "",
          expression: "angry",
          adoption: formatAdoption(row, true),
        },
      };
    }
    coins -= cost;
    mood = Math.min(100, mood + 12);
    energy = Math.min(100, energy + 16);
    hunger = Math.min(100, hunger + 26);
    affection = Math.min(100, affection + 5);
    vrma = "peaceSign.vrma";
    expression = "happy";
    if (!roomState.gifts.includes("snackbox")) {
      roomState.gifts.push("snackbox");
    }
    const requestedItem = typeof body.item === "string" ? body.item.trim() : "";
    const matchedPreset = FEED_OPTIONS.find((opt) => opt.itemName === requestedItem);
    const chosenFeed = matchedPreset ?? pick(FEED_OPTIONS);
    const itemName = matchedPreset
      ? matchedPreset.itemName
      : ALLOWED_FEED_NAMES.has(requestedItem)
        ? requestedItem
        : chosenFeed.itemName;
    reply = matchedPreset
      ? matchedPreset.reply
      : ALLOWED_FEED_NAMES.has(requestedItem)
        ? `${itemName}！算你有点眼光嘛，虽然模特要控糖……但今天破例吃一口！`
        : chosenFeed.reply;
    addEvent(qq, qq, row.nickname, "feed", "投喂了限定甜点（饱食 +26，零花钱 -35）", {
      itemName,
      outfit: roomState.outfit,
      delta: { coins: -35, mood: 12, energy: 16, hunger: 26, affection: 5 },
    });
    const feedText = `在桐乃小屋投喂了${itemName}`;
    pushMemoryToQqAsync({
      qq,
      idempotencyKey: makeBridgeIdempotencyKey(qq, "milestone", feedText, getTodayBeijing()),
      items: [{ kind: "milestone", text: feedText, importance: 0.65 }],
      nowMs: now,
    });
  } else if (action === "gift") {
    const cost = 80;
    if (coins < cost) {
      return {
        status: 200,
        payload: {
          ok: false,
          error: `零花钱不够（需要 ${cost}），先签到或明天再来吧。`,
          reply: "限定周边可不便宜哦，等零花钱攒够 80 再来送我吧！",
          vrma: "",
          expression: "angry",
          adoption: formatAdoption(row, true),
        },
      };
    }
    coins -= cost;
    mood = Math.min(100, mood + 15);
    affection = Math.min(100, affection + 12);
    vrma = "spin.vrma";
    expression = "happy";

    const nextGift = GIFT_CATALOG.find((g) => !roomState.gifts.includes(g.id));
    if (nextGift) {
      roomState.gifts.push(nextGift.id);
      reply = `哇？！这是「${nextGift.label}」？！快小声点，我已经收进房间收藏里啦——谢谢你，笨蛋！`;
      addEvent(qq, qq, row.nickname, "gift", `送出「${nextGift.label}」并已收录进房间（亲近 +12）`, {
        giftId: nextGift.id,
        giftLabel: nextGift.label,
        outfit: roomState.outfit,
      });
      const giftText = `在小屋送给桐乃「${nextGift.label}」`;
      pushMemoryToQqAsync({
        qq,
        idempotencyKey: makeBridgeIdempotencyKey(qq, "milestone", giftText, nextGift.id),
        items: [{ kind: "milestone", text: giftText, importance: 0.8 }],
        nowMs: now,
      });
    } else {
      reply = pick([
        "等、等一下！这是梅露露的初回限定盘？！快小声点，我赶紧收进最里面！",
        "你怎么知道我一直在找这一作的典藏版……咳，我才不是死宅，只是顺手收藏！",
      ]);
      addEvent(qq, qq, row.nickname, "gift", "送出限定宅物周边（-80 零花钱，亲近 +12）", {
        giftLabel: "限定宅物周边",
        outfit: roomState.outfit,
      });
    }
  } else if (action === "closet") {
    if (!closet_unlocked) {
      expression = "angry";
      reply = `喂！！停手！不许碰那个隐藏收藏！（亲近度达到 ${CLOSET_UNLOCK_AFFECTION} 才会对你开放，当前 ${affection}）`;
      return {
        status: 200,
        payload: {
          ok: true,
          reply,
          vrma: "",
          expression,
          closetLocked: true,
          adoption: formatAdoption(row, true),
        },
      };
    }
    closet_open = closet_open ? 0 : 1;
    vrma = closet_open ? "showFullBody.vrma" : "";
    expression = closet_open ? "surprised" : "relaxed";
    reply = closet_open
      ? "唔……好吧，既然你已经知道我的秘密了，就给你看一眼我的梅露露隐藏收藏！绝对不许说出去哦！"
      : "呼，赶紧收好！表面上这里永远是整洁的时尚少女房，记住了吗？";
    addEvent(qq, qq, row.nickname, "closet", closet_open ? "参观了桐乃的梅露露隐藏收藏" : "收好了隐藏收藏", {
      closetOpen: Boolean(closet_open),
      outfit: roomState.outfit,
    });
  } else if (action === "outfit") {
    const nextOutfit = String(body.outfit || "").trim() as "uniform" | "casual" | "maid";
    if (!["uniform", "casual", "maid"].includes(nextOutfit)) {
      return { status: 400, payload: { ok: false, error: "未知的服装款式" } };
    }
    roomState.outfit = nextOutfit;
    active_model_id = `kirino-vrm1-${nextOutfit}`;
    outfitChanged = true;
    vrma = "modelPose.vrma";
    expression = nextOutfit === "maid" ? "surprised" : "happy";
    reply = pick(OUTFIT_REPLIES[nextOutfit]);
    addEvent(qq, qq, row.nickname, "outfit", `换上了「${OUTFIT_LABELS[nextOutfit]}」`, {
      outfit: nextOutfit,
      outfitLabel: OUTFIT_LABELS[nextOutfit],
    });
  } else if (action === "photo_badge") {
    photoTaken = true;
    vrma = "peaceSign.vrma";
    expression = "happy";
    reply = "咔嚓！这张拍得还不错嘛，算你有点杂志摄影师的眼光啦！";
    addEvent(qq, qq, row.nickname, "photo", "拍下了一张拍立得纪念照", { outfit: roomState.outfit });
  } else if (action === "chat_record") {
    const userMsg = String(body.message || "").trim().slice(0, 80);
    const aiReply = String(body.reply || "").trim().slice(0, 120);
    mood = Math.min(100, mood + 3);
    affection = Math.min(100, affection + 1);
    chatted = true;
    if (userMsg) {
      addEvent(qq, qq, row.nickname, "chat", `聊天：「${userMsg.slice(0, 36)}」→ ${aiReply.slice(0, 64)}`);
    }
  } else if (action === "lamp") {
    roomState.lampOn = typeof body.on === "boolean" ? body.on : !roomState.lampOn;
    expression = roomState.lampOn ? "relaxed" : "neutral";
    reply = roomState.lampOn
      ? "啪哒，台灯打开啦！暖黄的灯光照着桌面是不是超有氛围？"
      : "把台灯关掉啦，省点电，看窗外天色也不错哦。";
  } else if (action === "curtain") {
    roomState.curtainOpen = typeof body.on === "boolean" ? body.on : !roomState.curtainOpen;
    expression = roomState.curtainOpen ? "happy" : "relaxed";
    reply = roomState.curtainOpen
      ? "唰——窗帘拉开啦，让光线透进房间心情都变好了！"
      : "窗帘合上咯，这下就变成只属于我们的隐秘小房间啦！";
  } else if (action === "pc" || action === "tv") {
    roomState.tvOn = typeof body.on === "boolean" ? body.on : !roomState.tvOn;
    expression = roomState.tvOn ? "happy" : "relaxed";
    reply = roomState.tvOn
      ? "电脑亮屏！哼，才不是让你偷看《梅露露》桌面呢，只是顺手开着查杂志资料！"
      : "电脑先熄屏啦，眼睛也要好好休息一下嘛。";
  } else if (action === "furniture") {
    const item = String(body.item || "").trim();
    const hour = beijingHourNow();
    mood = Math.min(100, mood + 1);
    if (item === "computer") {
      expression = "happy";
      vrma = "peaceSign.vrma";
      reply = pick([
        "喂！别偷看我电脑屏幕！那只是《梅露露》的新番壁纸，才、才没有在玩奇怪的美少女游戏！",
        "这台电脑可是我追番和查杂志穿搭的秘密基地，你要是想看《梅露露》我可以分你一半椅子！",
      ]);
    } else if (item === "aquarium") {
      expression = "relaxed";
      reply = pick([
        "这只小鱼整天在鱼缸里悠哉游哉地游来游去，看久了还挺解压的嘛。",
        "别拿手指敲鱼缸玻璃啦，会把小鱼吓到的！我可是每天都有记得喂它的。",
      ]);
    } else if (item === "shelves") {
      expression = "angry";
      reply = pick([
        "喂！书架上面那排是杂志和参考书，别乱翻啦——尤其是最里面的盒子，绝对不许碰！",
        "我书架摆得很整齐吧？时尚杂志和漫画可都是按发行日期排好的！",
      ]);
    } else if (item === "clock") {
      expression = hour >= 23 || hour < 6 ? "sad" : "neutral";
      reply =
        hour >= 23 || hour < 6
          ? `都 ${hour} 点了还看表？快去睡觉啦，熬夜皮肤会变差的！`
          : `现在大概 ${hour} 点左右吧，时间还早，再陪我多聊两句也没关系啦！`;
    } else {
      expression = "happy";
      reply = "房间是不是收拾得超级精致？我可是专业读者模特，品味当然没得挑！";
    }
  } else {
    return { status: 400, payload: { ok: false, error: `未知操作: ${action}` } };
  }

  if (!closet_unlocked && affection >= CLOSET_UNLOCK_AFFECTION) {
    closet_unlocked = 1;
    newlyUnlockedCloset = true;
    expression = "happy";
    addEvent(qq, qq, row.nickname, "unlock", "亲近度达标！解锁了桐乃的「梅露露隐藏收藏」", { outfit: roomState.outfit });
    recordMilestoneMemory(qq, "亲近度达标解锁了桐乃的梅露露隐藏收藏柜", now);
    pushMemoryToQqAsync({
      qq,
      idempotencyKey: makeBridgeIdempotencyKey(qq, "milestone", "解锁了桐乃的梅露露隐藏收藏柜", "unlock"),
      items: [{ kind: "milestone", text: "亲近度达标解锁了桐乃的梅露露隐藏收藏柜", importance: 0.9 }],
      nowMs: now,
    });
  }

  const newBadges = evaluateBadges(roomState, {
    lastCheckinDate: last_checkin_date,
    outfitChanged,
    closetUnlocked: Boolean(closet_unlocked),
    chatted,
    photoTaken,
  });
  for (const id of newBadges) {
    const badge = BADGE_BY_ID[id];
    if (badge) {
      addEvent(qq, qq, row.nickname, "badge", `解锁成就徽章「${badge.name}」：${badge.desc}`, {
        badgeId: id,
        badgeName: badge.name,
      });
    }
  }

  db.prepare(`
    UPDATE adoptions
    SET affection = ?, mood = ?, energy = ?, hunger = ?, coins = ?,
        closet_unlocked = ?, closet_open = ?, active_model_id = ?,
        room_state_json = ?, last_checkin_date = ?, last_active_at = ?
    WHERE qq = ?
  `).run(
    affection,
    mood,
    energy,
    hunger,
    coins,
    closet_unlocked,
    closet_open,
    active_model_id,
    JSON.stringify(roomState),
    last_checkin_date,
    now,
    qq
  );

  const updated = db.prepare("SELECT * FROM adoptions WHERE qq = ?").get(qq);
  if (
    action !== "furniture" &&
    action !== "chat_record" &&
    action !== "lamp" &&
    action !== "curtain" &&
    action !== "pc" &&
    action !== "tv"
  ) {
    const prevEmotion = getEmotionRow(qq);
    const nextEmotion = nextEmotionForInteract(
      prevEmotion,
      action,
      {
        part: typeof body.part === "string" ? body.part : undefined,
        combo: Number(body.combo || 1),
        outfit: roomState.outfit,
        closetOpen: Boolean(closet_open),
        affection,
      },
      now
    );
    saveEmotionRow(qq, nextEmotion);
  }
  refreshPromptCache(qq, updated, now);
  return {
    status: 200,
    payload: {
      ok: true,
      reply,
      vrma,
      expression,
      newlyUnlockedCloset,
      newBadges,
      adoption: formatAdoption(updated, true),
      events: getRecentEvents(qq, 15),
    },
  };
}

export const FEEDBACK_CATEGORIES = ["房间画面", "动作表情", "玩法建议", "Bug 报错"] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];
export const FEEDBACK_COOLDOWN_MS = 15_000;
export const FEEDBACK_HOURLY_LIMIT = 20;

export function submitFeedback({
  qq,
  category,
  content,
  viewport = "",
}: {
  qq: string;
  category: string;
  content: string;
  viewport?: string;
}) {
  const cleanQq = String(qq || "").trim();
  const row = db.prepare("SELECT qq, nickname, room_state_json FROM adoptions WHERE qq = ?").get(cleanQq);
  if (!row) {
    return { status: 404, payload: { ok: false, error: "未找到领养档案，请重新登录后再试" } };
  }

  const cleanCategory = String(category || "").trim() as FeedbackCategory;
  if (!FEEDBACK_CATEGORIES.includes(cleanCategory)) {
    return { status: 400, payload: { ok: false, error: "请选择有效的反馈分类" } };
  }

  const cleanContent = String(content || "").trim();
  if (!cleanContent) {
    return { status: 400, payload: { ok: false, error: "请先填写要反馈的内容" } };
  }
  if (cleanContent.length > 300) {
    return { status: 400, payload: { ok: false, error: "反馈内容请控制在 300 字以内" } };
  }

  const rawViewport = String(viewport || "").trim();
  const cleanViewport = /^\d{2,5}x\d{2,5}$/.test(rawViewport) ? rawViewport : "unknown";

  const roomState = parseRoomState(row.room_state_json);
  const outfitLabel = OUTFIT_LABELS[roomState.outfit]
    ? `${OUTFIT_LABELS[roomState.outfit]}(${roomState.outfit})`
    : roomState.outfit;

  const now = Date.now();
  const latest = db
    .prepare("SELECT created_at FROM feedback WHERE qq = ? ORDER BY id DESC LIMIT 1")
    .get(cleanQq);
  if (latest && now - latest.created_at < FEEDBACK_COOLDOWN_MS) {
    const waitSec = Math.max(1, Math.ceil((FEEDBACK_COOLDOWN_MS - (now - latest.created_at)) / 1000));
    return {
      status: 429,
      payload: {
        ok: false,
        error: `提交太快啦，请 ${waitSec} 秒后再试哦～`,
        retryAfterSec: waitSec,
      },
    };
  }

  const hourRow = db
    .prepare("SELECT COUNT(*) AS cnt FROM feedback WHERE qq = ? AND created_at >= ?")
    .get(cleanQq, now - 3600_000);
  if ((hourRow?.cnt || 0) >= FEEDBACK_HOURLY_LIMIT) {
    return {
      status: 429,
      payload: {
        ok: false,
        error: "最近一小时提交反馈次数较多，请稍后再试～",
      },
    };
  }

  const result = db
    .prepare(`
      INSERT INTO feedback (qq, nickname, category, content, outfit, viewport, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      cleanQq,
      String(row.nickname || "").slice(0, 64),
      cleanCategory,
      cleanContent,
      outfitLabel,
      cleanViewport,
      now
    );

  return {
    status: 200,
    payload: {
      ok: true,
      id: Number(result.lastInsertRowid),
      createdAt: now,
    },
  };
}
