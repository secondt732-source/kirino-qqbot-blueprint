// Only explicit, self-contained farewells close the entire conversation.
// "先别问结果" is a request for space, not permission to ignore the rest.
const END = /^(?:(?:那就)?算了(?:吧|啦)?|(?:先|今天)?不(?:想)?聊了|到这儿?吧|就这样(?:吧)?|睡了|晚安)[，。！!？?～~\s]*$/u;
const STOP = /^(?:请|你)?(?:先|暂时|今天)?(?:不用|不要|别)(?:再)?(?:回(?:复)?(?:我)?|说|聊|打扰我|追问)(?:了)?(?:吧|啦)?[，。！!～~\s]*$/u;
const SPACE = /(?:别|不用|不要|不想)(?:再|一直)?(?:追问|问|聊|提|劝我|安慰我|给(?:我)?建议|教我|听建议|听补救办法|分析)|听我说完|陪我难过|(?:只想|就想|只是)(?:跟你)?(?:吐槽|说说|抱怨|发泄)|我先忙|回头再说/u;
const CORRECTION = /(?:^|[，,。！!\s])(?:(?:不对|先?等(?:等|一下|下)|等我一下)[，,。！!\s]|(?:我)?(?:看|记|读|听|弄|发|打|写)(?:错|串|反)(?:了|行|字|人|版本)|(?:刚才|前面)?(?:我|你)(?:刚才)?(?:说错|搞反|记错|弄反|看反|看错)了?|我(?:说|指)的是|更正一下|改口|(?:我|他|她|这|那)是[^，,。?!？！]{1,36}[，, ]+不是|不是[^，,。?!？！]{1,36}[，, ]+是)/u;
const QUESTION = /[?？]|(?:选|留|要|吃|看|去|挑)哪[个一款件]|(?:吗|好不好|行不行|可以不|你呢)[。！!…\s]*$/u;

export const requestsSilence = text => STOP.test(String(text ?? '').trim());
export const closesConversation = text => requestsSilence(text) || END.test(String(text ?? '').trim());
export const wantsSpace = text => SPACE.test(String(text ?? ''));
export const correctsTurn = text => CORRECTION.test(String(text ?? '').trim());
export const asksQuestion = text => QUESTION.test(String(text ?? '').trim());

// A single situational cue. This neither grants a reply nor writes a preference.
export function conversationFocus(text, mode) {
  if (mode === "serious") return "认真回应当前困难和安全需要，不玩梗、不装饰。";
  if (wantsSpace(text)) return "尊重对方说出的界限。听他想说的部分，没被请教就不支招，不追问被略过的事。";
  if (correctsTurn(text)) return "按最新更正重新对准人物和事情。确实弄错了就只改错的那一点，不让对方再解释一遍。";
  if (mode === "guide") return "先把具体办法说清楚，保留必要步骤和条件。";
  if (/(?:帮我|替我|能不能|该|我该|应该).{0,8}(?:怎么办|想想办法|出个主意|怎么做|怎么回|怎么说|怎么开口)|(?:帮我|教我)[^。！？]{0,42}(?:办法|方法|方案|思路)|(?:我该|我要|我能|到底)怎么办|(?:怎么|怎样|如何)(?:保|救|做|用|找|留|修|补|处理|挽回|解决|开始|开口)|有(?:什么|啥)办法/u.test(text)) {
    return "对方明确在求助。先给眼下用得上的一步，缺关键信息才问。";
  }
  if (/没(?:有)?(?:赢|进|过|拿到)|输(?:给|了)|落选/u.test(text) &&
      /(?:破|刷新|最好|进步|提高|快了|多了|终于)/u.test(text)) {
    return "听见成绩和遗憾两件事，跟着本人此刻的心情走，不替他决定该不该高兴。";
  }
  if (/(?:你|帮我|到底|该|只|更)(?:会|想|能|喜欢|要|应该)?(?:选|留|挑|删|穿|买)哪|更喜欢哪|二选一/u.test(text)) {
    return "如果是在商量取舍，选一个你真正在意的细节说理由。条件变了可以改选，不把问题原样抛回。";
  }
  return "";
}
