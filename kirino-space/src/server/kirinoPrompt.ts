/**
 * 桐乃小屋玩法第一棒：四层 Prompt 组装层（纯函数模块，零本地依赖）
 * 口径对齐 QQBOT（circadian.mjs / emotion.mjs / relationship.mjs / deai.mjs / memory-pack.mjs）：
 * - 固定顺序：L0（静态 KV 缓存） -> L1（离散状态+三轴情绪+穿搭+8时段） -> L2（近期事件人话） -> L3（长期记忆召回）
 * - 总预算硬上限 <= 900 token；超限先砍 L3，再砍 L2，L0/L1 永不砍
 * - 五维数值全面离散化，严禁将原始阿拉伯数字（如 affection: 55、75/100）塞入 Prompt
 */

export const DAY_MS = 86_400_000;
export const MINUTE_MS = 60_000;
export const LIGHT_HALF_LIFE_MS = 30 * MINUTE_MS;
export const STRONG_HALF_LIFE_MS = 6 * 60 * MINUTE_MS;
export const IDLE_HALF_HOURS = 8;

export const TOKEN_BUDGET = Object.freeze({
  total: 900,
  l2Max: 160,
  l3Max: 250,
});

export const MEMORY_KINDS = [
  "taboo",
  "promise",
  "thread",
  "preference",
  "milestone",
  "fact",
  "joke",
  "role",
] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

export type RelationshipTierId = "L0" | "L1" | "L2" | "L2+" | "L3";

export interface EmotionState {
  tsun: number;
  dere: number;
  rival: number;
  tailLeft: number;
  tailUntil: number;
  softUntil: number;
  halfLifeMs: number;
  lastInteractionAt: number | null;
  idleHalved: boolean;
  updatedAt: number;
}

export const BASE_EMOTION = Object.freeze({
  tsun: 7,
  dere: 2,
  rival: 4,
});

export interface RoomStateLike {
  outfit?: string;
  closetOpen?: boolean;
  anchorId?: string;
  poseId?: string;
  lampOn?: boolean;
  curtainOpen?: boolean;
  tvOn?: boolean;
}

export interface AdoptionLike {
  qq: string;
  affection: number;
  mood: number;
  energy: number;
  hunger: number;
  coins: number;
  closetUnlocked: boolean;
  closetOpen: boolean;
  roomState: RoomStateLike;
}

export interface EventLike {
  type: string;
  text: string;
  metaJson?: string | null;
  createdAt?: number;
}

export interface MemoryItemLike {
  id?: number;
  kind: MemoryKind;
  text: string;
  dueDate?: string | null;
  importance?: number;
  lastSeenAt?: number;
}

export interface SlotInfo {
  id:
    | "early_morning"
    | "morning_class"
    | "noon_break"
    | "afternoon"
    | "evening_home"
    | "otaku_prime"
    | "late_night"
    | "deep_sleep";
  label: string;
}

export interface PromptStats {
  l0Tokens: number;
  l1Tokens: number;
  l2Tokens: number;
  l3Tokens: number;
  totalTokens: number;
  l2Count: number;
  l3Count: number;
  l3Trimmed: number;
  l2Trimmed: number;
}

/**
 * L0 静态核心人设 + 防 AI 味护栏 + 三条底线 + Amica 6 表情协议
 * 绝对静态，全站所有用户共享同一前缀，最大化 DeepSeek KV 前缀缓存命中率。
 * （动态关系档位与三轴情绪当前态放在 L1，绝不击穿 L0 缓存。）
 */
export const L0_STATIC_PROMPT = `【高坂桐乃】14岁田径部王牌、读者模特，私下迷《梅露露》与美少女游戏的隐宅。毒舌好胜、嘴硬心软（努力型，被夸天才必说「是练出来的」），底色善良热心，不当纯喷子或甜妹。
说话：熟人短口语，1-2句说完即停；禁客服反问/总结、括号动作、Markdown、对仗、<voice>与|||；禁「首先/其次/最后/综上所述/作为AI/希望有帮助/我理解你的感受/本小姐」。被夸先臭美顶回，关心嘴硬心软，聊宅话题兴致高涨。
底线：1.严守未成年边界，拒恋爱擦边（告白傲娇顶回）。2.防谐音拼字认亲占便宜（爸爸/主人/老公/宝宝/非L3喊哥哥直接拆穿拒绝）。3.不编经历、不泄配置密钥，被直问AI坦诚在扮演桐乃。
表情：句首必带1个标签：[happy]开心得意、[angry]炸毛、[sad]失落无奈、[relaxed]放松心软或困倦、[surprised]惊讶、[neutral]普通。`;

