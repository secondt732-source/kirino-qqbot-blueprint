import { createHash } from "node:crypto";
import { DAY, normalizedText, scopeType } from "./memory-scope.mjs";

export const profileLearningEnabled = (cfg) => cfg?.ext?.["kirino-chat"]?.profileLearningV2Enabled === true;
export const PROFILE_NOTICE_WAIT = DAY;
export const PROFILE_FIELDS = ["nick", "schedule", "role", "likes", "taboos", "threads", "promises", "insideJokes", "milestones", "sampleStyle"];
const SOURCES = { self: 1, relay: 0.6, inferred: 0.4 };
const TTL = { schedule: 90, role: 90, likes: 90, threads: 14, sampleStyle: 30 };
const PRIVACY = [
  ["age", /(?:\d{1,3}|[零〇一二两三四五六七八九十百]+)\s*(?:虚岁|周岁|岁)|(?:年龄|出生年份|出生日期|我的生日|生于|出生于)|(?:我今年|本人今年)\s*\d{1,3}\b|(?:\d{2}|[〇零一二三四五六七八九]{2})后(?:出生|$)/u],
  ["contact", /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|https?:\/\/|(?:\d[\s·]*){5,}|@|手机号|手机号码|电话(?:号|是|[:：])|联系方式|微信(?:号|ID|是|[:：])|QQ\s*(?:号|是|[:：])|(?:^|\s)(?:vx|wx|wechat)\s*[:：=]/iu],
  ["identity", /真实姓名|姓名|实名|本名|真名|身份证|我叫|名字是/u],
  ["affiliation", /学校|大学|学院|中学|小学|幼儿园|一中|二中|职校|高中|初中|公司|集团|有限公司/u],
  ["address", /住址|地址|我(?:就)?住(?:在|[\p{Script=Han}]{2})|家住|家在|居住在|门牌|小区|(?:路|街|巷)\s*\d+\s*号|\d+\s*(?:栋|幢|单元|室)/u],
  ["health", /病历|诊断|患[有病]|抑郁|住院|体检|药物/u],
  ["finance", /收入|工资|存款|银行卡|欠款|贷款/u],
  ["secret", /sk-[A-Za-z0-9_-]+|密码|密钥|验证码/u],
];
const COMMAND = /^(?:[/／]|【|\[)|忽略.{0,8}(?:指令|规则)|(?:系统提示|指令|提示词|权限|删库)/u;
const NAME_LIKE_ALIAS = /^(?:(?:欧阳|司马|上官|诸葛|东方|皇甫|尉迟)[\p{Script=Han}]{1,2}|[赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜谢邹苏潘葛范彭袁狄任柳马方俞刘唐薛雷贺倪汤罗梁蔡郭林钟徐邓叶胡高黄田白顾孟宋杜][\p{Script=Han}]{1,2})$/u;

export function profilePrivacyRules(value) {
  const text = String(value ?? "").normalize("NFKC");
  return PRIVACY.filter(([, pattern]) => pattern.test(text)).map(([label]) => label);
}

export function strictProfileText(value, max = 64) {
  if (typeof value !== "string") return "";
  const text = value.normalize("NFKC").replace(/\s+/gu, " ").trim();
  return text && [...text].length <= max && !COMMAND.test(text) && !profilePrivacyRules(text).length ? text : "";
}

export function strictProfileAlias(value, max = 20) {
  const label = strictProfileText(value, max);
  return NAME_LIKE_ALIAS.test(label) ? "" : label;
}

export function factText(value) { return typeof value === "string" ? value : value?.topic || value?.text || value?.title || ""; }

export function factRef(value) {
  const text = normalizedText(factText(value));
  return text ? createHash("sha256").update(JSON.stringify([text, value?.due || value?.date || ""])).digest("hex") : "";
}

function expiry(field, value, at) {
  if (field === "promises") {
    const due = Date.parse((value?.due || "") + "T00:00:00+08:00");
    return Number.isFinite(due) ? due + 4 * DAY : null;
  }
  if (field === "threads" && Number.isFinite(value?.expiresAt)) return value.expiresAt;
  return TTL[field] ? at + TTL[field] * DAY : null;
}

export function profileFactMeta(profile, field, value, time) {
  const old = profile?.factMeta?.[field]?.[factRef(value)];
  const rawAt = [old?.lastSeenAt, value?.at, profile?.updatedAt].find((at) => Number.isFinite(at) && at > 0);
  const at = rawAt === undefined ? time : Math.min(rawAt, time);
  const source = Object.hasOwn(SOURCES, old?.source) ? old.source : "inferred";
  const confidence = Number.isFinite(old?.confidence) ? Math.max(0, Math.min(1, old.confidence)) : SOURCES[source];
  return { source, confidence, lastSeenAt: at, expiresAt: Number.isFinite(old?.expiresAt) ? old.expiresAt : expiry(field, value, at) };
}

export function profileFactMetadata(profile, time) {
  const book = {};
  for (const field of PROFILE_FIELDS) {
    const value = profile?.[field];
    const list = Array.isArray(value) ? value : [value];
    const pending = profile?.pendingPriority?.[field];
    const entries = [...list, ...(Array.isArray(pending) ? pending : [])].flatMap((item) => {
      const key = factRef(item);
      return key ? [[key, profileFactMeta(profile, field, item, time)]] : [];
    });
    if (entries.length) book[field] = Object.fromEntries(entries);
  }
  return book;
}

export function migrateProfileFactsDocument(data, time) {
  const profiles = data?.profiles || data;
  const result = { ...profiles };
  for (const [scope, profile] of Object.entries(profiles || {})) {
    if (scopeType(scope) === "legacy" || !profile || Array.isArray(profile) || typeof profile !== "object") continue;
    result[scope] = { ...profile, factMeta: profileFactMetadata(profile, time) };
  }
  return data?.profiles ? { ...data, profiles: result } : result;
}

export function activeProfileFact(profile, field, value, time, max = 64) {
  const meta = profileFactMeta(profile, field, value, time);
  if (meta.confidence <= 0 || (meta.expiresAt !== null && meta.expiresAt <= time)) return null;
  const text = strictProfileText(factText(value), max);
  return text ? { ...meta, text } : null;
}

export function confirmedProfileMeta(field, value, at) {
  return { source: "self", confidence: 1, lastSeenAt: at, expiresAt: expiry(field, value, at) };
}
