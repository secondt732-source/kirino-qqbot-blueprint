// 桐乃双面活人时间线 v4.0.0（8时段流动感 + 工作日哥哥互动要素 + 跨天延续 + 元气情绪韧性 + L0表世界保护 + 语音高权重）
// - 严格遵守原著 1–12 卷：14岁千叶初中生 + 田径部 + 东京原宿/涉谷读者模特 + 隐宅不直播 + 无宠物
// - 自动融合：昨日手账 carryover + 4条生活长线 + 日本校历/季节事件 + 千叶真实天气
// - 每时段结构化 { place, activity, brotherHook }，注入「刚才 → 此刻 → 晚点」时间流动感，并直连 kirino_take_selfie

import { aurabotPath } from "./runtime.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { askLiteJson } from "./sf-lite.mjs";
import { inTimeWindow, timeWindows } from "./time-windows.mjs";
import { classifyOutboundMode } from "./outbound-mode.mjs";
import { wantsSpace, correctsTurn } from "./turn-intent.mjs";
import { registerOwnerSpeakup } from "./owner-speakup.mjs";
import { VOICE_REPLY_HINT, voiceReplySettings } from "./voice-replies.mjs";
import { localSceneTime, schoolDay, transitionHint } from "./scene-clock.mjs";

const KIRINO_MOOD_FLOOR = 44;
const continuityEnabled = (cfg) => cfg.ext?.["kirino-chat"]?.lifeContinuityV2Enabled === true;
const PUBLIC_TOPICS = [
  "聊近期动画或作品口味，不假设看过具体作品",
  "聊穿搭或运动的喜好，不叙述当天发生的事",
  "聊手办周边或游戏感兴趣的类型，不编造购买经历",
  "顺着群里最近的话题发表一个简短的看法",
];
const SURFACE_TOPICS = [
  "聊穿搭、颜色或季节偏好",
  "聊运动或普通日常兴趣，不编造当天经历",
  "顺着群里最近的话题说一句，保持公开礼貌",
];

const SLOT_ORDER = [
  "early_morning",
  "morning_class",
  "noon_break",
  "afternoon",
  "evening_home",
  "otaku_prime",
  "late_night",
  "deep_sleep",
];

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


function getMergedConsultArcs(api) {
  const communityPackFile = aurabotPath(api, "modules-data", "community-contrib", "community-pack.json");
  try {
    if (existsSync(communityPackFile)) {
      const pack = JSON.parse(readFileSync(communityPackFile, "utf8"));
      if (Array.isArray(pack?.extraConsultArcs) && pack.extraConsultArcs.length) {
        return [...BROTHER_CONSULT_ARCS, ...pack.extraConsultArcs.filter((x) => typeof x === "string" && x.trim())];
      }
    }
  } catch {}
  return BROTHER_CONSULT_ARCS;
}

const GROUP_SPEAKUP_ANGLES = [
  "聊一句今天刷《梅露露》或补新番时看到的离谱/神回桥段，顺手安利或吐槽",
  "分享一句刚拍完杂志外景或练完田径累得半死的现充日常小抱怨",
  "吐槽一句最近在秋叶原/网店看手办谷子、或者二游抽卡的欧非玄学",
  "随口提一句刚才跟黑猫吵品味或被沙织拉着聊宅话题的趣事（自然带过，不编群友共同经历）",
  "傲娇吐槽一句今天千叶天气和穿搭，顺手问群里都在摸鱼干嘛",
];

const KNOWN_L2_GROUPS = new Set(["<GROUP_ID_6>", "<GROUP_ID_4>", "<GROUP_ID_1>", "<GROUP_ID_5>", "<GROUP_ID_2>", "<GROUP_ID_3>"]);
const SURFACE_SPEAKUP_ANGLES = [
  "开朗自然地分享一句刚拍完杂志外景或练完田径有点小累但挺充实的日常",
  "随口聊聊今天千叶的天气、穿搭或者路过甜品店看到的新品，顺便问大家今天在忙什么",
  "礼貌元气地聊一句放学/周末的休闲计划，保持表世界时尚少女形象，绝不提宅话题",
];

const OOC_FORBIDDEN_RE = /直播|vlog|阳台.*拍|晨间瑜伽|瑜伽|猫爪|遛狗|撸猫|铲屎|宠物|高中生|高一|高二|高三|大学|宿舍|住校/i;
const NON_TEACHING_SCHOOL_RE = /教室|上课|课间|早读|自习室|放学|下课|听课|便当.*同学/;
const PRECISE_ROUTINE_RE = /(?:[0-9０-９]{1,2}[:：][0-9０-９]{2}|[0-9０-９一二三四五六七八九十]{1,3}\s*(?:点(?:半|整)?|公里|千米|米|分钟|小时))/;
function validPlanText(text, noClasses) {
  return !OOC_FORBIDDEN_RE.test(text) && !PRECISE_ROUTINE_RE.test(text) && !(noClasses && NON_TEACHING_SCHOOL_RE.test(text));
}

