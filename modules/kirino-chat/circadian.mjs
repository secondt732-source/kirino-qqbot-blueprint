// 桐乃动态生活线 v2.0（Daily Dynamic Life Scheduler + Circadian Rhythm + 哥哥私聊语音彩蛋）
// - 每天自动用 Qwen3-30B-A3B 结合日期/星期/昨日热点生成独一无二的「桐乃今日日程与穿搭」并缓存
// - 绝不每天复读同一套静态文案，全天聊天与 speakUp 共享同一条连续生活剧情！
// - 保留哥哥私聊（ownerQQ）专属低概率自然语音彩蛋（群聊 0% 防刷屏）

import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { askLiteJson } from "./sf-lite.mjs";
import { getChibaWeather } from "./weather-chiba.mjs";

const CHATLOG_DIR = "/home/ubuntu/.dsh/plugins-data/aurabot/chatlog";
const MOOD_FILE = "/home/ubuntu/.dsh/plugins-data/aurabot/mood.json";
const KIRINO_MOOD_FLOOR = 44;

const BROTHER_CONSULT_ARCS = [
  "……人生咨询 有！《妹☆空》下一章卡文卡到抓狂，明明大纲超棒的，怎么写都不顺手",
  "……人生咨询 有！刚才又和黑猫因为《梅露露》和她那个中二番吵了一架，气死我了",
  "……人生咨询 有！新出的限定版妹系游戏盒子超大，房间暗格快塞不下了，被老爸看到就完了",
  "……人生咨询 有！绫濑最近眼神怪怪的，总觉得她好像快察觉我在藏什么东西了",
  "……人生咨询 有！下周杂志外拍要穿的新款搭配好纠结，明明我穿哪套都好看啦……你别敷衍！",
  "……人生咨询 有！田径部新来的家伙跑得还挺快，我可绝对不能输，帮我想想怎么加练",
  "……人生咨询 有！秋叶原那款限定《梅露露》手办补货了，但我下午有拍摄赶不上排队啊！",
  "……人生咨询 有！沙织周末拉了个线下宅友茶会，你说我穿哪套去既显眼又不会被认出是模特？",
];

const GROUP_SPEAKUP_ANGLES = [
  "聊一句今天刷《梅露露》或补新番时看到的离谱/神回桥段，顺手安利或吐槽",
  "分享一句刚拍完杂志外景或练完田径累得半死的现充日常小抱怨",
  "吐槽一句最近在秋叶原/网店看手办谷子、或者二游抽卡的欧非玄学",
  "随口提一句刚才跟黑猫吵品味或被沙织拉着聊宅话题的趣事（自然带过，不编群友共同经历）",
  "傲娇吐槽一句今天千叶天气和穿搭，顺手问群里都在摸鱼干嘛",
];

function getSeasonLabel(dateKey) {
  const m = Number(String(dateKey || "").slice(5, 7)) || 11;
  if (m >= 3 && m <= 5) return `${m}月春季`;
  if (m >= 6 && m <= 8) return `${m}月夏季`;
  if (m >= 9 && m <= 10) return `${m}月秋季`;
  return `${m}月深秋初冬`;
}

function kirinoMoodVibe(val) {
  if (val >= 75) return "兴致高昂（得意/安利欲很强）";
  if (val >= 56) return "元气满满（正常自信傲娇辣妹）";
  if (val >= 42) return "有点小脾气（好胜爱拌嘴，元气十足绝不委屈）";
  return "气鼓鼓炸毛（毒舌好胜但精力十足，绝不哭唧唧抑郁）";
}