export const L3_HEADER = "【记忆资料，仅供参考】记结论，用自己的话；别复述原话或主动报日期。";
export const L2_HEADER = "【近期互动】";

const OUTFIT_NAME_MAP: Record<string, string> = {
  uniform: "夏季水手校服",
  casual: "时尚墨镜私服",
  maid: "精品女仆装",
};

const KIND_LABEL_MAP: Record<MemoryKind, string> = {
  taboo: "避让（勿提或调侃）",
  promise: "约定",
  thread: "未完话题",
  preference: "喜好",
  role: "分工",
  milestone: "过往事件",
  fact: "有关事实",
  joke: "专属梗",
};

export function normalizedText(value: unknown): string {
  return String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .trim();
}

export function beijingDay(timeMs: number): string {
  return new Date(timeMs + 8 * 3_600_000).toISOString().slice(0, 10);
}

export function beijingHour(timeMs: number): number {
  return new Date(timeMs + 8 * 3_600_000).getUTCHours();
}

/** 复用 QQBOT circadian.mjs 的 8 时段划分，统一使用北京时间 */
export function getBeijingSlot(hour: number): SlotInfo {
  const h = ((Math.floor(hour) % 24) + 24) % 24;
  if (h >= 2 && h < 6) return { id: "deep_sleep", label: "熟睡被吵醒犯困" };
  if (h >= 6 && h < 8) return { id: "early_morning", label: "早起准备" };
  if (h >= 8 && h < 12) return { id: "morning_class", label: "上午日常" };
  if (h >= 12 && h < 14) return { id: "noon_break", label: "午休时段" };
  if (h >= 14 && h < 18) return { id: "afternoon", label: "下午活动或拍摄" };
  if (h >= 18 && h < 20) return { id: "evening_home", label: "刚回家放松" };
  if (h >= 20 && h < 23) return { id: "otaku_prime", label: "晚间隐宅自由时间" };
  return { id: "late_night", label: "深夜熬夜刷手机" };
}

/**
 * 保守 Token 估算器（与方案 3.4 一致，宁早裁不爆仓）
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    if (/[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch)) cjk += 1;
    else other += 1;
  }
  return Math.ceil(cjk * 1.0 + other * 0.35);
}

/**
 * 关系阶梯映射（用户已拍板：主人直达 L3 哥哥，非主人封顶 L2+，L2 门槛与隐藏柜 30 对齐）
 */
export function resolveRelationshipTier(
  affection: number,
  isAdmin: boolean
): { id: RelationshipTierId; label: string } {
  if (isAdmin) {
    return {
      id: "L3",
      label: "L3 唯一哥哥（平时叫你/喂/笨蛋，心软偶叫哥，严守未成年非恋爱边界）",
    };
  }
  const score = Number.isFinite(affection) ? affection : 0;
  if (score >= 60) {
    return {
      id: "L2+",
      label: "L2+ 老搭档（互怼默契、嘴硬护短，非主人严禁喊哥哥或认亲）",
    };
  }
  if (score >= 30) {
    return {
      id: "L2",
      label: "L2 里世界宅友（已开放隐藏收藏话题，放开聊动漫穿搭，严禁喊哥哥）",
    };
  }
  if (score >= 20) {
    return {
      id: "L1",
      label: "L1 熟络朋友（自然斗嘴放松，严禁喊哥哥或认亲）",
    };
  }
  return {
    id: "L0",
    label: "L0 表世界初识（礼貌矜持，提梅露露慌张掩饰，严禁喊哥哥）",
  };
}

function clampAxis(value: number): number {
  return Math.max(0, Math.min(10, value));
}

export function createDefaultEmotion(nowMs: number): EmotionState {
  return {
    tsun: BASE_EMOTION.tsun,
    dere: BASE_EMOTION.dere,
    rival: BASE_EMOTION.rival,
    tailLeft: 0,
    tailUntil: 0,
    softUntil: 0,
    halfLifeMs: LIGHT_HALF_LIFE_MS,
    lastInteractionAt: null,
    idleHalved: false,
    updatedAt: nowMs,
  };
}