function getSeasonAndCalendar(dateKey) {
  const m = Number(String(dateKey || "").slice(5, 7)) || 11;
  const d = Number(String(dateKey || "").slice(8, 10)) || 15;
  let season = `${m}月深秋初冬`;
  if (m >= 3 && m <= 5) season = `${m}月春季`;
  else if (m >= 6 && m <= 8) season = `${m}月夏季`;
  else if (m >= 9 && m <= 10) season = `${m}月秋季`;

  let cal = "平常学期周";
  if ((m === 11 && d >= 20) || (m === 12 && d <= 12)) cal = "二学期期末考复习期 & 原宿初冬灯饰 & 冬CM筹备倒计时";
  else if (m === 12 && d >= 13 && d <= 25) cal = "圣诞季街头灯饰 & 寒假前夕 & 杂志圣诞冬装特辑";
  else if (m === 12 && d >= 26) cal = "寒假 & 冬CM同人展狂欢 & 年末倒计时";
  else if (m === 1 && d <= 8) cal = "寒假新年初诣 & 压岁钱买限定周边";
  else if (m === 2 && d >= 8 && d <= 16) cal = "情人节前夕（嘴硬说才不稀罕送巧克力）";
  else if (m === 3 && d >= 20) cal = "春假出游与春季杂志特辑";
  else if (m === 4 && d <= 12) cal = "新学期开学 & 4月8日高坂桐乃生日季";
  else if (m === 7 && d >= 20 || m === 8) cal = "暑假 & 夏CM同人展";
  else if (m === 10 && d >= 20) cal = "秋季田径记录赛 & 万圣节杂志特辑";
  return { season, cal };
}

function kirinoMoodVibe(val) {
  if (val >= 75) return "兴致高昂（得意/安利欲很强）";
  if (val >= 56) return "元气满满（正常自信傲娇辣妹）";
  if (val >= 42) return "有点小脾气（好胜爱拌嘴，元气十足绝不委屈）";
  return "气鼓鼓炸毛（毒舌好胜但精力十足，绝不哭唧唧抑郁）";
}

function stabilizeKirinoMood(moodFile, logFn) {
  try {
    if (!existsSync(moodFile)) return;
    const st = JSON.parse(readFileSync(moodFile, "utf8"));
    const cur = Number(st?.value);
    if (Number.isFinite(cur) && cur < KIRINO_MOOD_FLOOR) {
      const next = Math.min(62, Math.max(50, Math.round(cur + 28)));
      st.value = next;
      st.at = Date.now();
      st.reason = "田径少女元气回血（高坂桐乃是好胜炸毛而非抑郁低落）";
      const tmp = moodFile + ".tmp";
      writeFileSync(tmp, JSON.stringify(st, null, 2), "utf8");
      renameSync(tmp, moodFile);
      if (logFn) logFn(`[circadian v4] 桐乃元气韧性校准: mood ${cur} -> ${next}`);
    }
  } catch {}
}

// A role schedule is background, not evidence of what already happened.
// Match the whole direct question, not a character's name or a quoted scene.
function dailyQuestion(text) {
  const q = text.trim().replace(/[啊呀啦呢吗吧？！?!。~～\s]+$/u, "")
    .replace(/^(?:喂|桐乃)[，,\s]*/u, "").replace(/^你/u, "");
  if (/^(?:为什么|怎么|咋)(?:这么晚|这么久|现在|才|一直|还|都|不|没|才肯|这么慢){1,4}回(?:我|消息|我消息)?$/u.test(q)) return "delay";
  if (/^(?:刚刚|刚才|今天|昨天|昨晚|上午|下午|晚上|之前)(?:你)?(?:都|又|在)?(?:做|干|忙|去|穿)(?:了)?(?:什么|啥|嘛|哪儿|哪里|哪)(?:去了|了|去)?$/u.test(q) ||
      /^(?:你)?(?:今天|下午|晚上)?(?:有|要|去)(?:训练|上课|拍摄|外拍|赶稿)(?:了)?$/u.test(q)) return "plan";
  if (/^(?:现在|这会儿?|今天)?(?:你)?(?:正在|在)?(?:(?:干|忙|做|穿)(?:什么|啥|嘛)|哪儿?|哪里|什么穿搭)$/u.test(q)) return "now";
  return "";
}

// Direct daily questions must not turn unverified virtual schedules into a
// factual account. Keep other conversation and character plans untouched.
export function guardDailyReply(reply, query, reliableScene = false) {
  const kind = dailyQuestion(String(query || ""));
  if (!kind || typeof reply !== "string") return reply;
  const pieces = reply.split(/(?<=[。！？!?])|\n+/u).map(x => x.trim()).filter(Boolean);
  const intent = /(?:想|打算|准备|计划|考虑|要不要|可以|想聊|想找)/u;
  const claim = /(?:刚(?:刚|才)?|昨晚|昨天|今天|这两天|在家|刚看到|才看到|没注意|忘了回|忙着|耽误|熬了|补番|打(?:了)?游戏|玩(?:了|过|两|一)?游戏|新买|买了|到了|到货|追了|看完|看了|刚看|赶稿|拍摄|跑步|训练|上课|放学|出去|逛街|吃饭|睡着)/u;
  const completed = /(?:刚(?:刚|才)?.{0,16}(?:完|了)|昨(?:晚|天)|已经|终于|完了|买了|到了|看了|熬了|归来|回来了)/u;
  const safe = pieces.filter(line => {
    if (kind === "now" && reliableScene) return !completed.test(line);
    return !claim.test(line) || ((kind === "now" || kind === "plan") && intent.test(line) && !completed.test(line));
  });
  if (safe.length === pieces.length) return reply;
  if (kind === "delay") return safe.length && safe[0].length <= 45 && /等|久|晚|回|继续|接着|刚才说到哪/u.test(safe[0]) ? safe[0] : "让你等久啦，接着说呗。";
  if (safe.length && safe.some(line => intent.test(line))) return safe.join(" ");
  if (kind === "now") return "想找点有意思的聊，你来得正好。";
  return "想找点好玩的聊聊，别光问我啦。";
}