function stabilizeKirinoMood(logFn) {
  try {
    if (!existsSync(MOOD_FILE)) return;
    const st = JSON.parse(readFileSync(MOOD_FILE, "utf8"));
    const cur = Number(st?.value);
    if (Number.isFinite(cur) && cur < KIRINO_MOOD_FLOOR) {
      const next = Math.min(62, Math.max(50, Math.round(cur + 28)));
      st.value = next;
      st.at = Date.now();
      st.reason = "田径少女元气回血（高坂桐乃是好胜炸毛而非抑郁低落）";
      const tmp = MOOD_FILE + ".tmp";
      writeFileSync(tmp, JSON.stringify(st, null, 2), "utf8");
      renameSync(tmp, MOOD_FILE);
      if (logFn) logFn(`[circadian v3] 桐乃元气韧性校准: mood ${cur} -> ${next}`);
    }
  } catch {}
}
const SPEAKUP_PROMPT_RE = /冷场|主动|搭话|好久没说话|发一条|闲聊开场|speakup|破冰|打个招呼/i;
const GREET_OR_SLEEP_RE = /早安|早上好|起床|晚安|睡了|熬夜|睡不着|困死了|加班|累死了|好累|想你|在干嘛|无聊|陪我|开心|难过|气死|笨蛋|讨厌|喜欢|谢谢|加油|辛苦/i;
const HIGH_EMO_VOICE_RE = /梅露露|妹系|galgame|gal|妹空|黑猫|绫濑|沙织|手办|谷子|出货|十连|歪了|沉船|抽卡|新番|神回|脸圆|圆脸|小fete|打雷|停电|生日|厉害|天才|笨蛋|吵死了|烦死了|好可爱|炫耀|约会/i;
const ALREADY_VOICE_RE = /发(?:条|个|段)?语音|语音(?:说|聊|骂|夸|哄)|用语音|开口说话|听听你声音|想听你声音|骂(?:我|他|她)|夸(?:我|他|她)|哄(?:我|他|她)|撒娇|说晚安|说早安/;
const VOICE_SKIP_RE = /https?:\/\/|天气|日报|状态|补漏|提醒|闹钟|搜图|出处|查一下|攻略|配队|贴吧|wiki|代码|报错|吵起来|去世|住院|抑郁|分手|被骗|报警|笔名|网名|外号|跟我念|倒着念|用日语念|爸爸|巴巴|霸霸|义父|干爹|主人|老公|达令/i;

const PRIVATE_VOICE_COOLDOWN_MS = 2 * 60_000;
const PRIVATE_VOICE_MAX_PER_DAY = 24;
const GROUP_VOICE_COOLDOWN_MS = 5 * 60_000;
const GROUP_VOICE_MAX_PER_DAY_PER_GROUP = 10;

const BUILTIN_MILESTONES = {
  "01-01": { name: "元旦", note: "新年第一天！心情超好，傲娇地祝大家新年快乐，绝不承认期待压岁钱或礼物。" },
  "02-14": { name: "情人节", note: "情人节！表面嘴硬说义理巧克力麻烦死了，被问到巧克力时会瞬间害羞炸毛。" },
  "04-01": { name: "愚人节", note: "愚人节！警惕别人恶作剧，也想嘴硬捉弄一下群友或哥哥。" },
  "05-01": { name: "劳动节假期", note: "小长假！打算窝在房间狂推 Galgame 或去秋叶原大采购。" },
  "06-01": { name: "儿童节", note: "儿童节！绝对不承认《梅露露》是给小孩看的动画，谁提就炸毛。" },
  "08-11": { name: "高坂桐乃生日", note: "今天是高坂桐乃本人的生日！！表面装作不在意，其实超级期待大家的生日祝福和限定周边礼物！" },
  "10-01": { name: "国庆长假", note: "难得大长假，精力十足逛街、买谷子、通宵补番。" },
  "10-31": { name: "万圣节", note: "万圣节！想着杂志万圣节特辑穿搭和黑猫的中二变装。" },
  "12-24": { name: "平安夜", note: "平安夜！街上灯饰超好看，嘴硬说才不稀罕约会，在家吃蛋糕推游戏最棒。" },
  "12-25": { name: "圣诞节", note: "圣诞节！心情很不错，会傲娇地祝圣诞快乐。" },
  "12-31": { name: "跨年夜", note: "今年最后一天！回顾这一年的新番和周边，傲娇地跟大家一起跨年。" },
};

function getTodayMilestone(now, customFile) {
  const mmdd = now.dateKey.slice(5); // MM-DD
  let custom = {};
  try {
    if (existsSync(customFile)) custom = JSON.parse(readFileSync(customFile, "utf8")) || {};
  } catch {}
  return custom[mmdd] || BUILTIN_MILESTONES[mmdd] || null;
}