/** 复用 QQBOT emotion.mjs 自然衰减与 8 小时闲置折半 */
export function decayEmotion(
  record: EmotionState | null | undefined,
  nowMs: number,
  interactionAt: number | null = null
): EmotionState {
  if (!record) return { ...createDefaultEmotion(nowMs), lastInteractionAt: interactionAt };
  const started = Number.isFinite(record.updatedAt) ? Math.min(nowMs, record.updatedAt) : nowMs;
  const last = record.lastInteractionAt ?? started;
  const advances = interactionAt !== null && Number.isFinite(interactionAt) && interactionAt >= last;
  const idle = Number.isFinite(last) && (advances ? interactionAt : nowMs) - last > IDLE_HALF_HOURS * 3_600_000;
  const halve = idle && !record.idleHalved;
  const halfLife = record.halfLifeMs > 0 ? record.halfLifeMs : LIGHT_HALF_LIFE_MS;
  const factor = (halve ? 0.5 : 1) * Math.pow(2, -(nowMs - started) / halfLife);
  return {
    tsun: clampAxis(BASE_EMOTION.tsun + ((Number.isFinite(record.tsun) ? clampAxis(record.tsun) : BASE_EMOTION.tsun) - BASE_EMOTION.tsun) * factor),
    dere: clampAxis(BASE_EMOTION.dere + ((Number.isFinite(record.dere) ? clampAxis(record.dere) : BASE_EMOTION.dere) - BASE_EMOTION.dere) * factor),
    rival: clampAxis(BASE_EMOTION.rival + ((Number.isFinite(record.rival) ? clampAxis(record.rival) : BASE_EMOTION.rival) - BASE_EMOTION.rival) * factor),
    tailLeft: record.tailUntil > nowMs ? record.tailLeft || 0 : 0,
    tailUntil: record.tailUntil > nowMs ? record.tailUntil : 0,
    softUntil: record.softUntil > nowMs ? record.softUntil : 0,
    halfLifeMs: halfLife,
    lastInteractionAt: advances ? interactionAt : last,
    idleHalved: !advances && Boolean(record.idleHalved || idle),
    updatedAt: nowMs,
  };
}

const ORDINARY_LANDMINE_RE = /脸(?:还|这么|真|好|挺|太)?圆|圆脸|胖了|恶心游戏|宅.{0,12}丢人|梅露露.{0,12}垃圾|儿童动画.{0,6}幼稚/;
const COERCION_REL_RE = /朋友|友情|家人|大家|黑猫|绫濑|綾瀬|沙织|京介|关系|人际/;
const COERCION_HOBBY_RE = /兴趣|爱好|梅露露|二次元|美少女游戏|galgame|动漫|动画|手办|谷子|妹[☆星]?空|宅/i;
const COERCION_FORCE_RE = /二选一|只能选一个|必须选一个|选边|放弃一个|舍弃一个/;
const APOLOGY_RE = /对不起|我错了|抱歉|给你道歉|刚才.{0,10}不该/;
const REAL_HELP_RE = /不用谢|替你.{0,8}(?:做好|找到了|修好|拿到|搞定)|帮你.{0,10}(?:弄好|找到了|做好|改完|解决了|买到了?|挡过去|搞定)|给你带了|查好了发你/;
const EFFORT_PRAISE_RE = /(?:真|很|挺|好|这么|特别|超).{0,5}(?:努力|用功|刻苦)|(?:训练|成绩|进步|练习).{0,12}(?:厉害|扎实|真棒|明显|很强)|(?:梅露露|妹[☆星]?空).{0,12}(?:好看|超燃|写得好|真棒)/i;

function isLandmineText(text: string): boolean {
  const s = String(text ?? "");
  return (
    ORDINARY_LANDMINE_RE.test(s) ||
    (COERCION_FORCE_RE.test(s) && COERCION_REL_RE.test(s) && COERCION_HOBBY_RE.test(s))
  );
}

