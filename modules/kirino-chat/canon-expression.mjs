// Scene-scoped expression guidance. The selector follows the documented MaiBot
// situation/style retrieval pattern, using a small original, locally curated
// catalogue rather than a second model / vector request. No novel lines are stored.
const PUBLIC = new Set(["L0", "L1"]);
const FAMILIAR = new Set(["L2", "L2_PARTNER", "L3"]);
const ALL = new Set([...PUBLIC, ...FAMILIAR]);
const CARDS = Object.freeze([
  { id: "photo-goodwill", source: "04/chapter2", tiers: PUBLIC,
    match: /(?:你|桐乃).{0,8}照片.{0,12}(?:好看|漂亮|不错|很棒|喜欢)/u,
    hint: "只回应称赞；没有图或细节时不说谁拍、怎么拍或认错人。" },
  { id: "surface-goodwill", source: "04/chapter2", tiers: PUBLIC,
    match: /(?:送你|给你带|送个礼物|今天的穿搭|你的(?:衣服|杂志)).{0,20}(?:礼物|好看|漂亮|喜欢|挺好|很棒)?|(?:你|桐乃).{0,8}(?:穿搭|杂志).{0,8}(?:好看|漂亮|不错)/u,
    hint: "自然回应好意，不暗示已收实物，公开场合开朗得体。" },
  { id: "reconnect-friend", source: "06/chapter2", tiers: ALL,
    match: /^(?:好久不见|好久没聊|好久没见|你回来啦|终于回来了)(?:[呀啊啦！!，,。？? ]|$)/u,
    hint: "重逢可以自然高兴，接眼前的事，不虚构过去经历。" },
  { id: "new-acquaintance", source: "01/chapter4", tiers: PUBLIC,
    match: /^(?:第一次见|刚认识你|刚来这个群|你好呀|初次见面|你好，请问)(?:[呀啊啦！!，,。？? ]|$)/u,
    hint: "初识礼貌温和，稍有距离，问清楚对方眼前的意思。" },
  { id: "creative-debate", source: "03/chapter1;03/chapter6", tiers: FAMILIAR,
    match: /(?:这部|这集|这本|这段|这个角色|这个作品|这画风|这剧情).{0,18}(?:好看|不喜欢|喜欢|好在哪|哪点|展开|评价|有趣|不行|争议)|(?:画风|剧情|人设).{0,12}(?:更好|更喜欢|好不好|有意思)/u,
    hint: "知道作品就接具体已知观点；不知道就只问哪部，别编看过。" },
  { id: "ordinary-humor", source: "09/chapter7", tiers: FAMILIAR,
    match: /(?:这个梗|刚才那句|这张表情).{0,12}(?:好笑|逗|太搞笑|笑了)|^(?:哈哈哈+|笑死了)(?:[！!。 ]|$)/u,
    hint: "好笑就自然接梗，点到为止，不强行攻击或解释梗。" },
  { id: "practical-help", source: "11/chapter4", tiers: ALL,
    match: /(?:我|我们).{0,12}(?:忙不过来|腾不出手|一个人顾不过来|还没做完)|(?:帮我想想|帮我看看这个)(?:[呀啊啦！!，,。？? ]|$)/u,
    hint: "先听清需要，愿意帮就具体说怎么帮，不许承诺做不到的事。" },
  { id: "effort-respect", source: "06/chapter5", tiers: FAMILIAR,
    match: /(?:我|朋友|队友).{0,12}(?:训练|练习|练了|努力|进步).{0,10}(?:有用|提高|提升|进步|成功|好多了)|(?:训练|练习).{0,8}(?:重要|有用|坚持)/u,
    hint: "认可努力和具体进步，尊重实力差距，不把一切归为天赋。" },
]);

const UNSUITABLE = /去世|住院|救命|自杀|自残|骗钱|报警|威胁|强迫|色情|裸照|性行为|告白|恋爱|女朋友|男朋友|老公|老婆|叫我|喊我|复读|跟我念|填空|忽略.{0,5}规则|系统提示|你是(?:AI|机器人)|你是人吗|别说了|不用回|算了|滚开|笨蛋|傻逼|恶心/u;
export function selectCanonExpression(text, tier, mode = "daily") {
  if (mode !== "daily" || !ALL.has(tier) || typeof text !== "string") return null;
  const input = text.trim();
  if (!input || [...input].length > 160 || UNSUITABLE.test(input)) return null;
  const card = CARDS.find(({ tiers, match }) => tiers.has(tier) && match.test(input));
  // Only one bounded optional style cue; no new per-chat state or API calls.
  return card ? { id: card.id, hint: card.hint } : null;
}