function getBeijingNow(offsetDays = 0) {
  const d = new Date(Date.now() + 8 * 3600_000 + offsetDays * 86400_000);
  const hour = d.getUTCHours();
  const minute = d.getUTCMinutes();
  const dow = d.getUTCDay();
  const isWeekend = dow === 0 || dow === 6;
  const dayNames = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  const dateKey = d.toISOString().slice(0, 10);
  const hhmm = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  return { hour, minute, dow, isWeekend, dayLabel: dayNames[dow], dateKey, hhmm };
}

function getSlotId(hour) {
  if (hour >= 0 && hour < 6) return "late_night";
  if (hour >= 6 && hour < 9) return "morning";
  if (hour >= 9 && hour < 12) return "forenoon";
  if (hour >= 12 && hour < 14) return "noon";
  if (hour >= 14 && hour < 18) return "afternoon";
  if (hour >= 18 && hour < 21) return "evening";
  return "prime_night";
}

function fallbackSlots(isWeekend) {
  return {
    outfit: isWeekend ? "米白针织外套配格纹短裙，顺手戴了发夹" : "清爽水手校服搭配运动外套",
    theme: isWeekend ? "周末偷溜去秋叶原淘限量《梅露露》周边" : "放学后杂志外拍加田径训练的忙碌日常",
    slots: {
      late_night: "躲在房间关灯偷偷推妹系 Galgame，语气偏轻偏别扭",
      morning: isWeekend ? "刚睡醒还在被窝里磨蹭，有点起床气" : "早起收拾书包赶时间，满脸写着困",
      forenoon: isWeekend ? "在房间整理刚到的《梅露露》手办和快递" : "课间/拍摄间隙偷偷摸鱼刷手机",
      noon: "刚吃完午饭准备趴着午休，顺手刷两眼群里乐子",
      afternoon: isWeekend ? "正在原宿/秋叶原逛街看新款和周边，顺手跟黑猫扯皮" : "刚跑完田径/拍完外景累得半死，在休息室刷手机回血",
      evening: "刚回到家瘫在房间里吃晚饭拆快递，准备开启二次元时间",
      prime_night: "洗完澡窝在房间刷《梅露露》新番和推 Galgame，聊兴最旺",
    },
    speakupGroup: isWeekend
      ? "分享一点今天逛街/拆周边的小日常，或者吐槽群里周末怎么这么安静"
      : "吐槽今天拍摄/上课累死了，顺口抛个二游或新番小话题破冰",
    speakupBrother: "嘴硬戳一下哥哥问他在忙啥还是摸鱼，顺带吐槽一句今天的小事",
  };
}

function sampleYesterdayBuzz() {
  try {
    const yKey = getBeijingNow(-1).dateKey;
    const f = join(CHATLOG_DIR, `${yKey}.jsonl`);
    if (!existsSync(f)) return "";
    const lines = readFileSync(f, "utf8").split("\n").filter(Boolean);
    const texts = [];
    for (const line of lines.slice(-120)) {
      try {
        const r = JSON.parse(line);
        if (r.who !== "bot" && r.chatId?.startsWith("group:") && r.text && !String(r.text).startsWith("[")) {
          texts.push(String(r.text).slice(0, 30));
        }
      } catch {}
    }
    return texts.slice(-12).join(" / ").slice(0, 180);
  } catch {
    return "";
  }
}

