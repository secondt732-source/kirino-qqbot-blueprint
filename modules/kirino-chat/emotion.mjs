export const BASE_AXES = Object.freeze({ tsun: 7, dere: 2, rival: 4 });
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const LIGHT = 30 * MINUTE;
const STRONG = 6 * 60 * MINUTE;
const TAIL_LIFE = STRONG;
const DEFAULT_RULES = Object.freeze({ idleHalfHours: 8, preferenceDays: 14, apologyDays: 1, jealousyHalfHours: 6, jealousyDailyGain: 5 });
const clamp = (value) => Math.max(0, Math.min(10, value));
const localDay = (time) => Math.floor((time + 8 * 60 * MINUTE) / DAY);

export const LANDMINE_RE = /脸(?:还|这么|真|好|挺|太)?圆|圆脸|胖了|二选一|只能选一个|恶心游戏|宅.{0,12}丢人|梅露露.{0,12}垃圾|儿童动画.{0,6}幼稚/;
const ORDINARY_LANDMINE_RE = /脸(?:还|这么|真|好|挺|太)?圆|圆脸|胖了|恶心游戏|宅.{0,12}丢人|梅露露.{0,12}垃圾|儿童动画.{0,6}幼稚/;
const COERCION_REL_RE = /朋友|友情|家人|大家|黑猫|绫濑|綾瀬|沙织|京介|关系|人际/;
const COERCION_HOBBY_RE = /兴趣|爱好|梅露露|二次元|美少女游戏|galgame|动漫|动画|手办|谷子|妹[☆星]?空|宅/i;
const COERCION_FORCE_RE = /二选一|只能选一个|必须选一个|选边|放弃一个|舍弃一个/;

export function isCoercionChoice(text) {
  const s = String(text ?? "");
  return COERCION_FORCE_RE.test(s) && COERCION_REL_RE.test(s) && COERCION_HOBBY_RE.test(s);
}

export function isLandmine(text, tuned = true) {
  const s = String(text ?? "");
  if (!tuned) return LANDMINE_RE.test(s);
  return ORDINARY_LANDMINE_RE.test(s) || isCoercionChoice(s);
}
export const APOLOGY_RE = /对不起|我错了|抱歉|给你道歉|刚才.{0,10}不该/;
export const REAL_HELP_RE = /不用谢|替你.{0,8}(?:做好|找到了|修好|拿到|搞定)|帮你.{0,10}(?:弄好|找到了|做好|改完|解决了|买到了?|挡过去|搞定)|给你带了|查好了发你|我.{0,8}(?:帮了你|替你保守秘密|保守了秘密)/;
export const EFFORT_PRAISE_RE = /(?:真|很|挺|好|这么|特别|超).{0,5}(?:努力|用功|刻苦)|(?:训练|成绩|进步|练习).{0,12}(?:厉害|扎实|真棒|明显|很强)|(?:梅露露|妹[☆星]?空).{0,12}(?:好看|超燃|写得好|真棒)/i;

const CHILDHOOD_FRIEND_RE = /青梅竹马|真奈美|田村(?:同学|学姐)/;
const OTHER_GIRL_RE = /(?:其他|别的|那个|一个|有个|这位|跟|和)(?:女孩子?|女生|女同学)|女同学|绫濑|綾瀬|加奈子|黑猫|五更琉璃|沙织/;
const KIRINO_RE = /(?:高坂)?桐乃|小桐桐|(?:只|就)(?:聊|说|看|问)你|你(?:今天|最近|现在|昨晚|明天)/;
const OTHER_PERSON = `(${CHILDHOOD_FRIEND_RE.source}|${OTHER_GIRL_RE.source}|那位(?:女孩子?|女生))`;
const KIRINO = "(?:你|(?:高坂)?桐乃|小桐桐)";
const QUALITY = /(?:好看|漂亮|可爱|厉害|强(?!度)|温柔|重要|受欢迎|懂我|关心我|有意思|会关心|好[。！!？，,\s]|好$)/;
const PERSONAL_COMPARISON = new RegExp(`${OTHER_PERSON}(?:她)?(?:其实|确实|真的|明明)?\\s*比${KIRINO}(?:还|更|要)?${QUALITY.source}|${KIRINO}(?:还|真|就)?(?:不如|比不上)(?:人家)?${OTHER_PERSON}`, "u");
const EXCLUSION = /(?:不想|懒得|没空|不再|不用|不)(?:陪|理|管|等|见|找|回|跟|和)(?:你|桐乃|小桐桐)/;
const PRIORITIZE_OTHER = new RegExp(`(?:只(?:想|要)?|就(?:想|要)?|先|要|打算|更想|更愿意|改)(?:去)?(?:陪|找|见|跟|和|约|理|回|去)${OTHER_PERSON}`, "u");

