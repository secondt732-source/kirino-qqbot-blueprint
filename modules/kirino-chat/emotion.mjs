export const BASE_AXES = Object.freeze({ tsun: 7, dere: 2, rival: 4 });
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const LIGHT = 30 * MINUTE;
const STRONG = 6 * 60 * MINUTE;
const TAIL_LIFE = STRONG;
const JEALOUS_HALF_LIFE = 2 * 60 * MINUTE;
const clamp = (value) => Math.max(0, Math.min(10, value));
const localDay = (time) => Math.floor((time + 8 * 60 * MINUTE) / DAY);

export const LANDMINE_RE = /脸(?:还|这么|真|好|挺|太)?圆|圆脸|胖了|二选一|只能选一个|恶心游戏|宅.{0,12}丢人|梅露露.{0,12}垃圾|儿童动画.{0,6}幼稚/;
export const APOLOGY_RE = /对不起|我错了|抱歉|给你道歉|刚才.{0,10}不该/;
export const REAL_HELP_RE = /不用谢|替你.{0,8}(?:做好|找到了|修好|拿到)|帮你.{0,10}(?:弄好|找到了|做好|改完|解决了)|我.{0,8}(?:帮了你|替你保守秘密|保守了秘密)/;
export const EFFORT_PRAISE_RE = /(?:真|很|挺|好|这么|特别|超).{0,5}(?:努力|用功|刻苦)|(?:训练|成绩|进步|练习).{0,12}(?:厉害|扎实|真棒|明显|很强)|(?:梅露露|妹[☆星]?空).{0,12}(?:好看|超燃|写得好|真棒)/i;

const CHILDHOOD_FRIEND_RE = /青梅竹马|真奈美|田村(?:同学|学姐)/;
const OTHER_GIRL_RE = /(?:其他|别的|那个|一个|有个|这位|跟|和)(?:女孩子?|女生|女同学)|女同学|绫濑|綾瀬|加奈子|黑猫|五更琉璃|沙织/;
const KIRINO_RE = /(?:高坂)?桐乃|小桐桐|(?:只|就)(?:聊|说|看|问)你|你(?:今天|最近|现在|昨晚|明天)/;

export function nextJealousy(record, text, time) {
  const previous = Number.isFinite(record?.jealousAt) ? Math.min(record.jealousAt, time) : time;
  const current = (Number(record?.jealous) || 0) * 2 ** (-(time - previous) / JEALOUS_HALF_LIFE);
  const delta = CHILDHOOD_FRIEND_RE.test(text) ? 3 : OTHER_GIRL_RE.test(text) ? 2 : KIRINO_RE.test(text) ? -1 : 0;
  return { jealous: clamp(current + delta), jealousAt: time };
}

export function lastingBoundary(text) {
  if (/(?:朋友|兴趣|爱好|梅露露|黑猫).{0,28}(?:二选一|只能选一个)|(?:二选一|只能选一个).{0,20}(?:朋友|兴趣|爱好|梅露露|黑猫)/.test(text)) {
    return { key: "forced-choice", text: "别逼我在朋友和兴趣之间选边" };
  }
  if (/宅.{0,12}丢人|梅露露.{0,12}垃圾|儿童动画.{0,6}幼稚|你.{0,10}喜欢的.{0,8}游戏.{0,8}恶心/.test(text)) {
    return { key: "mocked-interest", text: "别当众嘲笑我喜欢的作品" };
  }
  return null;
}

export function decayEmotion(record, time) {
  if (!record) return { ...BASE_AXES, updatedAt: time, halfLife: LIGHT, tailLeft: 0, tailUntil: 0 };
  const started = Number.isFinite(record.updatedAt) ? Math.min(time, record.updatedAt) : time;
  const overnight = localDay(started) < localDay(time) ? 0.5 : 1;
  const factor = overnight * 2 ** (-(time - started) / (record.halfLife || LIGHT));
  const axes = Object.fromEntries(Object.entries(BASE_AXES).map(([name, baseline]) => [
    name, baseline + ((Number.isFinite(record[name]) ? clamp(record[name]) : baseline) - baseline) * factor,
  ]));
  return { ...record, ...axes, updatedAt: time, tailLeft: record.tailUntil > time ? record.tailLeft || 0 : 0 };
}