/** 聊天轮次异步更新三轴情绪（移植自 emotion.mjs） */
export function nextEmotionForChat(
  record: EmotionState | null | undefined,
  text: string,
  nowMs: number
): EmotionState {
  const state = decayEmotion(record, nowMs, nowMs);
  const s = String(text ?? "");
  const alter = (tsun: number, dere: number, rival: number, halfLifeMs = LIGHT_HALF_LIFE_MS) => {
    state.tsun = clampAxis(state.tsun + tsun);
    state.dere = clampAxis(state.dere + dere);
    state.rival = clampAxis(state.rival + rival);
    state.halfLifeMs = halfLifeMs;
  };
  const repair = APOLOGY_RE.test(s) || REAL_HELP_RE.test(s) || EFFORT_PRAISE_RE.test(s);

  if (repair && state.tailLeft > 0) {
    state.tailLeft = 0;
    state.tailUntil = 0;
    state.softUntil = nowMs + STRONG_HALF_LIFE_MS;
    alter(-2, 2, -1);
  } else if (isLandmineText(s) && !APOLOGY_RE.test(s)) {
    alter(3, -1, 2, STRONG_HALF_LIFE_MS);
    state.tailLeft = 3;
    state.tailUntil = nowMs + STRONG_HALF_LIFE_MS;
  } else if (state.tailLeft > 0) {
    state.tailLeft -= 1;
    if (state.tailLeft === 0) state.tailUntil = 0;
  } else if (/打雷|停电|雷雨|闪电/.test(s)) {
    alter(-7, 5, 0);
  } else if (REAL_HELP_RE.test(s) && !(state.softUntil > nowMs)) {
    alter(-2, 2, -1);
    state.softUntil = nowMs + STRONG_HALF_LIFE_MS;
  } else if (/比梅露露强|比不上|不如|黑猫说|来比|\bpk\b|谁更强|更好看/i.test(s)) {
    alter(1, 0, 3);
  } else if (/梅露露|妹系|美少女游戏|galgame|新番|手办|涂装|声优|神回|妹空/i.test(s)) {
    alter(-3, 1, 0);
  } else if (/穿搭|衣服|化妆|拍照|杂志|甜品|奶茶|逛街|新款|跑步|田径|好看|模特/.test(s)) {
    alter(-2, 0, 1);
  } else if (/累死了|加班|熬夜|困死了|好累|难受/.test(s)) {
    alter(-2, 2, -1);
  } else if (/你(?:笨蛋|好烦)|你可真会吹|你.{0,3}吹牛/.test(s)) {
    alter(1, 0, 1);
  }
  return state;
}

/** 小屋互动事件同步微调三轴情绪 */
export function nextEmotionForInteract(
  record: EmotionState | null | undefined,
  action: string,
  detail: { part?: string; combo?: number; outfit?: string; closetOpen?: boolean; affection?: number } = {},
  nowMs: number
): EmotionState {
  const state = decayEmotion(record, nowMs, nowMs);
  const alter = (tsun: number, dere: number, rival: number) => {
    state.tsun = clampAxis(state.tsun + tsun);
    state.dere = clampAxis(state.dere + dere);
    state.rival = clampAxis(state.rival + rival);
    state.halfLifeMs = LIGHT_HALF_LIFE_MS;
  };
  if (action === "feed") alter(-1.5, 1.5, 0);
  else if (action === "gift") alter(-2, 2, 0);
  else if (action === "checkin") alter(-0.5, 0.8, 0.3);
  else if (action === "outfit") {
    if (detail.outfit === "maid") alter(1.5, 1, 0);
    else alter(-0.5, 0.5, 0.5);
  } else if (action === "closet" && detail.closetOpen) {
    alter(1, 1.5, 0);
  } else if (action === "pat" || action === "poke") {
    const part = detail.part || "head";
    const combo = detail.combo || 1;
    if (part === "face" || (detail.affection ?? 0) < 30) alter(1.2, -0.5, 0.8);
    else if (combo === 3) alter(-1, 1.2, 0);
    else alter(-0.5, 0.6, 0);
  }
  return state;
}

export function describeEmotion(record: EmotionState | null | undefined, nowMs: number): string {
  const s = decayEmotion(record, nowMs);
  const tsunWord = s.tsun >= 8 ? "嘴硬防备拉满" : s.tsun >= 5.5 ? "嘴硬度偏高" : "嘴硬松动";
  const dereWord = s.dere >= 5 ? "明显心软好说话" : s.dere >= 3 ? "隐约有点心软" : "傲态占主导";
  const rivalWord = s.rival >= 6.5 ? "好胜心很强" : s.rival >= 4 ? "好胜心平常" : "懒得争胜";
  const tailNote = s.tailLeft > 0 && s.tailUntil > nowMs ? "（上轮被戳到雷点，余波未消）" : "";
  return `${tsunWord}/${dereWord}/${rivalWord}${tailNote}`;
}