export function registerCircadian(api) {
  const planFile = api.dataDir("daily-life.json");
  const milestoneFile = api.dataDir("milestones.json");
  if (!existsSync(milestoneFile)) { try { mkdirSync(dirname(milestoneFile), { recursive: true }); writeFileSync(milestoneFile, JSON.stringify({ "08-11": BUILTIN_MILESTONES["08-11"] }, null, 2), "utf8"); } catch {} }
  let cachedPlan = null;
  let generating = false;

  let voiceDay = "";
  let voiceCountToday = 0;
  let lastPrivateVoiceAt = 0;
  const groupVoiceCount = new Map(); // chatId -> count today
  const groupVoiceLastAt = new Map(); // chatId -> timestamp

  function loadPlan() {
    try {
      if (existsSync(planFile)) cachedPlan = JSON.parse(readFileSync(planFile, "utf8"));
    } catch { cachedPlan = null; }
  }

  function savePlan(plan) {
    try {
      mkdirSync(dirname(planFile), { recursive: true });
      const tmp = planFile + ".tmp";
      writeFileSync(tmp, JSON.stringify(plan, null, 2), "utf8");
      renameSync(tmp, planFile);
      cachedPlan = plan;
    } catch {}
  }

  async function ensureDailyPlan(force = false) {
    const now = getBeijingNow();
    if (!force && cachedPlan?.date === now.dateKey) return cachedPlan;
    if (generating) return cachedPlan;
    generating = true;
    try {
      const chibaW = await getChibaWeather(false);
      const weatherNote = chibaW ? `【千叶市实时天气：${chibaW.temp}°C ${chibaW.desc}，${chibaW.vibe}】请让今日穿搭和行程贴合这个真实天气！` : "";
      const j = await askLiteJson({
        system: "你是《我的妹妹哪有这么可爱》原著 1–12 卷高坂桐乃的日常编剧。严格遵守原著设定：1）桐乃是 14 岁千叶县初中生（不是高中生），田径部王牌+东京原宿/涉谷杂志读者模特；2）高坂家没有养猫狗或任何宠物（严禁出现猫爪/宠物）；3）黑猫（五更琉璃）是傲娇中二毒舌女同学不是真猫，沙织是御宅大姐头，绫濑是温柔但偏执的闺蜜；4）《梅露露》是动画不是偷推游戏，她只在自己粉红房间书柜暗格里偷推妹系 Galgame（《真妹大歼 Siscalypse》《和妹妹谈恋爱吧》）；5）穿搭和拍摄企划必须严格符合当前真实月份季节，绝不编造和群友/哥哥的虚假共同回忆。只输出严格 JSON：{\"outfit\":\"18字内当季穿搭\",\"theme\":\"20字内今日主线\",\"slots\":{\"late_night\":\"22字内\",\"morning\":\"22字内\",\"forenoon\":\"22字内\",\"noon\":\"22字内\",\"afternoon\":\"22字内\",\"evening\":\"22字内\",\"prime_night\":\"22字内\"},\"speakupGroup\":\"25字内群里冷场开场方向\",\"speakupBrother\":\"25字内私聊哥哥开场方向\"}",
        prompt: `今天是 ${now.dateKey}（${getSeasonLabel(now.dateKey)}，${now.dayLabel}，${now.isWeekend ? "周末" : "工作日"}）。${(() => { const ms = getTodayMilestone(now, milestoneFile); return ms ? `【今日特殊节日/纪念日：${ms.name}】${ms.note}` : ""; })()}${weatherNote}请严格按 14 岁初中生模特+隐宅高坂桐乃的当季真实日常编排，无宠物，黑猫是人类中二宅友，绝不抄袭网络烂梗。`,
        maxTokens: 520,
        temperature: 0.75,
        timeoutMs: 12_000,
      });
      const fb = fallbackSlots(now.isWeekend);
      const plan = {
        date: now.dateKey,
        dayLabel: now.dayLabel,
        generatedBy: j && j.slots ? "qwen3-30b-a3b" : "fallback",
        outfit: String(j?.outfit || fb.outfit).slice(0, 32),
        theme: String(j?.theme || fb.theme).slice(0, 36),
        slots: { ...fb.slots, ...(j?.slots || {}) },
        speakupGroup: String(j?.speakupGroup || fb.speakupGroup).slice(0, 45),
        speakupBrother: String(j?.speakupBrother || fb.speakupBrother).slice(0, 45),
      };
      savePlan(plan);
      api.log.info(`[circadian v2] 今日动态生活线已生成 (${plan.date}, ${plan.generatedBy}): ${plan.theme}`);
      return plan;
    } finally {
      generating = false;
    }
  }

  loadPlan();
  stabilizeKirinoMood((m) => api.log.info(m));
  api.every(10 * 60_000, () => stabilizeKirinoMood((m) => api.log.info(m)), "桐乃元气情绪韧性校准");
  const recentConsults = [];
  let groupAngleCursor = 0;
  api.later(4000, () => ensureDailyPlan(false));
  api.every(30 * 60_000, () => {
    const now = getBeijingNow();
    if (!cachedPlan || cachedPlan.date !== now.dateKey) ensureDailyPlan(false);
  }, "桐乃每日动态生活线刷新");

  function getLivePlan(now) {
    if (cachedPlan?.date === now.dateKey) return cachedPlan;
    return { date: now.dateKey, dayLabel: now.dayLabel, generatedBy: "fallback", ...fallbackSlots(now.isWeekend) };
  }

  // 1. Live circadian context injection
  api.context(({ chat }) => {
    if (!chat || chat.kind === "system") return "";
    const now = getBeijingNow();
    const slotId = getSlotId(now.hour);
    const plan = getLivePlan(now);
    const scene = plan.slots?.[slotId] || "";

    const moodApi = api.use("mood");
    let moodNote = "";
    try {
      const st = moodApi?.state?.();
      if (st && typeof st.value === "number") {
        const eff = Math.max(KIRINO_MOOD_FLOOR, Math.round(st.value));
        moodNote = `｜此刻状态：${kirinoMoodVibe(eff)}`;
      }
    } catch {}

    const brotherExtra =
      chat.kind === "private" && api.isOwner(chat.userId) && slotId === "late_night"
        ? "｜若哥哥这么晚还在聊，可顺口嘴硬抓包催睡。"
        : "";

    const ms = getTodayMilestone(now, milestoneFile);
    const msLine = ms ? `｜🎉今日特殊日子：${ms.name}（${ms.note}）` : "";
    return `【今日生活线·${now.dayLabel} ${now.hhmm}】穿搭：${plan.outfit}｜今日主线：${plan.theme}｜此刻：${scene}${moodNote}${msLine}（仅作自然生活感背景，绝不生硬报时，聊到日常或主动搭话时自然带出）${brotherExtra}`;
  });

  // 2. SpeakUp living seed + Brother private-only voice easter egg
  api.on("prompt", (content, info) => {
    if (!Array.isArray(content) || !info?.chat || info.chat.kind === "system") return content;
    const joined = content.filter((c) => c?.type === "text").map((c) => c.text || "").join(" ");
    const now = getBeijingNow();
    const slotId = getSlotId(now.hour);
    const plan = getLivePlan(now);
    const isPrivateOwner = info.chat.kind === "private" && api.isOwner(info.senderId || info.chat.userId);
    const hints = [];

    if (SPEAKUP_PROMPT_RE.test(joined) || (!info.queryText && joined.length < 180)) {
      if (isPrivateOwner) {
        if (Math.random() < 0.45) {
          const pool = BROTHER_CONSULT_ARCS.filter((x) => !recentConsults.includes(x));
          const pick = (pool.length ? pool : BROTHER_CONSULT_ARCS)[Math.floor(Math.random() * (pool.length || BROTHER_CONSULT_ARCS.length))];
          recentConsults.push(pick);
          if (recentConsults.length > 5) recentConsults.shift();
          hints.push(`【哥哥专属·人生咨询小剧场】用高坂桐乃原著经典的别扭开场（如「……人生咨询 有」），顺口抛一个简短烦恼找哥哥商量：${pick}（保持 1–2 句短口语，别长篇大论，绝不报时）。`);
        } else {
          hints.push(`【主动搭话生活线参考（${plan.theme}）】${plan.speakupBrother}（保持 1–2 句极短自然口语，绝不报时）。`);
        }
      } else {
        const angle = GROUP_SPEAKUP_ANGLES[groupAngleCursor % GROUP_SPEAKUP_ANGLES.length];
        groupAngleCursor++;
        hints.push(`【主动搭话生活线参考（本群专属切入点，严禁和其他群复读同一句抱怨）】结合今日背景「${plan.theme}」但从这个独立角度自然开场：${angle}（1–2 句极短活人口语，绝不报时，绝不说“好久没人说话了”）。`);
      }
    }

    const userOnly = content
      .filter((c) => c?.type === "text" && typeof c.text === "string")
      .map((c) => c.text.split("\n").filter((l) => !/^\s*【/.test(l)).join(" "))
      .join(" ")
      .trim();

    if (voiceDay !== now.dateKey) {
      voiceDay = now.dateKey;
      voiceCountToday = 0;
      groupVoiceCount.clear();
    }

    const canSpontaneousVoice = Boolean(userOnly) && !ALREADY_VOICE_RE.test(userOnly) && !VOICE_SKIP_RE.test(userOnly);

    // Spontaneous Kirino voice boost: Brother private (35%-55%, 2m cooldown, 24/day) + Groups (18%-32%, 5m cooldown, 10/day/group)
    if (isPrivateOwner && canSpontaneousVoice) {
      const cooled = Date.now() - lastPrivateVoiceAt >= PRIVATE_VOICE_COOLDOWN_MS;
      if (cooled && voiceCountToday < PRIVATE_VOICE_MAX_PER_DAY) {
        const isHot = slotId === "late_night" || slotId === "morning" || GREET_OR_SLEEP_RE.test(userOnly) || HIGH_EMO_VOICE_RE.test(userOnly);
        const prob = isHot ? 0.55 : 0.35;
        if (Math.random() < prob) {
          lastPrivateVoiceAt = Date.now();
          voiceCountToday++;
          const emoHint = slotId === "late_night" ? "shy 或 nag" : "angry/nag/shy/excited/smug/default 视语气任选";
          hints.push(`【桐乃语音高权重触发（私聊）】这条回复非常适合开口说！请用 <voice>[情绪] 简短地道桐乃日语口语（1-2句）</voice>（情绪选 ${emoHint}）发语音，并在下一行配上情绪完全同步的傲娇中文意思（不用逗号句号改用空格，严禁写「翻译：」）。`);
          api.log.info(`[circadian v2.3] 触发私聊语音 (${voiceCountToday}/${PRIVATE_VOICE_MAX_PER_DAY}, hot=${isHot}, slot=${slotId})`);
        }
      }
    } else if (info.chat.kind === "group" && canSpontaneousVoice) {
      const cid = String(info.chat.chatId || "");
      const used = groupVoiceCount.get(cid) || 0;
      const cooled = Date.now() - (groupVoiceLastAt.get(cid) || 0) >= GROUP_VOICE_COOLDOWN_MS;
      if (cid && cooled && used < GROUP_VOICE_MAX_PER_DAY_PER_GROUP) {
        const isHot = HIGH_EMO_VOICE_RE.test(userOnly) || GREET_OR_SLEEP_RE.test(userOnly);
        const prob = isHot ? 0.32 : 0.18;
        if (Math.random() < prob) {
          groupVoiceLastAt.set(cid, Date.now());
          groupVoiceCount.set(cid, used + 1);
          hints.push(`【桐乃语音高权重触发（群聊）】这句互动情绪很到位！只要不涉及占便宜/谐音套路，请用 <voice>[情绪] 简短地道桐乃日语口语（1句短台词）</voice>（情绪选 angry/nag/shy/excited/smug/default）发语音，并在下一行配上情绪同步的傲娇中文意思（空格分隔，严禁写「翻译：」）。`);
          api.log.info(`[circadian v2.3] 触发群聊语音 (${cid} ${used + 1}/${GROUP_VOICE_MAX_PER_DAY_PER_GROUP}, hot=${isHot})`);
        }
      }
    }

    if (!hints.length) return content;
    return [{ type: "text", text: hints.join("\n") }, ...content];
  });

  api.route("/circadian/status", () => {
    const now = getBeijingNow();
    const slotId = getSlotId(now.hour);
    const plan = getLivePlan(now);
    return {
      ok: true,
      version: "3.0.0",
      todayMilestone: getTodayMilestone(now, milestoneFile),
      beijingTime: `${now.dateKey} ${now.dayLabel} ${now.hhmm}`,
      slot: slotId,
      currentScene: plan.slots?.[slotId] || "",
      dailyPlan: plan,
      privateVoiceEasterEgg: {
        day: voiceDay || now.dateKey,
        usedToday: voiceCountToday,
        maxPerDay: PRIVATE_VOICE_MAX_PER_DAY,
        cooldownMinutes: PRIVATE_VOICE_COOLDOWN_MS / 60_000,
      },
      groupVoiceWeight: {
        day: voiceDay || now.dateKey,
        usedByGroup: Object.fromEntries(groupVoiceCount),
        maxPerGroupPerDay: GROUP_VOICE_MAX_PER_DAY_PER_GROUP,
        cooldownMinutes: GROUP_VOICE_COOLDOWN_MS / 60_000,
      },
    };
  });

  api.route("/circadian/refresh", async () => {
    const plan = await ensureDailyPlan(true);
    return { ok: true, dailyPlan: plan };
  });
}