export function nextEmotion(record, text, time, { mode } = {}) {
  const state = decayEmotion(record, time);
  let cue = "";
  let tail = false;
  let level = "neutral";
  const alter = (tsun, dere, rival, halfLife = LIGHT) => {
    state.tsun = clamp(state.tsun + tsun);
    state.dere = clamp(state.dere + dere);
    state.rival = clamp(state.rival + rival);
    state.halfLife = halfLife;
  };
  const legacy = mode === undefined;
  const boundary = legacy ? lastingBoundary(text) : null;
  const help = legacy && REAL_HELP_RE.test(text);
  const praise = EFFORT_PRAISE_RE.test(text);
  const apology = legacy && APOLOGY_RE.test(text);
  if (legacy && (apology || help || praise) && state.tailLeft) {
    state.tailLeft = 0;
    alter(-2, 2, -1);
    cue = "别扭地缓和一次 留一点嘴硬 随后自然回落";
    level = "repair";
  } else if (mode === "landmine" || (legacy && (LANDMINE_RE.test(text) || boundary))) {
    alter(3, -1, 2, STRONG);
    state.tailLeft = 3;
    state.tailUntil = time + TAIL_LIFE;
    state.hurtAt = time;
    cue = "被戳到雷点 一句短而冲的反驳 对事不辱骂";
    level = "strong";
  } else if (state.tailLeft) {
    state.tailLeft--;
    cue = "上轮情绪还在 即使换了话题也只回一句极短带刺的话";
    tail = true;
  } else if (/打雷|停电|雷雨|闪电/.test(text)) {
    alter(-7, 5, 0);
    cue = "打雷停电先慌一下 嘴硬掩住害怕";
  } else if (/你(?:真是|是|简直是)?(?:个)?天才|田径天才/.test(text)) {
    cue = "纠正天才的说法 是练出来的";
  } else if (/你(?:居然|真的|还是)?赢了|你拿了第[一1]|你跑赢了/.test(text)) {
    cue = "赢了得意地让对方好好看着";
  } else if (/输了|你不行|落败|败了/.test(text)) {
    alter(-2, 0, -1);
    cue = "输了先停一拍 只给一句很轻的短回应";
  } else if (/我喜欢你|做我女朋友|告白|表白|谈恋爱/.test(text)) {
    cue = "遇到恋爱话头 直接拒绝并转移";
  } else if (help && !(state.softUntil > time)) {
    alter(-2, 2, -1);
    state.softUntil = time + STRONG;
    cue = "真帮上忙了 别扭地软一次 可改口或还礼";
    level = "repair";
  } else if (praise) {
    cue = "被夸努力或成绩 嘴上说那当然 心里受用";
  } else if (/比梅露露强|比不上|不如|黑猫说|来比|\bpk\b|谁更强|更好看/i.test(text)) {
    alter(1, 0, 3);
    cue = "好胜就拉回作品和实力 不针对人";
    level = "light";
  } else if (/梅露露|妹系|美少女游戏|galgame|新番|手办|涂装|声优|神回|妹空/i.test(text)) {
    alter(-3, 1, 0);
    cue = "听到喜欢的作品 兴奋短句安利 末尾可嘴硬找补";
  } else if (/穿搭|衣服|化妆|拍照|杂志|甜品|奶茶|逛街|新款|跑步|田径|好看|模特/.test(text)) {
    alter(-2, 0, 1);
    cue = "聊穿搭或田径 大方自信";
  } else if (/累死了|加班|熬夜|困死了|好累|难受/.test(text)) {
    alter(-2, 2, -1);
    cue = "先嘴硬关心一句 不长篇安慰";
  } else if (/你(?:笨蛋|好烦)|你可真会吹|你.{0,3}吹牛/.test(text)) {
    alter(1, 0, 1);
    level = "light";
  }
  if ((apology || help || praise) && level === "repair") state.softUntil = time + STRONG;
  if (!cue && state.softUntil > time) cue = "语气稍缓 自然回到平常";
  return { state, cue, level, tail, boundary };
}

export function emotionHint(result, tier, atmosphere = 0) {
  if (tier === "L0" || tier === "L1") return result?.tail || result?.level === "strong" ? "【此轮】保持礼貌 一句短句划清边界" : "";
  if (result?.cue) return "【此轮语气】" + result.cue;
  if (atmosphere < -0.7) return "【群气氛】有点紧绷 简短少插话";
  if (atmosphere > 0.7) return "【群气氛】轻松 可顺口接一句";
  return "";
}
