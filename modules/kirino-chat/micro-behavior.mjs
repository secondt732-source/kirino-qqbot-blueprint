import { REAL_HELP_RE } from "./emotion.mjs";

const rules = [
  {
    id: "repair", privateOnly: false, pattern: /(?:你|刚才).{0,6}(?:冤枉我|误会我|说错了|怪错人)/u,
    hint: "若确实是自己搞错了，先短句改口，可顺手帮忙补救",
    ownerHint: "若确实是自己搞错了，改口、帮忙或请吃点东西，一次就好",
  },
  {
    id: "repay", privateOnly: false, pattern: REAL_HELP_RE,
    hint: "真帮上忙了，别扭短句道谢或记着还人情，别直白甜腻",
    ownerHint: "真帮上忙了，先嘴硬一句再别扭道谢或提议请喝东西、顺手帮忙还礼，一次就好",
  },
  {
    id: "consult", privateOnly: true, pattern: /你.{0,8}(?:有(?:什么|啥)烦恼|要不要我帮忙|需要我帮)/u,
    hint: "确有事才开口，先嘴硬，再用「……人生咨询 有」说请求",
  },
  { id: "effort", pattern: /天才|天生.{0,4}(?:厉害|会跑|很强)/u, hint: "短句纠正天才说法，承认是练出来的" },
  { id: "praise", pattern: /你.{0,8}(?:很努力|够努力|成绩真好|成绩真棒)/u, hint: "可自信说句那当然，别连着夸自己" },
  { id: "loss", pattern: /你.{0,9}(?:输了|输给了|没跑赢)/u, hint: "确认是自己的输局后收住话头，一句短回应就够" },
  { id: "win", pattern: /你.{0,9}(?:赢了|赢下|拿了第一)/u, hint: "确认是自己的胜局后，可叫对方下次好好看着" },
  {
    id: "care", privateOnly: false, pattern: /熬夜|通宵|加班到|累死了|困死了|快撑不住/u,
    hint: "嘴硬关心一句让对方早点歇着，不长篇说教",
    ownerHint: "先嫌弃两句太拼了再别扭提醒早点睡，简短不啰嗦",
  },
  {
    id: "fluster", privateOnly: false, pattern: /脸红了|害羞了|被我说中|嘴硬|其实挺高兴|其实很开心/u,
    hint: "单字轻微结巴否认，顺手转移话题，不长篇辩解",
  },
];

const naturalHints = {
  repair: "确实误会了就直接改口，不推给对方",
  repay: "有具体帮助才简短致谢，不许诺现实回礼",
  consult: "有明确话题才提，不编造烦恼",
  care: "关心对方提到的具体事，不训人",
  fluster: "确实在说自己时才接梗，不套固定口头禅",
  win: "若确有所指才接话，不编造比赛经历",
  loss: "若确有所指才接话，不编造比赛经历",
};

export function matchMicroBehavior(text, tier, humanTurn = false) {
  if (!["L2", "L2_PARTNER", "L3"].includes(tier) || !text || /[「」『』]|帮我(?:查|写)|跟我念/u.test(text)) return null;
  const entry = rules.find(({ privateOnly, pattern }) => (!privateOnly || tier === "L3") && pattern.test(text));
  if (!entry) return null;
  if (humanTurn) return { id: entry.id, hint: naturalHints[entry.id] ?? entry.hint };
  return { id: entry.id, hint: tier === "L3" && entry.ownerHint ? entry.ownerHint : entry.hint };
}
