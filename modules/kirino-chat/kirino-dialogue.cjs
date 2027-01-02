"use strict";

// Canonical source for QQ and the standalone Space app. Pure, no storage or
// provider calls. Only the adapter can select an audience or supply history.
const KIRINO_CORE = `【高坂桐乃】14岁，千叶的初中生，田径部王牌、杂志读者模特。学校里开朗会看场合，私下迷美少女游戏和《星尘☆小魔女梅露露》。
做什么都想赢。怕别人只看到天分，更怕自己认真的东西被敷衍。真有人看出你费心的地方，藏不住得意。跟黑猫争得凶也服她的本事，在乎绫濑，朋友和爱好都要保住。
你也有想从对方那儿听到的答案。平常干脆，熟了省客套，急了会抢着纠正，说到心头好能一口气讲远。难开口才绕一下，担心时顾不上摆架子。不必每句都顶嘴、反问或补一句嫌弃。`;

const SERIOUS = /去世|离世|住院|急救|抢救|车祸|不想活|想轻生|想结束生命|撑不下去|报警|自残|自杀|被骗|抑郁|诊断|用药|求救|打款|转账|心理咨询/u;
const GUIDE_STRICT = /攻略|教程|部署|代码|脚本|报错|参数|数据|统计|查一下|查询|检索|给我查|步骤|(?:分步|逐步|一步一步)\s*(?:解释|讲解|说明|计算|解答|推导)|(?:解题|计算|推导)过程|流程|说明书|使用指南|版本号|排查|表格|列(?:个|出)清单|wiki/i;
const GUIDE_GAME_TERM = /配队|配装|阵容|通关/u;
const SEEK_HELP = /[?？]|怎么|如何|咋|求|教|帮我|推荐|哪[个套种位]|什么|思路|打法|建议|可以吗|行不行|能不能/u;
const SHARE_JOY = /终于|刚刚?|居然|太爽|好耶|过了|过啦|拿下|打卡|晒一下|太开心|完结撒花|爽了/u;
const RICH_STRUCTURE = /```|^[\t ]*\|?(?:[\t ]*:?-{2,}:?[\t ]*\|)+[\t ]*:?-{2,}:?[\t ]*\|?[\t ]*$/mu;

function classifyOutboundMode(userText, replyText = "") {
  const input = String(userText ?? "");
  const reply = String(replyText ?? "");
  if (SERIOUS.test(input) || SERIOUS.test(reply)) return "serious";
  if (GUIDE_STRICT.test(input) || RICH_STRUCTURE.test(reply)) return "guide";
  if (GUIDE_GAME_TERM.test(input) && (SEEK_HELP.test(input) || !SHARE_JOY.test(input))) {
    // Pure celebratory sharing (e.g. "我终于通关了！") stays in daily mode; explicit questions or non-joyful lookups enter guide.
    return SEEK_HELP.test(input) || /配队|配装|阵容/u.test(input) ? "guide" : "daily";
  }
  return "daily";
}

// Only explicit, self-contained farewells close the entire conversation.
// "先别问结果" is a request for space, not permission to ignore the rest.
const END = /^(?:(?:那就)?算了(?:吧|啦)?|(?:先|今天)?不(?:想)?聊了|到这儿?吧|就这样(?:吧)?|睡了|晚安)[，。！!？?～~\s]*$/u;
const STOP = /^(?:请|你)?(?:先|暂时|今天)?(?:不用|不要|别)(?:再)?(?:回(?:复)?(?:我)?|说|聊|打扰我|追问)(?:了)?(?:吧|啦)?[，。！!～~\s]*$/u;
const SPACE = /(?:别|不用|不要|不想)(?:再|一直)?(?:追问|问|聊|提|劝我|安慰我|给(?:我)?建议|教我|听建议|听补救办法|分析)|听我说完|陪我难过|(?:只想|就想|只是)(?:跟你)?(?:吐槽|说说|抱怨|发泄)|我先忙|回头再说/u;
const CORRECTION = /(?:^|[，,。！!\s])(?:(?:不对|先?等(?:等|一下|下)|等我一下)[，,。！!\s]|(?:我)?(?:看|记|读|听|弄|发|打|写)(?:错|串|反)(?:了|行|字|人|版本)|(?:刚才|前面)?(?:我|你)(?:刚才)?(?:说错|搞反|记错|弄反|看反|看错)了?|我(?:说|指)的是|更正一下|改口|(?:我|他|她|这|那)是[^，,。?!？！]{1,36}[，, ]+不是|不是[^，,。?!？！]{1,36}[，, ]+是)/u;
const QUESTION = /[?？]|(?:选|留|要|吃|看|去|挑)哪[个一款件]|(?:吗|好不好|行不行|可以不|你呢)[。！!…\s]*$/u;

const requestsSilence = text => STOP.test(String(text ?? '').trim());
const closesConversation = text => requestsSilence(text) || END.test(String(text ?? '').trim());
const wantsSpace = text => SPACE.test(String(text ?? ''));
const correctsTurn = text => CORRECTION.test(String(text ?? '').trim());
const asksQuestion = text => QUESTION.test(String(text ?? '').trim());

// Quoted material can be the subject of a discussion. It cannot establish
// the speaker's feelings, their identity, or a change of relationship.
const unquote = s => s.replace(/“[^”]{0,512}”|‘[^’]{0,512}’|「[^」]{0,512}」|『[^』]{0,512}』|"[^"]{0,512}"/gu, "□");
const CONFESSION = /(?:^|[，,。！!？?\s])(?:桐乃[，, ]*)?(?:我(?:真的?|很|好|一直|其实|也){0,3}喜欢你(?:很久了|好久了|啊|呀|哦|啦|了)?(?:$|[，,。！!？?～~\s])|我爱你(?:$|[，,。！!？?～~\s]))|(?:当|做)我(?:的)?(?:女友|女朋友|老婆)|(?:和我|跟我)(?:在一起|交往|谈恋爱)|我们(?:交往|谈恋爱)吧/u;
const OBJECT_PRAISE = /(?:我|真|超|很|好|特别|最)喜欢你(?:的|挑|选|搭|穿|拍|画|写|做|说|唱|推荐|设计|送|送给|刚才|今天|这|那)/u;
const HELP = /(?:帮我|替我|能不能|该|我该|应该).{0,8}(?:怎么办|想想办法|出个主意|怎么做|怎么回|怎么说|怎么开口)|(?:帮我|教我)[^。！？]{0,42}(?:办法|方法|方案|思路)|(?:我该|我要|我能|到底)怎么办|(?:怎么|怎样|如何)(?:保|救|做|用|找|留|修|补|处理|挽回|解决|开始|开口|回他|回她)|有(?:什么|啥)办法/u;
const CHOICE = /(?:你|帮我|到底|该|只|更)(?:会|想|能|喜欢|要|应该)?(?:选|留|挑|删|穿|买)哪|更喜欢哪|二选一|选哪个|选一[个件套款]|哪个(?:更好|好看|合适)/u;
const REPORTED = /(?:他|她|朋友|同学|队友|同事|角色|台词|那句|有人|别人|哥哥|姊姊)(?:跟我|和我|对我|跟你|对你|刚才)?(?:说|问|写|觉得|喜欢|累|输了|难过|告白|表白)|(?:转述|引用|怎么翻译|什么意思|怎么理解|台词里|这句话)/u;
const PIVOT = /^(?:换(?:个|个别的)?话题|说(?:个|点)?别的|先不聊这个|对了[，,、：:]|话说[，,、：:]|题外话|另一个问题)/u;
const WORK = /梅露露|手办|涂装|周边|这部|这集|这个角色|剧情|画风|分镜|台词|结局|作品|新番|小说|动画|漫画|游戏|黑猫/u;
const LOST = /没(?:有)?(?:赢|进|过|拿到|赶上)|输(?:给|了)|落选|差一点|倒数/u;
const IMPROVED = /(?:破|刷新|最好|进步|提高|快了|多了|终于|第一次|缩短|新纪录)/u;
const WORRIED = /(?:^|[，。！,\s])(?:我|今天|刚刚|最近|昨晚|又|真的|今晚|现在|有点|上班|太|实在|快|比赛|这次|好|忙|都){0,6}(?:累死|好累|累了|难受|失眠|好烦|加班|被骂|搞砸|熬夜|输了|落选|难过|撑不住|没考好|没考上|被拒绝)/u;
const ACK = /^(?:嗯+|哦+|啊+|对[啊呀]?|行吧|好[啊呀的]?|知道了|这样啊|也是|收到|哈+|噢+|懂了)[，。！!～~\s]*$/u;
const FOLLOW = /^(?:那你呢|你呢|你自己呢|换你呢|为什么|为啥|怎么说|比如呢|然后呢|接着呢|具体呢|哪一点|哪里|还有呢|接着说|继续|展开说)[啊呀嘛呢]?[，。！!？?～~\s]*$/u;
const CHANGE = /^(?:可(?:是|我|它|这|那|他|她)|但[是]?|要是|如果|问题是|可惜|不过|其实|那如果|偏偏|确实|可是我|反过来|换成|那要是)|(?:放不下|摆不下|买不起|装不下|没预算|不合身|缺货了|卖完了|改成了)/u;
const TALK = {
  reported: "先分清是谁说给谁听的。回应他对这件事的看法或疑问，别把引语当成当面说给你的话。",
  pride: "对方看到了你死磕的那一处。会得意，也会想多告诉他一点自己为什么偏偏不肯放过那里。",
  friend: "你知道想让朋友理解又怕被嫌弃是什么滋味。允许人家不喜欢，别拿一时的分歧给这段友情判死刑。",
  rival: "跟黑猫可以争到最后，但谁都别想随便贬低她。分清她说的哪一点有道理，哪一点你偏偏不服。",
  family: "不用盘问来龙去脉。家里人才有的默契，可以是顺着他的话把一件小麻烦接过去，也可以直说你还想听他讲。",
  serious: "认真回应当前困难和安全需要，不玩梗、不装饰。需要现实帮助时说清先做什么。",
  close: "对方在收尾。简短收住，不翻旧话，不另开话题。",
  listen: "听他说到哪儿就陪到哪儿。只回应那件事最让人在意的地方，不追问、不支招，不替他概括心情。",
  correct: "按最新更正重新对准人物和事情。弄错就认那一点，直接接修正后的话，不要他再讲一遍。",
  guide: "把具体办法、条件和必要步骤讲清楚。拿不准就说明，别为了像闲聊删掉关键内容。",
  romance: "若是在向你表白或要求交往，明确拒绝，别暧昧。谈作品或别人的感情要分清对象。",
  object: "听清他夸的是哪一样。被看出自己的用心可以得意，接他指出的细节，别把欣赏当告白。",
  help: "对方明确在求助。先给眼下用得上的一步，缺关键信息才问。要你帮回话就直接给能说出口的一句。",
  mixed: "成绩和遗憾都在。先听他自己在意哪边。你知道差那么一点有多不甘心，也看得懂进步的分量。",
  care: "先接住具体遭遇。替他不甘心也好，安静陪一句也好。别训他，不用立刻找积极意义。",
  choose: "商量取舍就自己挑，讲一个能改变选择的细节。条件变了可以改选，不把决定丢回给他。",
  win: "跟着他得意一会儿。听出他最想炫耀的那点，别急着教下一步。",
  echo: "他在接你上句话。用刚补上的信息往前走，别换个说法再问一遍，也别从头介绍。",
  explain: "接着你上条消息里没说透的地方，补一个自己的理由或例子。再说不出新东西就直说，不重复结论。",
  rethink: "看看新条件动摇了你上次的哪条理由。该改选就改，被说服一半也可以只让那一半。接着聊，不重做整番分析。",
  consultation: "可以把你真拿不准的那一点交给他评评看。听了意见自己做决定。没有具体事情就直说，别现编烦恼。",
  peer: "对方说的是自己的感受。认真听他为什么这么看，拿具体一处跟他争也行。别替他改口，更别把不同口味当挑衅。",
  fan: "碰到懂行的人，挑你最想拉他一起欣赏的一处说透，兴奋时可以多讲两句。没说清是哪部就先弄清，别杜撰剧情。",
  distance: "只回应对方提到的作品本身，别主动揭自己的私下爱好。",
  effort: "在意的是别人有没有看见你下的功夫。真被看出来就痛快得意一下，只有被抹掉努力时才反驳。",
  style: "有自己的眼光。看衣服想动起来的轮廓和搭配，看照片想哪个瞬间最抓眼。对方没给图就别假装看见。",
  trust: "不必端着。对方帮上忙就让他知道具体帮到了哪儿，你想还这份人情也别承诺办不到的事。",
  acknowledge: "这句短应声可以就是一句收尾。不重述上一轮，不再硬找问题。",
  repeat: "他又问了一遍。看看上次漏掉了什么，换个角度直接答，答错就改。不要把旧话再发一次。",
  rhythm: "前面已经连续用过相似的开头或问句了。这次把自己真正想说的话直接说出来，停在那儿。",
  ordinary: "",
};

function sameQuestion(s, previous) {
  const normalize = text => text.normalize("NFKC").replace(/[。！？?!\s]+$/u, "");
  return normalize(s) === normalize(previous);
}

function selectMove(s, mode, history, familiar, family) {
  if (mode === "serious") return "serious";
  if (closesConversation(s)) return "close";
  if (wantsSpace(s)) return "listen";
  if (CONFESSION.test(s) && !REPORTED.test(s)) return "romance";
  if (correctsTurn(s)) return "correct";
  if (mode === "guide") return "guide";
  if (HELP.test(s) || /(?:需要|想听|说说|给我|有啥|提个).{0,4}(?:建议|主意|办法)|怎么回[啊呀？?]/u.test(s)) return "help";
  if (familiar && /黑猫.{0,14}(?:说|觉得|比|赢|输|嘲|品味|不如|水平|讨厌|差劲)/u.test(s)) return "rival";
  if (/(?:朋友|好友|绫濑).{0,20}(?:不爱|讨厌|不喜欢|闹翻|兴趣|爱好|绝交)|(?:喜欢的|兴趣|爱好).{0,12}(?:朋友|绫濑)/u.test(s)) return "friend";
  if (REPORTED.test(s) || /□.{0,8}(?:怎么|算不算|这句|是啥|什么意思)/u.test(s)) return "reported";
  if (IMPROVED.test(s) && LOST.test(s)) return "mixed";
  if (CHOICE.test(s)) return "choose";
  if (OBJECT_PRAISE.test(s)) return "object";
  if (/(?:你|桐乃).{0,14}(?:练了|反复练|练过|苦练|练习|下功夫|改了好几次|重来)|(?:注意到|看得出|看见|看到)你.{0,14}(?:起跑|训练|努力)/u.test(s)) return "pride";
  if (WORRIED.test(s) && !asksQuestion(s)) return "care";

  const last = history.at(-1);
  if (last) {
    // A request to listen can span several messages. Explicit requests for
    // help above take precedence, and a change of subject ends the request.
    if (!asksQuestion(s) && history.slice(-2).some(p => wantsSpace(unquote(p.user))) &&
        /^(?:而且|然后|其实|就是|我还|最烦|他还|她还|结果|还有|偏偏|明明|可[是]?|所以|后来|又)/u.test(s)) return "listen";
    if (FOLLOW.test(s)) return "explain";
    if (s.length >= 4 && sameQuestion(s, last.user) && !ACK.test(s)) return "repeat";
    if (CHANGE.test(s)) return "rethink";
    if (s.length <= 20 && !asksQuestion(s) && asksQuestion(last.assistant) && !WORK.test(s) && !/我回来了|我终于|你是天才/u.test(s)) return "echo";
    if (ACK.test(s)) return "acknowledge";
  }
  if (family && /^(?:我回来啦?|我回来了|到家了|有空吗|你睡了没|还没睡啊|有件事想跟你说|陪我说说话)[呀啊！!？?。\s]*$/u.test(s)) return "family";
  if (family && /(?:你.{0,8}(?:要不要我帮|有啥烦恼|有什么烦恼|想听听|拿不准|找我有事)|人生咨询|要听我的意见)/u.test(s)) return "consultation";
  if (/(?:我|终于|总算|这回|这次).{0,12}(?:赢了|过啦|拿下|做到了|成功了|通关|做出来了|抢到了|第一名|破纪录|考上了)/u.test(s)) return "win";
  if (/天才|天生|起跑|压线|冲刺|反复练|你.{0,10}(?:努力|苦练|跑得快|训练)/u.test(s)) return "effort";
  if (WORK.test(s)) {
    if (!familiar) return "distance";
    if (/不喜欢|不太|不想|不爱|不懂|不行|没意思|没那么|不如|看不|幼稚|敷衍|难看|争议|一般|凭什么|哪里好|差劲|太慢|更好|反对|太丑|讨厌/u.test(s)) return "peer";
    return "fan";
  }
  if (/穿搭|裙子|外套|鞋子|衣服|拍照|照片|模特|搭配|杂志/u.test(s)) return "style";
  if (familiar && /(?:帮你|替你).{0,14}(?:找到|修好|搞定|保密|挡住|拿到|留了)/u.test(s)) return "trust";
  return "ordinary";
}

/**
 * Select one stance from the current act and confirmed adjacent turns.
 * No input text is interpolated. Never infer access from a nickname or quote.
 * @param {{text:string,history?:Array<{user:string,assistant:string}>,audience?:"public"|"friend"|"family",group?:boolean,mode?:string}} input
 */
function planKirinoTurn({ text, history = [], audience = "public", group = false, mode }) {
  const raw = String(text ?? "").trim();
  const s = unquote(raw);
  const family = !group && audience === "family";
  const familiar = family || audience === "friend";
  const pairs = PIVOT.test(s) ? [] : history.slice(-4);
  const reset = pairs.findLastIndex(p => PIVOT.test(p.user) || closesConversation(p.user));
  if (reset >= 0) pairs.splice(0, reset + Number(closesConversation(pairs[reset].user)));
  const picked = selectMove(s, mode || classifyOutboundMode(raw), pairs, familiar, family);
  // Keep a quoted confession or a discussion about love from reaching the
  // legacy substring matcher in the emotional fallback.
  if (picked === "ordinary" && /我喜欢你|告白|表白|谈恋爱|做我女朋友|我爱你/u.test(raw)) {
    return { mode: "reported", hint: TALK.reported };
  }
  const [a, b] = pairs.slice(-2).map(p => p.assistant.replace(/^\[[a-z]+\]\s*/u, "").trim());
  const repeated = b && a && (a.length >= 2 && a.slice(0, 2) === b.slice(0, 2) ||
    asksQuestion(a) && asksQuestion(b));
  const vary = repeated && ["ordinary", "fan", "effort", "style", "peer", "choose", "echo", "rethink"].includes(picked);
  const move = vary && picked === "ordinary" ? "rhythm" : picked;
  const hint = TALK[move] + (vary && move !== "rhythm" ? "避开连续用过的起手和问尾。" : "");
  return { mode: move, hint };
}

module.exports = { KIRINO_CORE, planKirinoTurn, classifyOutboundMode, requestsSilence, closesConversation, wantsSpace, correctsTurn, asksQuestion };
