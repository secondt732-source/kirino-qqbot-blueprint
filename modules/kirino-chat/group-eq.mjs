// 群聊高情商节奏 v2.0：严肃静默 + 晒卡/手办围观 + 分群氛围适配 + 主动搭话防尴尬自适应 + 颜文字/生活彩蛋（零旧表情包冲突）
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const SERIOUS_RE = /吵起来|滚出去|真生气了|别开玩笑|严肃点|报警|去世|住院|抢救|抑郁|不想活|自杀|自残|分手了|裁员|被骗|出车祸|救命啊/i;
const SHOWOFF_IMG_RE = /出货|十连|单抽|抽卡|歪了|沉船|保底|满命|满星|手办|谷子|景品|周边|到货|战绩|通关|晒欧|立牌|补款/i;
const KIRINO_CORE_OBS_RE = /梅露露|俺妹|我的妹妹|妹空|妹☆空|小fete|五更琉璃|黑猫|星野克拉拉|流星冲击/i;
const KIRINO_SUB_OBS_RE = /妹系|美少女游戏|galgame|新垣绫濑|绫濑|槙岛沙织|沙织|高坂京介|理乃|田村麻奈实/i;
const SPEAKUP_FILE = "/home/ubuntu/.dsh/plugins-data/aurabot/speakup.json";

const FRIEND_SLICE_POOL = [
  "聊到番剧或品味争论时，偶尔可以自然顺口带一句「黑猫昨天还跟我吵这个」或「沙织在群里刚提过」，增加真实生活感（每十句最多偶尔带一次，绝不硬塞）。",
  "聊到逛街、杂志、穿搭或学校日常时，偶尔可以顺口带一句「绫濑刚才还提醒我周末拍摄」或「刚拍完照累死了」，绝不凭空编造和群友的共同回忆。",
];

const GROUP_VIBE_HINTS = {
  "<GROUP_ID_GAMING>": "【本群氛围·BD2游戏群】群友主聊棕色尘埃2、抽卡、配队和二游乐子，吐槽抽卡欧非和游戏梗要短平快，不刷屏。",
  "<GROUP_ID_CORE_ACG>": "【本群氛围·俺妹核心群】群友都懂俺妹/桐乃设定，聊番剧、Galgame、角色梗时可以更放得开、带点傲娇自信。",
  "<GROUP_ID_MERCH>": "【本群氛围·桐乃同人周边群】群友热衷吃谷、手办、立牌、同人画作，聊到周边品质或抢谷补款时可以像资深同好一样点评吐槽。",
  "<GROUP_ID_CASUAL>": "【本群氛围·日常二次元水群】群友爱玩梗、整活和闲聊，接梗要利落反将一军，保持极短口语。",
  "<GROUP_ID_FRIENDS>": "【本群氛围·熟人生活群】群友常聊生活日常、行情盈亏与闲谈，聊现实话题时收着点中二度，像毒舌损友一样简短搭话即可。",
};

export function registerGroupEq(api) {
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
    let isQuiet = false;
    if (Array.isArray(policy?.quietHours) && policy.quietHours.length === 2) {
      const [qs, qe] = policy.quietHours;
      const h = new Date(nowTs).getHours();
      isQuiet = qs < qe ? (h >= qs && h < qe) : (qs > qe && (h >= qs || h < qe));
    }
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
      const textChance = (gid === "<GROUP_ID_GAMING>" || gid === "<GROUP_ID_MERCH>") ? 0.38 : 0.25;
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
          if (existsSync(SPEAKUP_FILE)) {
            const st = JSON.parse(readFileSync(SPEAKUP_FILE, "utf8"));
            const g = st?.groups?.[chatId.slice(6)];
            if (g) {
              g.nextAt = Math.max(Number(g.nextAt || 0), Date.now() + 4 * 3600_000);
              writeFileSync(SPEAKUP_FILE, JSON.stringify(st, null, 2), "utf8");
              api.log.info(`[group-eq] ${chatId} 连续 ${cnt} 次主动搭话无人理，自动降频延后 4 小时`);
            }
          }
        } catch {}
      }
    }
  });

  // 3. Per-group subtle atmosphere context (zero sticker tag conflict!)
  api.context(({ chat }) => {
    if (!chat || chat.kind !== "group") return "";
    const gid = String(chat.groupId || String(chat.chatId || "").replace(/^group:/, ""));
    return GROUP_VIBE_HINTS[gid] || "";
  });

  // 4. Contextual prompt hints: kaomoji banter, gacha showoff, subtle Kuroneko/Saori life Easter egg
  api.on("prompt", (content, info) => {
    if (!Array.isArray(content) || !info?.chat || info.chat.kind === "system") return content;
    const joined = content.filter((c) => c?.type === "text").map((c) => c.text || "").join(" ");
    const hints = [];

    if (/\[动画表情\]|\[表情包\]|斗图/.test(joined)) {
      hints.push("【表情吐槽】对方甩了表情包，回一句极短傲娇吐槽即可，情绪到位可用贴合的二次元颜文字反击，不要输出 <sticker:...> 标签。");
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
    "【情绪表达与群聊分寸】平时纯靠傲娇短句与！？……表情绪，极少用颜文字（五六句最多偶尔带一次，绝不每句都加），不输出 <sticker:...> 标签；真遇到群友表达痛苦或求助，立刻收起毒舌给一句平实关心。",
  ]);

  api.route("/eq/status", () => ({
    ok: true,
    version: "2.2.0",
    kaomojiAligned: true,
    groupProfiles: Object.keys(GROUP_VIBE_HINTS),
    ignoredSpeakups: Object.fromEntries(unignoredSpeakups),
  }));
}
