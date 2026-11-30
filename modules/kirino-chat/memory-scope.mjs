import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const DAY = 86400_000;
export const MEMORY_KINDS = new Set(["fact", "preference", "taboo", "role", "thread", "promise", "milestone"]);
const SOURCES = new Set(["self-stated", "observed", "inferred"]);

export function qqId(value) {
  const id = String(value ?? "");
  return /^\d+$/.test(id) ? id : "";
}

export function groupScope(value) {
  const match = /^group:(\d+)$/.exec(String(value ?? ""));
  return match ? match[0] : "";
}

export function memberScope(chatId, uid, ownerQQ) {
  const id = qqId(uid);
  if (!id) return "";
  const group = groupScope(chatId);
  if (group) return group + ":user:" + id;
  if (chatId !== "private:" + id) return "";
  return id === qqId(ownerQQ) ? "private:owner" : chatId;
}

export function promptSpeaker(info) {
  return qqId(info?.senderId || info?.groupTurn?.triggers?.at(-1)?.uid ||
    (info?.chat?.kind === "private" ? info.chat.userId : ""));
}

export function scopeType(scope) {
  if (/^group:\d+:user:\d+$/.test(scope)) return "member";
  if (groupScope(scope)) return "group";
  if (/^user:\d+$/.test(scope)) return "global";
  if (scope === "private:owner") return "owner";
  if (/^private:\d+$/.test(scope)) return "private";
  return "legacy";
}

export function memoryMetadata(item, ownerQQ) {
  const v2 = item.memoryV2 || {};
  const uid = qqId(item.about);
  const group = groupScope(item.chatId);
  const privateId = /^private:(\d+)$/.exec(String(item.chatId ?? ""))?.[1];
  const isOwnerTalk = privateId && privateId === qqId(ownerQQ);
  let scope = group ? (uid ? memberScope(group, uid, ownerQQ) : item.scope === "group" || v2.scope === group ? group : "") :
    privateId && (!uid || uid === privateId || isOwnerTalk) ? memberScope(item.chatId, privateId, ownerQQ) : "";
  // Explicit global records have no origin chat, and identify their own subject.
  if (!item.chatId && uid && v2.scope === "user:" + uid && v2.source === "self-stated") scope = v2.scope;
  if (!scope) scope = "legacy:" + (uid || "_self");
  const kind = MEMORY_KINDS.has(v2.kind) ? v2.kind :
    MEMORY_KINDS.has(item.kind) ? item.kind : "fact";
  const source = SOURCES.has(v2.source) ? v2.source :
    item.status === "guess" ? "inferred" :
      item.source === "said" || (uid && qqId(item.speaker) === uid && item.status === "fact") ? "self-stated" : "observed";
  const confidence = Number.isFinite(v2.confidence) ? Math.max(0, Math.min(1, v2.confidence)) :
    item.status === "hearsay" || source === "inferred" ? 0.25 : source === "self-stated" ? 1 : 0.65;
  const timestamps = [v2.lastSeenAt, item.saidAt, item.at].map(Number)
    .filter((time) => Number.isFinite(time) && time >= 0 && time <= 8.64e15);
  const lastSeenAt = Math.max(0, ...timestamps);
  const defaultExpiry = kind === "thread" ? lastSeenAt + 14 * DAY : null;
  return {
    ...v2, scope, gid: group ? group.slice(6) : null, kind, source, confidence, lastSeenAt,
    expiresAt: Number.isFinite(v2.expiresAt) ? v2.expiresAt : defaultExpiry,
  };
}

export function isMemoryFact(item) {
  return !["event", "diary"].includes(item.source) && !["seen", "gist"].includes(item.kind);
}

export function activeFact(item, meta, now) {
  return isMemoryFact(item) &&
    !item.invalidAt && (!item.validFrom || item.validFrom <= now) && (!item.validUntil || item.validUntil > now) &&
    (meta.expiresAt === null || meta.expiresAt > now) && meta.confidence >= 0.3 &&
    (meta.source !== "inferred" || meta.kind === "thread");
}

export function normalizedText(text) {
  return String(text || "").normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
}

export function readObject(file, fallback) {
  try { return JSON.parse(readFileSync(file, "utf8")) || fallback; }
  catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  }
}

export function saveObject(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const temp = file + ".tmp";
  writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  renameSync(temp, file);
}
