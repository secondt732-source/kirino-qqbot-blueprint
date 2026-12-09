// 群聊高情商节奏 v2.0：严肃静默 + 晒卡/手办围观 + 分群氛围适配 + 主动搭话防尴尬自适应 + 颜文字/生活彩蛋（零旧表情包冲突）
import { aurabotPath } from "./runtime.mjs";
import { inTimeWindow } from "./time-windows.mjs";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";

const SERIOUS_RE = /吵起来|滚出去|真生气了|别开玩笑|严肃点|报警|去世|住院|抢救|抑郁|不想活|自杀|自残|分手了|裁员|被骗|出车祸|救命啊/i;
const SHOWOFF_IMG_RE = /出货|十连|单抽|抽卡|歪了|沉船|保底|满命|满星|手办|谷子|景品|周边|到货|战绩|通关|晒欧|立牌|补款/i;
const KIRINO_CORE_OBS_RE = /梅露露|俺妹|我的妹妹|妹空|妹☆空|小fete|五更琉璃|黑猫|星野克拉拉|流星冲击/i;
const KIRINO_SUB_OBS_RE = /妹系|美少女游戏|galgame|新垣绫濑|绫濑|槙岛沙织|沙织|高坂京介|理乃|田村麻奈实/i;

const FRIEND_SLICE_POOL = [
  "聊到番剧或品味争论时，偶尔可以自然顺口带一句「黑猫昨天还跟我吵这个」或「沙织在群里刚提过」，增加真实生活感（每十句最多偶尔带一次，绝不硬塞）。",
  "聊到逛街、杂志、穿搭或学校日常时，偶尔可以顺口带一句「绫濑刚才还提醒我周末拍摄」或「刚拍完照累死了」，绝不凭空编造和群友的共同回忆。",
];

const GROUP_VIBE_HINTS = {
  "<GROUP_ID_1>": "【本群·BD2二游群】聊抽卡配队短平快吐槽",
  "<GROUP_ID_2>": "【本群·俺妹核心群】放开聊俺妹番剧Galgame",
  "<GROUP_ID_3>": "【本群·桐乃周边群】资深同好口吻聊谷子手办",
  "<GROUP_ID_4>": "【本群·二次元水群】利落接梗反将一军",
  "<GROUP_ID_5>": "【本群·熟人生活群】收点中二度像毒舌损友",
  "<GROUP_ID_6>": "【本群·桐乃同好群】自在聊俺妹日常与二次元吐槽",
};