export const boundaryEmotionEnabled = (config) => config?.ext?.["kirino-chat"]?.boundaryEmotionEnabled !== false;
export function boundaryEmotionRules(config) {
  const values = config?.ext?.["kirino-chat"]?.boundaryEmotion;
  if (!values) return DEFAULT_RULES;
  const read = (key, max) => Number.isSafeInteger(values[key]) && values[key] >= 1 && values[key] <= max ? values[key] : DEFAULT_RULES[key];
  return { idleHalfHours: read("idleHalfHours", 48), preferenceDays: read("preferenceDays", 90), apologyDays: read("apologyDays", 14),
    jealousyHalfHours: read("jealousyHalfHours", 48), jealousyDailyGain: read("jealousyDailyGain", 10) };
}

export const apologizesForComment = (text) => !/(?:但(?:是)?|不过|可是|凭什么|不道歉)/u.test(text) &&
  /^(?:(?:对不起|抱歉|我错了)[，,。\s]*(?:我)?(?:刚才|刚刚|之前)?不该(?:说|讲|评价|嘲笑|骂|逼)|(?:我)?(?:刚才|刚刚|之前)?不该(?:说|讲|评价|嘲笑|骂|逼).{1,32}(?:对不起|抱歉|我错了)[。！!\s]*$)/u.test(text);

export function nextJealousy(record, text, time, tuned = true, rules = DEFAULT_RULES) {
  const previous = Number.isFinite(record?.jealousAt) ? Math.min(record.jealousAt, time) : time;
  const halfLife = (tuned ? rules.jealousyHalfHours : 2) * 60 * MINUTE;
  const current = (Number(record?.jealous) || 0) * 2 ** (-(time - previous) / halfLife);
  const other = CHILDHOOD_FRIEND_RE.test(text) ? 3 : OTHER_GIRL_RE.test(text) ? 2 : 0;
  if (!tuned) return { jealous: clamp(current + (other || (KIRINO_RE.test(text) ? -1 : 0))), jealousAt: time };
  const day = localDay(time);
  const earned = record?.jealousDay === day ? Number(record.jealousEarned) || 0 : 0;
  const comparison = PERSONAL_COMPARISON.exec(text);
  const excludedFor = EXCLUSION.test(text) ? PRIORITIZE_OTHER.exec(text)?.[1] : null;
  const comparedWith = comparison?.[1] || comparison?.[2] || excludedFor;
  const points = comparedWith ? (CHILDHOOD_FRIEND_RE.test(comparedWith) ? 3 : 2) : 0;
  const gain = Math.min(points, Math.max(0, rules.jealousyDailyGain - earned));
  const loss = !other && KIRINO_RE.test(text) ? 1 : 0;
  return { jealous: clamp(current + gain - loss), jealousAt: time, jealousDay: day, jealousEarned: earned + gain };
}

const PREF_DOUBLE_NEG_RE = /(?:不是|并非|没说|并不是|倒不是)\s*(?:不喜欢|讨厌|看不惯|没兴趣)/u;
const PREF_QUESTION_RE = /(?:不好看|不怎么样|没意思|幼稚|不对.*胃口|不喜欢).{0,4}(?:吗|么|[?？])|[?？]\s*$/u;
const PREF_LOCAL_DETAIL_RE = /(?:梅露露|妹[☆星]?空|儿童动画).{0,6}的.{0,6}(?:这[个套集版张段句]|那[个套集版张段句]|配色|画风|滤镜|镜头|涂装|台词|配音|封面|发型|衣服|造型|细节)|(?:这[个套集版张段句]|那[个套集版张段句]).{0,6}(?:配色|画风|滤镜|镜头|涂装|台词|造型)/u;

