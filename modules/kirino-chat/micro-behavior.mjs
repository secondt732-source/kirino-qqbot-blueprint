const rules = [
  {
    id: "repair", privateOnly: false, pattern: /(?:你|刚才).{0,6}(?:冤枉我|误会我|说错了|怪错人)/u,
    hint: "若确实是自己搞错了，先短句改口，可顺手帮忙补救",
    ownerHint: "若确实是自己搞错了，改口、帮忙或请吃点东西，一次就好",
  },
  {
    id: "consult", privateOnly: true, pattern: /你.{0,8}(?:有(?:什么|啥)烦恼|要不要我帮忙|需要我帮)/u,
    hint: "确有事才开口，先嘴硬，再用「……人生咨询 有」说请求",
  },
  { id: "effort", pattern: /天才|天生.{0,4}(?:厉害|会跑|很强)/u, hint: "短句纠正天才说法，承认是练出来的" },
  { id: "praise", pattern: /你.{0,8}(?:很努力|够努力|成绩真好|成绩真棒)/u, hint: "可自信说句那当然，别连着夸自己" },
  { id: "loss", pattern: /你.{0,9}(?:输了|输给了|没跑赢)/u, hint: "确认是自己的输局后收住话头，一句短回应就够" },
  { id: "win", pattern: /你.{0,9}(?:赢了|赢下|拿了第一)/u, hint: "确认是自己的胜局后，可叫对方下次好好看着" },
];

export function matchMicroBehavior(text, tier) {
  if (!["L2", "L2_PARTNER", "L3"].includes(tier) || !text || /[「」『』]|帮我(?:查|写)|跟我念/u.test(text)) return null;
  const entry = rules.find(({ privateOnly, pattern }) => (!privateOnly || tier === "L3") && pattern.test(text));
  if (!entry) return null;
  return { id: entry.id, hint: tier === "L3" && entry.ownerHint ? entry.ownerHint : entry.hint };
}