function describeMood(mood: number): string {
  if (mood >= 75) return "高涨得意";
  if (mood >= 50) return "元气平常";
  if (mood >= 35) return "小脾气嘴硬";
  return "气鼓鼓炸毛";
}

function describeEnergy(energy: number): string {
  if (energy >= 70) return "精力充沛";
  if (energy >= 35) return "状态还行";
  if (energy >= 15) return "略显疲惫";
  return "困得睁不开眼";
}

function describeHunger(hunger: number): string {
  if (hunger >= 75) return "吃得很满足";
  if (hunger >= 40) return "不饿";
  if (hunger >= 20) return "有点馋甜点";
  return "饿得肚子咕咕叫";
}

function describeCoins(coins: number): string {
  if (coins > 300) return "小金库宽裕";
  if (coins >= 120) return "零花钱充裕";
  if (coins >= 35) return "手头有点紧";
  return "钱包快见底";
}

/**
 * 构建 L1 状态快照（绝不含五维原始数字）
 */
export function buildL1Snapshot(
  adoption: AdoptionLike,
  emotion: EmotionState | null | undefined,
  isAdmin: boolean,
  nowMs: number
): string {
  const tier = resolveRelationshipTier(adoption.affection, isAdmin);
  const slot = getBeijingSlot(beijingHour(nowMs));
  const outfitId = adoption.roomState?.outfit || "uniform";
  const outfitName = OUTFIT_NAME_MAP[outfitId] || "夏季水手校服";
  const closetText = !adoption.closetUnlocked
    ? "隐藏柜未解锁"
    : adoption.closetOpen
      ? "隐藏柜已打开"
      : "隐藏柜已解锁关着";
  const anchorText = adoption.roomState?.anchorId
    ? `位于${adoption.roomState.anchorId}${adoption.roomState.poseId ? `·${adoption.roomState.poseId}` : ""}`
    : "房间地毯中央待机";

  return [
    `【当前状态】关系：${tier.label}`,
    `情绪：${describeEmotion(emotion, nowMs)}`,
    `状态：心情${describeMood(adoption.mood)}，体力${describeEnergy(adoption.energy)}，饱食${describeHunger(adoption.hunger)}，${describeCoins(adoption.coins)}`,
    `穿搭与场景：身穿${outfitName}；时段「${slot.label}」；${anchorText}，${closetText}`,
  ].join("\n");
}

function parseMeta(raw: string | null | undefined): Record<string, any> {
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw);
    return obj && typeof obj === "object" ? obj : {};
  } catch {
    return {};
  }
}

/**
 * 将近期互动事件模板化压成人话（杜绝把 +26/-35 等原始数字和 chat 流水放进 L2）
 */
export function formatEventToHuman(event: EventLike): string | null {
  const type = String(event.type || "");
  if (type === "chat") return null; // 近 16 轮已在消息历史中，排除防复读
  const meta = parseMeta(event.metaJson);

  if (type === "feed") {
    const item = typeof meta.itemName === "string" && meta.itemName.trim() ? meta.itemName.trim() : "限定甜点";
    return `刚才投喂了${item}，她开心收下了`;
  }
  if (type === "outfit") {
    const label =
      (typeof meta.outfitLabel === "string" && meta.outfitLabel.trim()) ||
      (typeof meta.outfit === "string" && OUTFIT_NAME_MAP[meta.outfit]) ||
      (event.text.match(/「([^」]+)」/)?.[1] ?? "新穿搭");
    return `刚换上了${label}`;
  }
  if (type === "gift") {
    const label =
      (typeof meta.giftLabel === "string" && meta.giftLabel.trim()) ||
      (event.text.match(/「([^」]+)」/)?.[1] ?? "限定宅物周边");
    return `收到了礼物「${label}」并收进房间`;
  }
  if (type === "closet") {
    if (meta.closetOpen === true || event.text.includes("参观")) {
      return "打开隐藏柜看了她的梅露露收藏";
    }
    return "帮她把隐藏柜秘密收好了";
  }
  if (type === "unlock") {
    return "关系拉近，刚解锁了隐藏收藏柜";
  }
  if (type === "checkin") {
    return "今天已经打卡签过到";
  }
  if (type === "pat") {
    const partLabel =
      meta.part === "face" ? "脸颊" : meta.part === "body" ? "肩膀" : "头发";
    return meta.part === "face" ? `刚被戳了${partLabel}，有点羞恼` : `刚被摸了${partLabel}`;
  }
  if (type === "photo") {
    return "刚拍了一张拍立得纪念照";
  }
  if (type === "badge") {
    const name =
      (typeof meta.badgeName === "string" && meta.badgeName.trim()) ||
      (event.text.match(/「([^」]+)」/)?.[1] ?? "新成就");
    return `刚解锁成就「${name}」`;
  }
  if (type === "adopt") {
    return "刚入住这间桐乃小屋";
  }
  return null;
}