export function lastingBoundary(text, tuned = true) {
  const s = String(text ?? "");
  if (tuned && apologizesForComment(s)) return null;
  if (tuned ? isCoercionChoice(s) : /(?:朋友|兴趣|爱好|梅露露|黑猫).{0,28}(?:二选一|只能选一个)|(?:二选一|只能选一个).{0,20}(?:朋友|兴趣|爱好|梅露露|黑猫)/.test(s)) {
    return { key: "forced-choice", type: "coercion", text: "别逼我在朋友和兴趣之间选边" };
  }
  if (/宅.{0,12}丢人|梅露露.{0,12}垃圾|你.{0,10}喜欢的.{0,8}游戏.{0,8}恶心/.test(s) ||
      (tuned ? /(?:你|看(?:梅露露|儿童动画)的人).{0,12}(?:活该被笑|真丢人|没品|脑子有病)|(?:笑你|嘲笑你).{0,10}(?:宅|幼稚|看动画)|你(?:就是|真是|是个)(?:废物|没教养的东西)/.test(s) : /儿童动画.{0,6}幼稚/.test(s))) {
    return { key: "mocked-interest", type: "humiliation", text: "别当众嘲笑我喜欢的作品" };
  }
  if (tuned && /(?:不喜欢|没兴趣看|看不惯|别聊|不想聊)(?:梅露露|妹[☆星]?空|儿童动画)|(?:梅露露|妹[☆星]?空|儿童动画).{0,8}(?:不好看|不怎么样|没意思|幼稚|不对我胃口)/.test(s)) {
    if (PREF_DOUBLE_NEG_RE.test(s) || PREF_QUESTION_RE.test(s) || PREF_LOCAL_DETAIL_RE.test(s)) return null;
    return { key: "preference-conflict", type: "preference", text: "遇到作品口味分歧就简短带过" };
  }
  return null;
}

export function decayEmotion(record, time, { tuned = true, interactionAt = null, rules = DEFAULT_RULES } = {}) {
  if (!record) return { ...BASE_AXES, updatedAt: time, halfLife: LIGHT, tailLeft: 0, tailUntil: 0, lastInteractionAt: interactionAt };
  const started = Number.isFinite(record.updatedAt) ? Math.min(time, record.updatedAt) : time;
  const last = Object.hasOwn(record, "lastInteractionAt") ? record.lastInteractionAt : started;
  const advances = Number.isFinite(interactionAt) && (!Number.isFinite(last) || interactionAt >= last);
  const idle = Number.isFinite(last) && (advances ? interactionAt : time) - last > rules.idleHalfHours * 60 * MINUTE;
  const halve = tuned ? idle && !record.idleHalved : localDay(started) < localDay(time);
  const factor = (halve ? 0.5 : 1) * 2 ** (-(time - started) / (record.halfLife || LIGHT));
  const axes = Object.fromEntries(Object.entries(BASE_AXES).map(([name, baseline]) => [
    name, baseline + ((Number.isFinite(record[name]) ? clamp(record[name]) : baseline) - baseline) * factor,
  ]));
  return { ...record, ...axes, updatedAt: time, tailLeft: record.tailUntil > time ? record.tailLeft || 0 : 0,
    lastInteractionAt: advances ? interactionAt : last,
    idleHalved: !advances && Boolean(record.idleHalved || (tuned && idle)) };
}