export function registerGroupEq(api) {
  const speakupFile = aurabotPath(api, "speakup.json");
  const unignoredSpeakups = new Map(); // chatId -> consecutive ignored speakups
  const lastSpeakupAt = new Map();     // chatId -> timestamp
  const lastObsAt = new Map();         // groupId -> last obsession interject ts

  // 1. Serious-topic auto-silence + gacha/figure showoff image banter in group/decide
  api.on("group/decide", (base, info) => {
    const { msg, explicit, capped } = info || {};
    if (!msg) return base;
    const text = String(msg.wakeText || msg.text || "").trim();

    // Serious topic / real argument -> stay quiet unless explicitly @-ed
    if (!explicit && SERIOUS_RE.test(text)) {
      return { reply: false, mode: "none", reason: "群里在聊严肃或争执话题，保持静默不插嘴" };
    }

    // Respect quietHours & direct messages to other members for proactive interjects
    const policy = info?.policy;
    const nowTs = info?.now || Date.now();
    const isQuiet = inTimeWindow(info.timeWindowsHour ?? new Date(nowTs).getHours(), policy?.quietHours);
    const talkingToOther = Boolean(msg.atOthers || msg.replyId);

    // Kirino Soul-Topic Radar: Meruru / Oreimo / Kuroneko / Imouto Galgame -> high-priority lively jump-in!
    if (!explicit && !capped && !base?.reply && !isQuiet && !talkingToOther) {
      const gid = String(msg.groupId || "");
      const obsGap = nowTs - (lastObsAt.get(gid) || 0);
      if (KIRINO_CORE_OBS_RE.test(text) && obsGap >= 20_000) {
        if (Math.random() < 0.80) {
          lastObsAt.set(gid, nowTs);
          return { reply: true, mode: "interject", reason: "桐乃本命话题雷达（梅露露/俺妹/黑猫）" };
        }
      } else if (KIRINO_SUB_OBS_RE.test(text) && obsGap >= 30_000) {
        if (Math.random() < 0.35) {
          lastObsAt.set(gid, nowTs);
          return { reply: true, mode: "interject", reason: "桐乃核心宅话题触发" };
        }
      }
    }

    // Gacha / figure / merch showoff with image -> lively Kirino reaction (if not capped)
    if (!explicit && !capped && !base?.reply && !isQuiet && !talkingToOther && SHOWOFF_IMG_RE.test(text)) {
      const hasImg = (msg.images && msg.images.length > 0) || /\[图片\]/.test(text);
      const gid = String(msg.groupId || "");
      const textChance = (gid === "<GROUP_ID_1>" || gid === "<GROUP_ID_3>") ? 0.38 : 0.25;
      if (hasImg || Math.random() < textChance) {
        return { reply: true, mode: "interject", reason: "晒卡/手办/周边围观吐槽" };
      }
    }
    return base;
  });

  // 2. Adaptive speakUp cooldown: if a chat ignores 2 consecutive proactive speakUps, back off nextAt by +4h
  api.on("activity", (ev) => {
    const chatId = String(ev?.chatId || "");
    if (!chatId) return;
    if (ev.kind === "in") {
      if (unignoredSpeakups.has(chatId)) unignoredSpeakups.set(chatId, 0);
      return;
    }
    if (ev.kind === "out" && ev.source === "speakup") {
      const prevAt = lastSpeakupAt.get(chatId) || 0;
      const cnt = prevAt ? (unignoredSpeakups.get(chatId) || 0) + 1 : 1;
      unignoredSpeakups.set(chatId, cnt);
      lastSpeakupAt.set(chatId, Date.now());
      if (cnt >= 2 && chatId.startsWith("group:")) {
        try {
          if (existsSync(speakupFile)) {
            const st = JSON.parse(readFileSync(speakupFile, "utf8"));
            const g = st?.groups?.[chatId.slice(6)];
            if (g) {
              g.nextAt = Math.max(Number(g.nextAt || 0), Date.now() + 4 * 3600_000);
              writeFileSync(speakupFile, JSON.stringify(st, null, 2), "utf8");
              api.log.info(`[group-eq] ${chatId} 连续 ${cnt} 次主动搭话无人理，自动降频延后 4 小时`);
            }
          }
        } catch {}
      } else if (cnt >= 2 && chatId.startsWith("private:")) {
        try {
          if (existsSync(speakupFile)) {
            const st = JSON.parse(readFileSync(speakupFile, "utf8"));
            const delayHours = cnt >= 3 ? 12 : 6;
            st.nextAt = Math.max(Number(st.nextAt || 0), Date.now() + delayHours * 3600_000);
            writeFileSync(speakupFile, JSON.stringify(st, null, 2), "utf8");
            api.log.info(`[group-eq] ${chatId} 连续 ${cnt} 次私聊主动搭话未回，自动延后 ${delayHours} 小时防刷屏`);
          }
        } catch {}
      }
    }
  });

  // 3. Per-group subtle atmosphere context + zero-cost dynamic group vibe from group-daily chronicle.json
  const chronicleFile = aurabotPath(api, "modules-data", "group-daily", "chronicle.json");
  let chronicleCache = { mtimeMs: 0, data: null };
  function readDynamicVibe(gid) {
    try {
      if (!existsSync(chronicleFile)) return "";
      const mtimeMs = statSync(chronicleFile).mtimeMs;
      if (mtimeMs !== chronicleCache.mtimeMs) {
        chronicleCache = { mtimeMs, data: JSON.parse(readFileSync(chronicleFile, "utf8")) };
      }
      const rows = chronicleCache.data?.[`group:${gid}`] || chronicleCache.data?.[gid];
      const latest = Array.isArray(rows) ? rows.at(-1) : null;
      if (!latest?.date) return "";
      const ageDays = (Date.now() - Date.parse(`${latest.date}T12:00:00+08:00`)) / 86400_000;
      if (!Number.isFinite(ageDays) || ageDays > 3.5) return "";
      const headline = String(latest.headline || "").trim();
      const topics = Array.isArray(latest.topTopics) ? latest.topTopics.map((t) => String(t || "").trim()).filter(Boolean).slice(0, 2) : [];
      const bits = [headline, topics.length ? topics.join("/") : ""].filter(Boolean).join("·");
      return bits ? `｜近期群风:${bits.slice(0, 32)}` : "";
    } catch {
      return "";
    }
  }

  api.context(({ chat }) => {
    if (!chat || chat.kind !== "group") return "";
    const gid = String(chat.groupId || String(chat.chatId || "").replace(/^group:/, ""));
    const baseHint = GROUP_VIBE_HINTS[gid] || "";
    const dynVibe = readDynamicVibe(gid);
    return baseHint ? `${baseHint}${dynVibe}` : (dynVibe ? `【本群动态】${dynVibe.slice(1)}` : "");
  });

  // 4. Contextual prompt hints: kaomoji banter, gacha showoff, subtle Kuroneko/Saori life Easter egg
  api.on("prompt", (content, info) => {
    if (!Array.isArray(content) || !info?.chat || info.chat.kind === "system") return content;
    const joined = content.filter((c) => c?.type === "text" && typeof c.text === "string").flatMap((c) => c.text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("【"))).slice(-3).join(" ");
    const hints = [];

    if (/\[动画表情\]|\[表情包\]|斗图/.test(joined)) {
      hints.push("【表情吐槽】对方甩了表情包，回一句极短傲娇吐槽，可按气氛二选一配一个贴合表情包（<sticker:名字>）或二次元颜文字（绝不同时发）。");
    }
    if (SHOWOFF_IMG_RE.test(joined)) {
      hints.push("【晒图围观】群友在晒抽卡/手办/周边/战绩：欧皇就嘴硬酸一句，沉船就幸灾乐祸再补一句别扭安慰，保持极短口语。");
    }
    if (Math.random() < 0.14 && /新番|动漫|二游|梅露露|手办|秋叶原|逛街|拍摄|衣服|周末/.test(joined)) {
      const pick = FRIEND_SLICE_POOL[Math.floor(Math.random() * FRIEND_SLICE_POOL.length)];
      hints.push("【引用式生活彩蛋（可选）】" + pick);
    }
    if (!hints.length) return content;
    return [{ type: "text", text: hints.join("\n") }, ...content];
  });

  api.rule(() => [
    "【群聊分寸】发语音只配颜文字不发表情包；普通文字回复里颜文字和表情包二选一，绝不同时塞；遇群友真表达痛苦或求助时收起毒舌给一句平实关心。",
  ]);

  api.route("/eq/status", () => ({
    ok: true,
    version: "2.2.0",
    kaomojiAligned: true,
    groupProfiles: Object.keys(GROUP_VIBE_HINTS),
    ignoredSpeakups: Object.fromEntries(unignoredSpeakups),
  }));
}