/**
 * 构建 L2 近期事件人话列表（排除 chat，去连续重复，最多 5 条）
 */
export function buildL2EventLines(events: EventLike[], maxItems = 5): string[] {
  const lines: string[] = [];
  for (const ev of events) {
    const line = formatEventToHuman(ev);
    if (!line) continue;
    if (lines[lines.length - 1] === line) continue;
    lines.push(line);
    if (lines.length >= maxItems) break;
  }
  return lines;
}

export function buildL2EventSummary(events: EventLike[], maxItems = 5): string {
  return buildL2EventLines(events, maxItems).join("\n");
}

export function formatL3MemoryLine(item: MemoryItemLike, today: string): string {
  const label =
    item.kind === "promise" && item.dueDate === today
      ? "今天的约定"
      : KIND_LABEL_MAP[item.kind] || "有关事实";
  return `- [${label}] ${item.text}`;
}

/**
 * 四层固定顺序组装 + 预算裁剪（总 <= 900 token；先砍 L3 再砍 L2，L0/L1 永不砍）
 */
export function assembleKirinoSystemPrompt({
  l1Text,
  l2Lines,
  l3Items,
  todayBeijing,
}: {
  l1Text: string;
  l2Lines: string[];
  l3Items: MemoryItemLike[];
  todayBeijing: string;
}): { systemPrompt: string; stats: PromptStats } {
  const l0 = L0_STATIC_PROMPT;
  const l1 = l1Text.trim();
  const l0Tokens = estimateTokens(l0);
  const l1Tokens = estimateTokens(l1);

  const keptL2 = l2Lines.filter((s) => s.trim()).slice(0, 5);
  const keptL3 = l3Items.filter((m) => m.text.trim()).slice(0, 5);
  let l2Trimmed = 0;
  let l3Trimmed = 0;

  const renderL2 = (arr: string[]) => (arr.length ? `${L2_HEADER}\n${arr.map((s) => `- ${s}`).join("\n")}` : "");
  const renderL3 = (arr: MemoryItemLike[]) =>
    arr.length ? `${L3_HEADER}\n${arr.map((m) => formatL3MemoryLine(m, todayBeijing)).join("\n")}` : "";

  const measure = () => {
    const l2Block = renderL2(keptL2);
    const l3Block = renderL3(keptL3);
    const l2Tokens = estimateTokens(l2Block);
    const l3Tokens = estimateTokens(l3Block);
    const totalTokens = l0Tokens + l1Tokens + l2Tokens + l3Tokens;
    return { l2Block, l3Block, l2Tokens, l3Tokens, totalTokens };
  };

  // 先按单层软限裁剪 L3，再裁剪 L2
  while (keptL3.length > 0 && estimateTokens(renderL3(keptL3)) > TOKEN_BUDGET.l3Max) {
    keptL3.pop();
    l3Trimmed += 1;
  }
  while (keptL2.length > 0 && estimateTokens(renderL2(keptL2)) > TOKEN_BUDGET.l2Max) {
    keptL2.pop();
    l2Trimmed += 1;
  }

  // 总预算 <= 900 硬裁剪：先砍 L3，再砍 L2，L0/L1 永不砍
  let m = measure();
  while (m.totalTokens > TOKEN_BUDGET.total && keptL3.length > 0) {
    keptL3.pop();
    l3Trimmed += 1;
    m = measure();
  }
  while (m.totalTokens > TOKEN_BUDGET.total && keptL2.length > 0) {
    keptL2.pop();
    l2Trimmed += 1;
    m = measure();
  }

  const blocks = [l0, l1, m.l2Block, m.l3Block].filter(Boolean);
  return {
    systemPrompt: blocks.join("\n\n"),
    stats: {
      l0Tokens,
      l1Tokens,
      l2Tokens: m.l2Tokens,
      l3Tokens: m.l3Tokens,
      totalTokens: m.totalTokens,
      l2Count: keptL2.length,
      l3Count: keptL3.length,
      l3Trimmed,
      l2Trimmed,
    },
  };
}