const SPEAKUP_PROMPT_RE = /冷场|主动|搭话|好久没说话|发一条|闲聊开场|speakup|破冰|打个招呼/i;
const OWNER_SPEAKUP_RE = /^【系统提醒[^】]*】[^\n]*想主动找[^\n]*说点什么。这次的由头/;
const GREET_OR_SLEEP_RE = /早安|早上好|起床|晚安|睡了|熬夜|睡不着|困死了|加班|累死了|好累|想你|在干嘛|无聊|陪我|开心|难过|气死|笨蛋|讨厌|喜欢|谢谢|加油|辛苦/i;
const HIGH_EMO_VOICE_RE = /梅露露|妹系|galgame|gal|妹空|黑猫|绫濑|沙织|手办|谷子|出货|十连|歪了|沉船|抽卡|新番|神回|脸圆|圆脸|小fete|打雷|停电|生日|厉害|天才|笨蛋|吵死了|烦死了|好可爱|炫耀|约会/i;
const ALREADY_VOICE_RE = /发(?:条|个|段)?语音|语音(?:说|聊|骂|夸|哄)|用语音|开口说话|听听你声音|想听你声音|骂(?:我|他|她)|夸(?:我|他|她)|哄(?:我|他|她)|撒娇|说晚安|说早安/;
const VOICE_SKIP_RE = /https?:\/\/|天气|日报|状态|补漏|提醒|闹钟|搜图|出处|查一下|攻略|配队|贴吧|wiki|代码|报错|吵起来|去世|住院|抑郁|分手|被骗|报警|笔名|网名|外号|跟我念|倒着念|用日语念|爸爸|巴巴|霸霸|义父|干爹|主人|老公|达令/i;

const BUILTIN_MILESTONES = {
  "01-01": { name: "元旦", note: "新年第一天！心情超好，傲娇地祝大家新年快乐，绝不承认期待压岁钱或礼物。" },
  "02-14": { name: "情人节", note: "情人节！表面嘴硬说义理巧克力麻烦死了，被问到巧克力时会瞬间害羞炸毛。" },
  "04-01": { name: "愚人节", note: "愚人节！警惕别人恶作剧，也想嘴硬捉弄一下群友或哥哥。" },
  "06-01": { name: "儿童节", note: "儿童节！绝对不承认《梅露露》是给小孩看的动画，谁提就炸毛。" },
  "04-08": { name: "高坂桐乃生日", note: "今天是高坂桐乃本人的生日（4月8日白羊座）！！表面装作不在意，其实超级期待大家的生日祝福和限定周边礼物！" },
  "10-31": { name: "万圣节", note: "万圣节！想着杂志万圣节特辑穿搭和黑猫的中二变装。" },
  "12-24": { name: "平安夜", note: "平安夜！街上灯饰超好看，嘴硬说才不稀罕约会，在家吃蛋糕推游戏最棒。" },
  "12-25": { name: "圣诞节", note: "圣诞节！心情很不错，会傲娇地祝圣诞快乐。" },
  "12-31": { name: "跨年夜", note: "今年最后一天！回顾这一年的新番和周边，傲娇地跟大家一起跨年。" },
};

function getTodayMilestone(now, customFile) {
  const mmdd = now.dateKey.slice(5);
  let custom = {};
  try {
    if (existsSync(customFile)) custom = JSON.parse(readFileSync(customFile, "utf8")) || {};
  } catch {}
  return custom[mmdd] || BUILTIN_MILESTONES[mmdd] || null;
}

export function getSlotId(hour, windows = timeWindows()) {
  if (inTimeWindow(hour, windows.deepSleep)) return "deep_sleep";
  if (hour >= 6 && hour < 8) return "early_morning";
  if (hour >= 8 && hour < 12) return "morning_class";
  if (hour >= 12 && hour < 14) return "noon_break";
  if (hour >= 14 && hour < 18) return "afternoon";
  if (hour >= 18 && hour < 20) return "evening_home";
  if (hour >= 20 && hour < 23) return "otaku_prime";
  return "late_night";
}