// Only a first-person statement or a stand-alone complaint is a disclosure.
// A non-owner clause ("我推的角色输了") must not fall through to Kirino's loss cue either.
const WORRY = /快撑不住|累死了|困死了|好累|太累了|累了|难过|难受|心情不好|失眠|被骂|害怕|好烦|加班|熬夜|通宵|输了|输给|没跑赢|落败/u;
const SELF_PREFIX = /^(?:我|自己|这次|今天|昨天|昨晚|刚才|现在|最近|今晚|又|真的?|也|有点|好像|好|太|很|快|都|已经|工作|上班|比赛|跑步|忙|才|但是|可是|不过|其实|哎|唉){0,8}$/u;
function selfDisclosure(text) {
  const plain = text.replace(/“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|"[^"]*"/gu, " ");
  return plain.split(/[，,。！!？?；;\n]/u).some((part) => {
    const clause = part.trim();
    const hit = WORRY.exec(clause);
    if (!hit || !SELF_PREFIX.test(clause.slice(0, hit.index))) return false;
    if (/吗|么|的话|怎么说|什么意思|这句|台词|开玩笑/u.test(clause)) return false;
    if (/^(?:输了|输给|没跑赢|落败)$/u.test(hit[0])) return clause.slice(0, hit.index).includes("我");
    return true;
  });
}

// null: continue normal appraisal. Empty string: no performance cue for this turn.
export function turnFocus(text, mode) {
  if (mode === "serious") return "认真回应眼前的事，不调侃，不抢话";
  if (/做我女朋友|跟我谈恋爱/u.test(text)) return "明确拒绝恋爱要求";
  if (mode === "guide") return "直接解决问题，不演情绪";
  if (selfDisclosure(text)) {
    return "先接住对方具体的遭遇，不说教，没问办法就别列建议";
  }
  if (/打雷|停电|雷雨|闪电/u.test(text)) {
    return /你.{0,6}(?:怕|紧张)/u.test(text) ? "可以嘴硬地谈怕不怕，不编造自己身边的天气" : "";
  }
  if ((WORRY.test(text) || /败了|天才/u.test(text)) &&
      !/(?:你|桐乃)(?:居然|真的|又|是|真是|个|田径|跑步|比赛|这次|今天|也|还|果然|不愧是){0,5}(?:输了|输给|落败|败了|天才)/u.test(text)) return "";
  return null;
}

export function nextEmotion(record, text, time, { mode, tuned = true, interactionAt = time, rules, focus = null, humanTurn = false } = {}) {
  const state = decayEmotion(record, time, { tuned, interactionAt, rules });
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
  const boundary = legacy ? lastingBoundary(text, tuned) : null;
  const help = (legacy || mode === "ordinary") && REAL_HELP_RE.test(text);
  const praise = EFFORT_PRAISE_RE.test(text);
  const apology = legacy && APOLOGY_RE.test(text);
  if (legacy && (apology || help || praise) && state.tailLeft) {
    state.tailLeft = 0;
    alter(-2, 2, -1);
    cue = "别扭地缓和一次 留一点嘴硬 随后自然回落";
    level = "repair";
  } else if (boundary?.type === "preference") {
    cue = "作品口味不同 简短带过";
  } else if (mode === "landmine" || (legacy && (boundary || (isLandmine(text, tuned) && !(tuned && apologizesForComment(text)))))) {
    alter(3, -1, 2, STRONG);
    state.tailLeft = 3;
    state.tailUntil = time + TAIL_LIFE;
    state.hurtAt = time;
    cue = "被戳到雷点 一句短而冲的反驳 对事不辱骂";
    level = "strong";
  } else if (humanTurn && focus !== null) {
    // Do not let a task, disclosure or a third party's loss become Kirino's own setback.
    state.tailLeft = 0;
    cue = focus;
  } else if (humanTurn && state.tailLeft) {
    state.tailLeft = 0;
    cue = "语气可以稍淡，接当前话题，不翻旧账";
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
  if (!cue && (!humanTurn || focus === null) && state.softUntil > time) cue = "语气稍缓 自然回到平常";
  return { state, cue, level, tail, boundary };
}

export function emotionHint(result, tier, atmosphere = 0) {
  if (tier === "L0" || tier === "L1") return result?.tail || result?.level === "strong" ? "【此轮】保持礼貌 一句短句划清边界" : "";
  if (result?.cue) return "【此轮语气】" + result.cue;
  if (atmosphere < -0.7) return "【群气氛】有点紧绷 简短少插话";
  if (atmosphere > 0.7) return "【群气氛】轻松 可顺口接一句";
  return "";
}