export function replyScene(slot, { isWeekend, activity = "", ownerPrivate = false } = {}) {
  const nowDoing = activity.split(/[，,。；（(]|或|之后|收工后|拍完后/)[0];
  if (slot === "deep_sleep") return {
    filming: false, keepReply: true,
    hint: ownerPrivate ? "【此刻】迷糊带点起床气，短回一句顺口催睡" : "【此刻】困得有点迷糊，礼貌短回一句，顺口说早点休息",
  };
  if (slot === "late_night") return {
    filming: false, hint: ownerPrivate ? "【此刻】在被窝里，嘴硬时可漏半句真心话" : "【此刻】已经躺下，困倦地回一句短话",
  };
  if (/拍摄|外拍|棚拍|拍杂志|拍封面/.test(nowDoing) && !/拍完|结束|明天|安排|商量|准备|聊/.test(nowDoing)) {
    return { filming: true, hint: "【此刻】在拍摄，用公开礼貌语气短回，不接宅话题" };
  }
  if (/训练|冲刺|田径加练/.test(nowDoing) && !/练完|结束|明天|安排|准备/.test(nowDoing)) {
    return { filming: false, keepReply: true, hint: "【此刻】在训练，回一句短话，可顺口说正在忙" };
  }
  if ((!isWeekend && slot === "morning_class") || /正在上课|认真听课/.test(nowDoing)) {
    return { filming: false, keepReply: true, hint: "【此刻】在上课，回一句短话，可顺口说正在忙" };
  }
  return { filming: false, hint: "" };
}

function fallbackSlots(noClasses, dateKey) {
  const m = Number(String(dateKey || "").slice(5, 7)) || 11;
  const cold = m >= 11 || m <= 2;
  if (noClasses) {
    return {
      outfit: cold ? "浅蓝毛领冬装外套配米色围巾和短靴" : "浅黄荷叶边便服短装配轻薄针织外套",
      theme: "原宿杂志冬装外拍后顺路偷溜去秋叶原淘《梅露露》周边",
      slots: {
        early_morning: { place: "千叶高坂家卧室", activity: "缩在被窝里赖床，闹钟按掉两次", brotherHook: "才刚醒不准催我起床" },
        morning_class: { place: "千叶高坂家卧室", activity: "挑好出门穿搭、整理发夹顺便刷两眼新番情报", brotherHook: "出门前顺口嫌弃哥哥还在发呆" },
        noon_break: { place: "东京原宿竹下通咖啡店", activity: "和绫濑碰头喝热可可吃松饼，聊下午拍摄安排", brotherHook: "顺手炫耀今天穿搭超上镜" },
        afternoon: { place: "原宿/涉谷外景拍摄现场", activity: "完成杂志初冬特辑街头外拍，收工后偷偷绕去秋叶原看周边", brotherHook: "拍完累死了想顺口跟哥哥吐槽摄影师要求多" },
        evening_home: { place: "千叶高坂家客厅与卧室", activity: "提着购物袋回家吃晚饭，偷偷把战利品藏进房间暗格", brotherHook: "警告哥哥不准乱翻我刚带回来的袋子" },
        otaku_prime: { place: "房间", activity: "洗完澡拆刚买的周边、推暗格里的《真妹大歼》并写《妹☆空》", brotherHook: "写卡文或打到神回时想敲门找哥哥人生咨询" },
        late_night: { place: "关灯的卧室被窝", activity: "躲在被窝里偷偷刷手机和《梅露露》二创", brotherHook: "抓包哥哥还没睡，嘴硬催他早点滚去睡觉" },
        deep_sleep: { place: "千叶高坂家卧室", activity: "早就睡着了，被吵醒会迷迷糊糊发起床气", brotherHook: "迷糊嘟囔一句笨蛋大晚上的干嘛" },
      },
      speakupGroup: "刚从原宿和秋叶原逛完回来累死了，顺口问大家今天都在干嘛",
      speakupBrother: "刚到家拆战利品呢，喂你今天不会一整天都在摸鱼吧",
    };
  }
  return {
    outfit: cold ? "白色水手校服外搭米白针织开衫与深色围巾" : "清爽白色短袖水手校服配浅粉紫领巾",
    theme: "上学和田径训练，晚些再赶稿",
    slots: {
      early_morning: { place: "千叶住宅街与玄关", activity: "晨跑回来洗漱，准备出门上学", brotherHook: "在玄关撞见哥哥，嘴硬嫌他挡路顺便提醒别迟到" },
      morning_class: { place: "千叶市立初中教室", activity: "当全校模范生认真听课，课间偷偷看一眼手机", brotherHook: "课间摸鱼偷偷给哥哥发句短吐槽，叮嘱别打扰上课" },
      noon_break: { place: "学校教室窗边", activity: "和绫濑及同学们吃便当聊杂志新款，顺便刷手机", brotherHook: "午休顺口问哥哥午饭吃没，别随便拿泡面糊弄" },
      afternoon: { place: "学校操场田径部或涉谷摄影棚", activity: "放学后在田径部冲刺训练（或搭电车去东京杂志棚拍）累得半死", brotherHook: "训练/拍摄刚结束坐电车回家，顺口跟哥哥吐苦水或臭美" },
      evening_home: { place: "千叶高坂家餐桌与走廊", activity: "回到家吃晚饭、和哥哥在客厅拌两句嘴后回房洗澡", brotherHook: "晚饭后互相嫌弃两句，顺便问哥哥今天忙完没有" },
      otaku_prime: { place: "房间", activity: "学习结束，回房补番或赶《妹☆空》的稿", brotherHook: "遇到卡文或和黑猫吵完架，别扭地找哥哥「人生咨询」" },
      late_night: { place: "关灯的卧室被窝", activity: "躲在被窝里偷推游戏收尾或刷手机", brotherHook: "发现哥哥还在熬夜，嘴硬催睡却又忍不住多聊两句" },
      deep_sleep: { place: "千叶高坂家卧室", activity: "熟睡中，明天还要早起上学晨跑", brotherHook: "被吵醒迷迷糊糊吐槽一句笨蛋快睡" },
    },
    speakupGroup: "放学后训练加拍摄累死了，群里都在摸鱼干嘛呢",
    speakupBrother: "喂 忙完了没，今天累死了陪我聊两句",
  };
}

export function normalizeSlotObj(raw, fb, isWeekend = false) {
  if (raw && typeof raw === "object") {
    const place = String(raw.place || fb.place).trim().slice(0, 22);
    const activity = String(raw.activity || fb.activity).trim().slice(0, 38);
    const brotherHook = String(raw.brotherHook || fb.brotherHook).trim().slice(0, 34);
    const combined = `${place} ${activity} ${brotherHook}`;
    if (!validPlanText(combined, isWeekend)) return fb;
    return { place, activity, brotherHook };
  }
  if (typeof raw === "string" && raw.trim() && validPlanText(raw, isWeekend)) {
    return { place: fb.place, activity: raw.trim().slice(0, 38), brotherHook: fb.brotherHook };
  }
  return fb;
}

export function registerCircadian(api, lifeMem = null, { clock = Date.now, random = Math.random, experience } = {}) {
  const modern = (cfg = api.config()) => cfg.ext?.["kirino-chat"]?.sceneClockEnabled === true;
  const roleZone = (cfg) => modern(cfg) ? "Asia/Tokyo" : "Asia/Shanghai";
  const sceneTime = (at = clock(), cfg) => localSceneTime(at, roleZone(cfg));
  const interactionTime = (at = clock()) => localSceneTime(at, "Asia/Shanghai");
  const calendar = (now, cfg) => modern(cfg) ? schoolDay(now) : now.isWeekend ? "weekend" : "school";
  const sceneSlot = (now, cfg = api.config()) => getSlotId(now.hour, modern(cfg) ? undefined : timeWindows(cfg));
  const planFile = api.dataDir("daily-life.json");
  const milestoneFile = api.dataDir("milestones.json");
  if (!existsSync(milestoneFile)) {
    try {
      mkdirSync(dirname(milestoneFile), { recursive: true });
      writeFileSync(milestoneFile, JSON.stringify({ "04-08": BUILTIN_MILESTONES["04-08"] }, null, 2), "utf8");
    } catch {}
  }
  let cachedPlan = null;
  let generating = false;

  let voiceDay = "";
  let voiceCountToday = 0;
  let lastPrivateVoiceAt = 0;
  const groupVoiceCount = new Map();
  const groupVoiceLastAt = new Map();

  function loadPlan() {
    try {
      if (existsSync(planFile)) cachedPlan = JSON.parse(readFileSync(planFile, "utf8"));
    } catch { cachedPlan = null; }
  }

  function savePlan(plan) {
    try {
      mkdirSync(dirname(planFile), { recursive: true });
      const tmp = planFile + ".tmp";
      writeFileSync(tmp, JSON.stringify(plan, null, 2) + "\n", "utf8");
      renameSync(tmp, planFile);
      cachedPlan = plan;
    } catch {}
  }

  function currentPlan(now) {
    if (cachedPlan?.date !== now.dateKey) return null;
    if (cachedPlan.schemaVersion === 4 && cachedPlan.timeZone === roleZone()) return cachedPlan;
    // A Beijing plan for the same local date may remain visible until the Tokyo plan is generated.
    const type = calendar(now);
    if (cachedPlan.schemaVersion === 3 && interactionTime().dateKey === now.dateKey && (type === "school" || type === "weekend")) {
      return cachedPlan;
    }
    return null;
  }

  async function ensureDailyPlan(force = false) {
    const cfg = api.config();
    const now = sceneTime(clock(), cfg);
    const type = calendar(now, cfg);
    const noClasses = type !== "school";
    if (!force && currentPlan(now)?.schemaVersion === 4) return cachedPlan;
    if (generating) return getLivePlan(now);
    generating = true;
    try {
      const { season, cal } = getSeasonAndCalendar(now.dateKey);
      const weatherNote = "";
      const ms = getTodayMilestone(now, milestoneFile);
      const msNote = ms ? `【今日节日/纪念日：${ms.name}】${ms.note}` : "";
      const carry = lifeMem?.getCarryoverForPlanning?.() || {};
      const carryNote = !continuityEnabled(cfg) && carry.carryover ? `【最近手账延续事项（北京时间 ${carry.latestDate}）】${carry.carryover}` : "";
      const arcNote = carry.arcSummary ? `【当前4条虚构角色生活长线】${carry.arcSummary}` : "";

      const j = await askLiteJson({
        system:
          "你是《我的妹妹哪有这么可爱》原著 1–12 卷高坂桐乃的专属日常编剧。" +
          "【铁律（违者作废）】1）桐乃是14岁千叶县初中生（绝非高中生/大学生），田径部王牌+东京原宿/涉谷杂志读者模特；" +
          "2）高坂家无任何宠物（严禁猫爪/狗/宠物）；3）黑猫是傲娇中二女同学，沙织是宅友大姐头，绫濑是温柔偏执闺蜜；" +
          "4）死守隐宅秘密：严禁直播玩游戏、严禁拍Vlog、严禁在自家阳台拍杂志外景、严禁晨间瑜伽！杂志拍摄只能在东京原宿/涉谷棚拍或街拍，隐宅只能在反锁房门的粉红房间里偷偷看《梅露露》/写《妹☆空》/推暗格里的妹系Galgame；" +
          "5）日程冲突先保成绩（和父亲的约定），再保模特，最后宅活动。只用今天拍摄、明天比赛、今晚赶稿等模糊说法，不编小时、门禁、跑量或训练成绩。" +
          '只输出严格 JSON：{"outfit":"22字内贴合当季天气的真实穿搭","theme":"24字内今日主线","slots":{"early_morning":{"place":"","activity":"","brotherHook":""},"morning_class":{"place":"","activity":"","brotherHook":""},"noon_break":{"place":"","activity":"","brotherHook":""},"afternoon":{"place":"","activity":"","brotherHook":""},"evening_home":{"place":"","activity":"","brotherHook":""},"otaku_prime":{"place":"","activity":"","brotherHook":""},"late_night":{"place":"","activity":"","brotherHook":""},"deep_sleep":{"place":"","activity":"","brotherHook":""}},"speakupGroup":"26字内群聊破冰方向","speakupBrother":"26字内私聊哥哥开场方向"}',
        prompt:
          `角色日期 ${now.dateKey}（${season}，${now.dayLabel}，季节安排：${cal}）。` +
          `${weatherNote}${msNote}${carryNote}${arcNote}` +
          (noClasses ? "当天安排普通非课堂场景，禁止写教室、课间、上课和放学，可以写外拍、跑步或赶稿。" : "按平常教学日安排玄关出门、课间、午休、田径或拍摄等活动。") +
          "请生成连续、真实、无OOC的8时段双面日程（每项 place<=14字, activity<=28字, brotherHook<=24字，每段带和哥哥的自然互动钩子）。" +
          (continuityEnabled(cfg) ? "这是虚构角色的计划，不代表真实发生；不带入哥哥现实生活、私聊或未证实的共同经历。" : ""),
        maxTokens: 1100,
        temperature: 0.72,
        timeoutMs: 20_000,
      }, api);

      const fb = fallbackSlots(noClasses, now.dateKey);
      const rawOutfit = String(j?.outfit || "").trim();
      const rawTheme = String(j?.theme || "").trim();
      const slots = {};
      for (const k of SLOT_ORDER) {
        slots[k] = normalizeSlotObj(j?.slots?.[k], fb.slots[k], noClasses);
      }

      const plan = {
        schemaVersion: 4,
        timeZone: roleZone(cfg),
        date: now.dateKey,
        dayLabel: now.dayLabel,
        isWeekend: now.isWeekend,
        schoolDay: type,
        calendarEvent: cal,
        generatedBy: j && j.slots ? "qwen3-30b-a3b" : "fallback",
        outfit: rawOutfit && validPlanText(rawOutfit, noClasses) ? rawOutfit.slice(0, 34) : fb.outfit,
        theme: rawTheme && validPlanText(rawTheme, noClasses) ? rawTheme.slice(0, 40) : fb.theme,
        carryoverUsed: carry.carryover || "",
        slots,
        speakupGroup: validPlanText(String(j?.speakupGroup || ""), noClasses) && j?.speakupGroup ? String(j.speakupGroup).slice(0, 45) : fb.speakupGroup,
        speakupBrother: validPlanText(String(j?.speakupBrother || ""), noClasses) && j?.speakupBrother ? String(j.speakupBrother).slice(0, 45) : fb.speakupBrother,
      };
      savePlan(plan);
      api.log.info(`[circadian v4] 今日双面生活线已生成 (${plan.date}, ${plan.generatedBy}): ${plan.theme}`);
      return plan;
    } finally {
      generating = false;
    }
  }

  loadPlan();
  const stabilize = () => {
    if (api.config().mood?.enabled !== false) stabilizeKirinoMood(aurabotPath(api, "mood.json"), (m) => api.log.info(m));
  };
  stabilize();
  api.every(10 * 60_000, stabilize, "桐乃元气情绪韧性校准");
  const recentConsults = [];
  let groupAngleCursor = 0;
  api.later(4000, () => ensureDailyPlan(false));
  api.every(30 * 60_000, () => {
    if (currentPlan(sceneTime())?.schemaVersion !== 4) ensureDailyPlan(false);
  }, "桐乃每日双面生活线刷新");

  function getLivePlan(now = sceneTime()) {
    const type = calendar(now);
    return currentPlan(now) || {
      schemaVersion: 4, timeZone: roleZone(), date: now.dateKey, dayLabel: now.dayLabel, isWeekend: now.isWeekend,
      schoolDay: type, generatedBy: "fallback", ...fallbackSlots(type !== "school", now.dateKey),
    };
  }

  function replyMode(chat, senderId, now = sceneTime()) {
    const ownerPrivate = chat?.kind === "private" && api.isOwner(chat.userId) &&
      (!senderId || api.isOwner(senderId));
    const slot = sceneSlot(now);
    const noClasses = calendar(now) !== "school";
    const unified = continuityEnabled(api.config());
    // Share only the coarse fictional scene class, never raw private plan contents.
    const plan = unified ? currentPlan(now) : ownerPrivate ? getLivePlan(now) : fallbackSlots(noClasses, now.dateKey);
    if (unified && (!plan || plan.generatedBy === "fallback")) {
      return { filming: false, keepReply: true, hint: "【角色虚构日程】今日没有可靠角色日程，聊通常爱好或计划即可，不编已发生的活动。" };
    }
    const scene = replyScene(slot, { isWeekend: noClasses, activity: plan?.slots?.[slot]?.activity, ownerPrivate });
    const minutes = api.config().ext?.["kirino-chat"]?.sceneTransitionMinutes;
    const transition = !modern() || scene.filming ? "" :
      transitionHint(now, plan.slots || {}, !noClasses, Number.isInteger(minutes) ? Math.max(0, Math.min(30, minutes)) : 20);
    const result = transition ? { ...scene, hint: transition } : scene;
    if (!unified) return result;
    return { ...result, hint: result.hint ? "【虚构角色当前场景】" + result.hint.replace(/^【[^】]+】/, "") +
      "；只作角色状态，不声称现实经历或当天已完成事件。" : "" };
  }

  // 1. Lightweight date+weekday anchor only (never spam schedule/outfit/filming into ordinary chat)
  api.context(({ chat }) => {
    if (!chat || chat.kind === "system") return "";
    const now = sceneTime();
    const isPrivateOwner = chat.kind === "private" && api.isOwner(chat.userId);
    const beijing = interactionTime();
    const dateTag = `【日期】${beijing.dateKey} ${beijing.dayLabel}`;
    if (!isPrivateOwner) return dateTag;
    const ms = getTodayMilestone(now, milestoneFile);
    return ms ? `${dateTag}｜🎉今日:${ms.name}(${ms.note})` : dateTag;
  });

  api.on("reply", (text, info) => {
    if (!continuityEnabled(api.config()) || !dailyQuestion(String(info?.userText || ""))) return text;
    const id = String(info?.chatId || "");
    const chat = id.startsWith("private:") ? { kind: "private", chatId: id, userId: id.slice(8) } :
      id.startsWith("group:") ? { kind: "group", chatId: id, groupId: id.slice(6) } : null;
    const scene = chat ? replyMode(chat, chat.userId || "", sceneTime(clock())) : null;
    const reliable = Boolean(scene?.hint && !/没有可靠角色日程/u.test(scene.hint));
    return guardDailyReply(text, info?.userText, reliable);
  });
  const ownerPrompt = registerOwnerSpeakup(api, lifeMem, clock, (chat, at) => {
    const now = sceneTime(at);
    return sceneSlot(now) !== "deep_sleep" && !replyMode(chat, "", now).filming;
  });

  // 2. SpeakUp living seed + Brother private-only voice easter egg
  api.on("prompt", (content, info) => {
    if (!Array.isArray(content) || !info?.chat || info.chat.kind === "system") return content;
    const guarded = ownerPrompt(content, info);
    if (guarded !== undefined) return guarded;
    const joined = content.filter((c) => c?.type === "text").map((c) => c.text || "").join(" ");
    const at = clock();
    const config = api.config();
    const now = sceneTime(at, config);
    const beijing = interactionTime(at);
    const slotId = sceneSlot(now, config);
    const sleeping = slotId === "deep_sleep" || inTimeWindow(beijing.hour, timeWindows(config).deepSleep);
    const isPrivateOwner = info.chat.kind === "private" && api.isOwner(info.chat.userId) &&
      (!info.senderId || api.isOwner(info.senderId));
    const plan = isPrivateOwner ? getLivePlan(now) : fallbackSlots(calendar(now, config) !== "school", now.dateKey);
    const curSlot = plan.slots?.[slotId] || {};
    const hints = [];
    const scene = replyMode(info.chat, info.senderId, now);
    const unified = continuityEnabled(config);
    const scheduleQuery = String(info?.queryText || (unified ? "" : joined));
    const question = unified ? dailyQuestion(scheduleQuery) : "";
    if (question === "delay") {
      hints.push("【回应】先接对方等消息这件事，不编造迟回的原因或行踪。");
    } else if (question === "plan") {
      hints.push("【虚构角色日常】可以谈角色兴趣或计划，但计划不等于已经发生，不捏造今天经历或共同经历。");
    } else if (question === "now") {
      hints.push(scene.hint || "【角色状态】随口聊此刻的心情或打算，不补写刚发生的事。");
    } else if (!unified && scene.hint && /(?:你在干嘛|在干什么|干嘛呢|忙什么呢|你在哪|在哪呢|穿什么|今天穿啥|什么穿搭|今天(?:都)?(?:做|干|忙)(?:了)?什么)/.test(scheduleQuery)) {
      hints.push(scene.hint);
    }

    const ownerSpeakup = isPrivateOwner && !info.senderId && (info.source === "speakup" ||
      content.some((part) => part?.type === "text" && OWNER_SPEAKUP_RE.test(part.text)));
    const followup = ownerSpeakup && !sleeping && !scene.filming ?
      lifeMem?.takeConcernFollowup?.(info.chat, clock(), info.groupTurn) : "";
    if (followup) {
      hints.push("【续话题】顺口问后来怎样了，用自己的话。「" + followup + "」");
    } else if (!scene.filming && (info.source === "speakup" || (!info.senderId && SPEAKUP_PROMPT_RE.test(joined)))) {
      if (unified && isPrivateOwner) {
        hints.push("【主动搭话】优先接上真实未完话题或共同兴趣；没有自然话头可以沉默，不虚构刚发生的事或凭空发起人生咨询。");
      } else if (unified) {
        const gid = String(info.chat.chatId || "").replace(/^group:/, "");
        const pool = KNOWN_L2_GROUPS.has(gid) ? PUBLIC_TOPICS : SURFACE_TOPICS;
        const angle = pool[groupAngleCursor++ % pool.length];
        hints.push("【主动搭话】" + angle + "；只说一两句话，没有合适话头可以沉默。");
      } else if (isPrivateOwner) {
        if (Math.random() < 0.45) {
          const allArcs = getMergedConsultArcs(api);
          const pool = allArcs.filter((x) => !recentConsults.includes(x));
          const pick = (pool.length ? pool : allArcs)[Math.floor(Math.random() * (pool.length || allArcs.length))];
          recentConsults.push(pick);
          if (recentConsults.length > 5) recentConsults.shift();
          hints.push(`【哥哥专属·人生咨询小剧场】用高坂桐乃原著经典的别扭开场（如「……人生咨询 有」），顺口抛一个简短烦恼找哥哥商量：${pick}（保持 1–2 句短口语，别长篇大论，绝不报时）。`);
        } else {
          const hookText = curSlot.brotherHook || plan.speakupBrother;
          hints.push(`【主动搭话生活线参考（${plan.theme}）】结合当前时段互动点自然找哥哥搭话：${hookText}（保持 1–2 句极短自然口语，绝不报时）。`);
        }
      } else {
        const gid = String(info.chat.chatId || "").startsWith("group:") ? String(info.chat.chatId).slice(6) : "";
        const pool = KNOWN_L2_GROUPS.has(gid) ? GROUP_SPEAKUP_ANGLES : SURFACE_SPEAKUP_ANGLES;
        const angle = pool[groupAngleCursor % pool.length];
        groupAngleCursor++;
        hints.push(`【主动搭话参考（本群专属切入点，严禁和其他群复读）】从这个独立角度自然抛一句容易接茬的活人口语：${angle}（1–2 句短口语，绝不报时，绝不硬塞“在上课/快下课/别来吵我”或“好久没人说话了”）。`);
      }
    }

    const userOnly = String(info?.queryText || "").trim() || content
      .filter((c) => c?.type === "text" && typeof c.text === "string")
      .map((c) =>
        c.text
          .split("\n")
          .filter((l) => {
            const t = l.trim();
            return t && !/^[【（(\[]/.test(t) && !/不是主人又不想理|外部梗站|可能是这些梗|关于主人的记忆/.test(t);
          })
          .join(" ")
      )
      .join(" ")
      .trim();

    if (voiceDay !== beijing.dateKey) {
      voiceDay = beijing.dateKey;
      voiceCountToday = 0;
      groupVoiceCount.clear();
    }

    const canSpontaneousVoice = classifyOutboundMode(userOnly) === "daily" && !wantsSpace(userOnly) &&
      !correctsTurn(userOnly) && config.voice?.enabled !== false && !sleeping && !followup &&
      info.source !== "speakup" && Boolean(userOnly) && !ALREADY_VOICE_RE.test(userOnly) && !VOICE_SKIP_RE.test(userOnly);

    if (isPrivateOwner && canSpontaneousVoice) {
      const settings = experience?.read().voiceReplies.private ?? voiceReplySettings(config, "private");
      const cooled = at - lastPrivateVoiceAt >= settings.cooldownSec * 1000;
      if (cooled && voiceCountToday < settings.dailyMax) {
        const isHot = slotId === "late_night" || slotId === "early_morning" || GREET_OR_SLEEP_RE.test(userOnly) || HIGH_EMO_VOICE_RE.test(userOnly);
        if (random() < (isHot ? settings.highEmotionChance : settings.normalChance)) {
          lastPrivateVoiceAt = at;
          voiceCountToday++;
          const emoHint = slotId === "late_night" ? "shy 或 nag" : "angry/nag/shy/excited/smug/default 视语气任选";
          hints.push(`【本轮发语音（私聊）】情绪选 ${emoHint}。${VOICE_REPLY_HINT}`);
          api.log.info(`[circadian v4] 触发私聊语音 (${voiceCountToday}/${settings.dailyMax}, hot=${isHot}, slot=${slotId})`);
        }
      }
    } else if (info.chat.kind === "group" && canSpontaneousVoice) {
      const settings = experience?.read().voiceReplies.group ?? voiceReplySettings(config, "group");
      const cid = String(info.chat.chatId || "");
      const used = groupVoiceCount.get(cid) || 0;
      const cooled = at - (groupVoiceLastAt.get(cid) || 0) >= settings.cooldownSec * 1000;
      if (cid && cooled && used < settings.dailyMax) {
        const isHot = HIGH_EMO_VOICE_RE.test(userOnly) || GREET_OR_SLEEP_RE.test(userOnly);
        if (random() < (isHot ? settings.highEmotionChance : settings.normalChance)) {
          groupVoiceLastAt.set(cid, at);
          groupVoiceCount.set(cid, used + 1);
          hints.push(`【本轮发语音（群聊）】${VOICE_REPLY_HINT}`);
          api.log.info(`[circadian v4] 触发群聊语音 (${used + 1}/${settings.dailyMax}, hot=${isHot})`);
        }
      }
    }

    if (!hints.length) return content;
    return [{ type: "text", text: hints.join("\n") }, ...content];
  });

  api.route("/circadian/status", () => {
    const at = clock();
    const now = sceneTime(at);
    const beijing = interactionTime(at);
    const slotId = sceneSlot(now);
    const plan = getLivePlan(now);
    return {
      ok: true,
      version: "4.0.0",
      todayMilestone: getTodayMilestone(now, milestoneFile),
      beijingTime: `${beijing.dateKey} ${beijing.dayLabel}`,
      roleClock: { timeZone: roleZone(), date: now.dateKey, time: now.hhmm, schoolDay: calendar(now) },
      interactionClock: { timeZone: "Asia/Shanghai", date: beijing.dateKey, time: beijing.hhmm },
      slot: slotId,
      currentScene: plan.slots?.[slotId] || "",
      dailyPlan: plan,
    };
  });

  api.route("/circadian/refresh", async () => {
    const plan = await ensureDailyPlan(true);
    return { ok: true, dailyPlan: plan };
  });

  return { ensureDailyPlan, getLivePlan, replyMode };
}
