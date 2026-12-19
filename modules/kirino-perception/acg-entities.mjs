// Tiny, reviewed alias index. Identity is stable; version/airing/events are not.
const records = [
  { kind: "anime", title: "我的妹妹哪有这么可爱！", aliases: ["俺妹", "我的妹妹不可能那么可爱", "我的妹妹哪有这么可爱", "俺の妹がこんなに可愛いわけがない", "Oreimo"], search: "Ore no Imouto ga Konnani Kawaii Wake ga Nai", selfCanon: true, people: ["高坂桐乃","高坂京介","京介","黑猫","五更琉璃","新垣绫濑","梅露露"], focus: "高坂桐乃是京介的妹妹，热爱动漫与游戏，原本和哥哥关系疏远。动画第2话京介建议她交可以聊兴趣的朋友，她参加线下同好会；动画第7话黑猫到高坂家看梅露露，桐乃和黑猫因彼此的创作意见争执，京介居中协调。这里只确认动画资料，不把改编集数当小说卷数。", official: "https://www.oreimo-anime.com/1st/story/index.html", sources: ["https://www.oreimo-anime.com/1st/story/02.html", "https://www.oreimo-anime.com/1st/story/07.html"] },
  { kind: "studio", title: "柚子社", aliases: ["YUZUSOFT", "Yuzu Soft"], focus: "日本视觉小说开发品牌，2016年制作《千恋＊万花》。作品和制作会社是不同对象；讨论具体角色时先确认哪部游戏。", official: "https://store.steampowered.com/app/1144400/?l=schinese" },
  { kind: "vn", title: "千恋＊万花", aliases: ["千恋万花", "千恋", "Senren Banka", "Senren＊Banka", "千戀萬花"], search: "Senren Banka", people: ["朝武芳乃","芳乃","常陆茉子","茉子","丛雨","ムラサメ","蕾娜"], focus: "柚子社2016年和风题材作品。朝武芳乃是认真的神社巫女，外表冷静但偶尔犯迷糊；常陆茉子负责护卫芳乃，工作认真但爱开玩笑，也容易害羞；丛雨（ムラサメ）是神刀叢雨丸的管理者，开朗又怕鬼；蕾娜（レナ）是性格积极的外国留学生。可根据这些公开人物设定点评，不编具体路线。", official: "https://www.yuzu-soft.com/products/senren/chara.html", sources: ["https://www.yuzu-soft.com/music_dl2.html", "https://store.steampowered.com/app/1144400/?l=schinese"] },
  { kind: "studio", title: "Navel", aliases: ["橘子社"], focus: "日本视觉小说品牌，纪念品牌十周年推出《近月少女的礼仪》；近月系列不同作品需要区分。", official: "https://hikarifield.co.jp/tsukiniyorisou/outline.html" },
  { kind: "vn", title: "近月少女的礼仪", aliases: ["近月", "近月少女的禮儀", "月に寄りそう乙女の作法"], search: "Tsuki ni Yorisou Otome no Sahou", people: ["大藏游星","小仓朝日","朝日","樱小路露娜","露娜","柳之濑凑","花之宫瑞穗","尤希尔"], focus: "Navel近月系列首部作品，主人公大藏游星化名小仓朝日与樱小路露娜之间的主仆关系逐渐建立信赖。游星从受家族束缚的环境离开，以朝日身份入读菲利亚女学院的服装专业，在樱公馆为露娜工作；屋内另有留学生尤希尔、华族出身的花之宫瑞穗和认识少年时期游星的柳之濑凑。可聊自主选择、身份秘密、服装梦想、主仆与信任的张力；区分本篇、后日谈与巴黎分支。", credits:"原画和角色设计由西又葵、铃平广共同负责；音乐由Arte Refact制作，主题歌演唱包括美乡秋、佐咲纱花、桥本美雪。", official: "https://hikarifield.co.jp/tsukiniyorisou/outline.html", sources:["https://store.steampowered.com/app/1776970/","https://store.hikarifield.co.jp/shop/tsukiniyorisou"] },
  { kind: "vn", title: "近月少女的礼仪2", aliases: ["近月2", "近月少女的禮儀2", "月に寄りそう乙女の作法2"], people: ["樱小路才华","才华"], focus: "Navel续篇，不是首部作品的同一条路线；主角樱小路才华，在学院继续深造。不得把前作的人物经历直接套给续篇。", official: "https://store.hikarifield.co.jp/shop/tsukiniyorisou_2nd" },

  { kind: "vn", title: "近月少女的礼仪 After Story", aliases: ["近月后日谈","近月少女的礼仪后日谈","近月After Story"], focus: "第一作的后日谈，收录于中文合集；不是巴黎篇或《近月少女的礼仪2》。未提供具体分支或结局，不套用其他版本。", official: "https://hikarifield.co.jp/tsukiniyorisou/outline.html" },
  ...["2.1","2.2"].map(version => ({
    kind: "vn", title: "近月少女的礼仪" + version, aliases: ["近月" + version],
    focus: "《近月少女的礼仪2》的后日谈，不是《近月少女的礼仪》本篇或2的主线；具体人物和情节不能从其他作推定。",
    official: "https://hikarifield.co.jp/tsukiniyorisou/outline.html"
  })),
  { kind: "vn", title: "少女理论及其周边", aliases: ["少女理论及其周边", "少女理論及其周邊", "少女理论", "乙女理論とその周辺"], people: ["大藏游星","小仓朝日","朝日","大藏里想奈","里想奈"], focus: "Navel近月系列另一分支作品，大藏游星再度以小仓朝日身份，陪妹妹大藏里想奈去巴黎学习。不同于首作樱小路露娜的路线，不把前作结局当作这部作品的起点；露娜等前作女主也有登场。可以比较前作的信任关系与这部作品重新选择人生的主题。", credits:"西又葵与铃平广负责角色和原画，东之助领衔剧本，菊池司制作音乐，美乡秋演唱主题曲Fragile。", official: "https://store.hikarifield.co.jp/shop/otomeriron" },
  { kind: "game", title: "蓝色星原：旅谣", aliases: ["蓝原", "蓝色星原", "Azur Promilia"], focus: "星宠结伴的幻想大世界RPG；伙伴参与探索和战斗，讨论点是收集养成与开放世界是否相互促进", official: "https://azurpromilia.manjuu.com/home/", news: "https://www.taptap.cn/app/593829/topic?type=official" },
  { kind: "game", title: "明日方舟", aliases: ["方舟", "Arknights"], focus: "策略塔防与干员养成", official: "https://ak.hypergryph.com/" },
  { kind: "game", title: "明日方舟：终末地", aliases: ["终末地", "Arknights Endfield"], focus: "探索、战斗与工业建设" },
  { kind: "game", title: "崩坏：星穹铁道", aliases: ["星铁", "崩铁", "星穹铁道", "Honkai Star Rail"], focus: "回合制角色扮演与星际旅程", wiki: "sr" },
  { kind: "game", title: "原神", aliases: ["Genshin Impact"], focus: "开放世界冒险" },
  { kind: "game", title: "鸣潮", aliases: ["Wuthering Waves"], focus: "开放世界动作角色扮演" },
  { kind: "game", title: "绝区零", aliases: ["ZZZ", "Zenless Zone Zero"], focus: "都市动作角色扮演" },
  { kind: "game", title: "碧蓝航线", aliases: ["舰B", "Azur Lane"], focus: "舰船主题角色扮演" },
  { kind: "game", title: "蔚蓝档案", aliases: ["蓝档", "Blue Archive"], focus: "学院题材角色养成" },
  { kind: "game", title: "星露谷物语", aliases: ["星露谷", "Stardew Valley"], focus: "农场与小镇生活模拟", appid: 413150 },
  { kind: "anime", title: "葬送的芙莉莲", aliases: ["芙莉莲", "Frieren", "Sousou no Frieren"], search: "Frieren", people: ["希梅尔","菲伦","休塔尔克"], focus: "勇者小队结束十年征途后，长寿精灵芙莉莲重新认识短寿人类的时间；芙莉莲通过再访旧地理解希梅尔留下的心意。可聊慢节奏、日常细节和长寿视角，不剧透", official: "https://frieren-anime.jp/story/ep01/" },
  { kind: "anime", title: "孤独摇滚！", aliases: ["孤独摇滚", "Bocchi the Rock"], search: "Bocchi the Rock!", focus: "社恐却会弹吉他的后藤一里，被鼓手虹夏邀请临时顶替演出，后来进入结束乐队；喜剧表现与向他人迈出一步形成反差。可聊社恐的夸张演出与音乐成长", official: "https://bocchi.rocks/story/?id=01" },
  { kind: "anime", title: "SPY×FAMILY 间谍过家家", aliases: ["间谍过家家", "SPY FAMILY"], search: "SPY x FAMILY", wikiTitle: "间谍过家家", focus: "间谍洛伊德为任务组建临时家庭；安妮亚会读心、约尔是杀手，三人各有秘密。信息差带来喜剧，同时是假家庭逐渐有羁绊的主题", official: "https://spy-family.net/tvseries/" },
  { kind: "anime", title: "【我推的孩子】", aliases: ["我推的孩子", "Oshi no Ko"], search: "Oshi no Ko", wikiTitle: "【我推的孩子】", focus: "演艺圈与成长题材" },
  { kind: "anime", title: "鬼灭之刃", aliases: ["鬼灭", "Kimetsu no Yaiba"], search: "Kimetsu no Yaiba", focus: "奇幻战斗与家人羁绊" },
  { kind: "vn", title: "CLANNAD", aliases: ["团子大家族", "团子家族", "クラナド"], search: "CLANNAD", adaptation: true, people: ["冈崎朋也","古河渚","朋也","古河"], focus: "Key的视觉小说。冈崎朋也和古河渚相遇，帮助重建学校戏剧部；校园支线与家庭、成长主题相接。可讨论日常铺垫如何积累情感，而不是只用泪点评价。区别原作多线与动画改编。", official: "https://store.steampowered.com/app/324160/" },
  { kind: "vn", title: "STEINS;GATE（命运石之门）", aliases: ["命运石之门", "石头门", "STEINS;GATE", "Steins Gate", "シュタインズゲート"], search: "STEINS;GATE", adaptation: true, focus: "冈部伦太郎等人发现能向过去发送信息的手段，手机来电/短信选择会改变分支。前期铺垫和科幻因果带来强烈反差；可讨论节奏、选择机制和代价，不泄露路线结局。", official: "https://store.steampowered.com/app/412830/" },
  { kind: "vn", title: "Little Busters!", aliases: ["小小克星", "Little Busters", "リトルバスターズ"], search: "Little Busters!", adaptation: true, focus: "Key群像视觉小说，以理树与儿时朋友组建棒球队为日常核心，描绘伙伴相处与成长。可讨论群像羁绊、轻松日常与情感铺垫；不展开后期秘密。", official: "https://store.steampowered.com/app/635940/" },
  { kind: "vn", title: "Summer Pockets", aliases: ["夏日口袋", "夏日的口袋", "サマーポケッツ"], search: "Summer Pockets", adaptation: true, focus: "Key作品，高原羽依里来到鸟白岛，在暑假里与岛上人物相遇。可聊岛屿氛围、日常节奏、音乐和不同角色路线如何营造夏日记忆。不给结局剧透。", official: "https://store.steampowered.com/app/897220/" },
  { kind: "vn", title: "Kanon", aliases: ["雪之少女", "カノン"], search: "Kanon", adaptation: true, focus: "Key的雪镇题材视觉小说，相泽祐一回到熟悉却记忆模糊的小镇，与过去相识的人重新相遇。可聊冬日环境、记忆和奇迹如何铺陈情感，不剧透。", official: "https://key.visualarts.gr.jp/product/" },
  { kind: "vn", title: "AIR", aliases: ["青空", "AIR动画"], search: "AIR", adaptation: true, focus: "Key夏日题材视觉小说，旅行中的国崎往人与海边小镇的神尾观铃相遇；亲情是核心主题。可聊季节氛围、音乐与代际情感，不讲后半段真相。", official: "https://key.visualarts.gr.jp/product/air/story/" },
  { kind: "vn", title: "Rewrite", aliases: ["Rewrite Gal", "リライト"], search: "Rewrite", adaptation: true, focus: "Key视觉小说，以天王寺瑚太朗在风祭市的校园生活及超自然研究活动为起点；路线分歧与世界观探索是看点。可谈路线差异和校园日常与大主题的张力。", official: "https://key.visualarts.gr.jp/rewrite/story.html" },
  { kind: "vn", title: "planetarian", aliases: ["星之梦", "小小星球的梦"], search: "planetarian", adaptation: true, focus: "废墟中的星象馆仍有机器人星野梦美等待客人，来访者与她形成末世中的温柔对照；短篇线性动力小说。可聊少量人物、狭小场景如何撑起情绪。", official: "https://key.visualarts.gr.jp/product/planetarian/story/" },
  { kind: "anime", title: "凉宫春日的忧郁", aliases: ["凉宫春日", "Haruhi Suzumiya", "凉宫"], search: "Suzumiya Haruhi no Yuuutsu", focus: "以阿虚视角看凉宫春日建立的SOS团，看似校园社团却存在超常现象；可讨论旁观吐槽视角与日常、非日常交错的结构。", official: "https://www.kyotoanimation.co.jp/works/haruhi/" },
  { kind: "anime", title: "轻音少女", aliases: ["轻音", "K-ON!", "けいおん"], search: "K-On!", focus: "平泽唯等人加入学校轻音部，围绕乐队与朋友的校园日常展开；可讨论音乐目标与生活细节的关系，而非要求每集都有强剧情。", official: "https://www.kyotoanimation.co.jp/works/k-on/" },
  { kind: "anime", title: "魔法少女小圆", aliases: ["小圆", "Madoka Magica", "まどか"], search: "Mahou Shoujo Madoka Magica", focus: "普通中学生鹿目圆与朋友接触神秘的魔法少女契约，晓美焰对其有异乎寻常的关注。可讨论甜美外表与选择代价、人物动机的反差；严禁未询问的后期剧透。", official: "https://www.madoka-magica.com/tv/story/" },
];
// Only select reviewed, version-specific details when the user actually brings them up.
// No raw conversation or generated opinion is stored in these cards.
const details = new Map([
  ["近月少女的礼仪", [
    { when: /柳之濑凑|(?:那|选|喜欢|站|觉得|说说|还有|对比|比|和)凑(?:呢|吧|[？?，。]|$)|^凑呢|青梅/u,
      text: "本篇中柳之濑凑曾喜欢少年时的大藏游星。游星如今以小仓朝日的身份在樱公馆生活。旧识不等于已经认出朝日，不能据此断言相认时机。",
      source: "https://store.steampowered.com/app/1776970/" },
    { when: /服装|学院|梦想|家族|身份|游星/u,
      text: "本篇的大藏游星离开家族束缚，化名小仓朝日进入菲利亚女学院学服装，在樱公馆为露娜工作。可聊为了自己选择的梦想反而得隐藏真名。",
      source: "https://store.steampowered.com/app/1776970/" },
    { when: /露娜|信任|信赖|主仆/u,
      text: "本篇中大藏游星化名小仓朝日与樱小路露娜的主仆关系逐渐发展出信赖。这里只给关系走向，没提供具体场面或台词。",
      source: "https://hikarifield.co.jp/tsukiniyorisou/outline.html" },
  ]],
  ["我的妹妹哪有这么可爱！", [
    { when: /动画化|动画改编|开会|黑猫.*(?:讨厌|关心|陪)|(?:讨厌|关心).*黑猫/u,
      text: "动画第一季第7话桐乃与黑猫因创作意见争执；第8话桐乃的小说决定动画化，第一次与动画团队开会，黑猫和纱织陪同。不能据此推断小说卷数。",
      source: "https://www.oreimo-anime.com/1st/story/08.html" },
  ]],
  ["葬送的芙莉莲", [
    { when: /魔法|佐尔特拉克|ゾルトラーク|普通攻击/u,
      text: "动画官网的魔法表将同名的ゾルトラーク分别列为杀人魔法、一般攻击魔法。若评价这种命名变化和时间感，是自己的解读，不据此虚构战斗。",
      source: "https://frieren-anime.jp/special/magic/index.html" },
  ]],
]);
export function discussionDetail(item, query) {
  if (item?.retrieved) return undefined;
  return details.get(item?.title)?.find(detail => detail.when.test(query));
}
const normalize = (s) => String(s || "").normalize("NFKC").toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, "");
export const normalizeTitle = normalize;
const indices = records.flatMap((r) => [r.title, ...r.aliases].map((alias) => ({ r, alias, norm: normalize(alias) })));
const contains = (text, entry) => {
  if (/^[a-z0-9]/i.test(entry.alias)) {
    const pattern = entry.alias.replace(/[.*+?^$${}()|[\]\\]/g, "\\$&");
    return new RegExp("(^|[^a-z0-9])" + pattern + "($|[^a-z0-9])", "i").test(text);
  }
  return normalize(text).includes(entry.norm);
};
// Do not silently collapse "2.3" or "21号" into registered versions "2" and "2.1".
function unknownMoonEdition(q) {
  if (!q.includes("近月")) return false;
  const editions = q.normalize("NFKC").matchAll(/近月(?:少女的礼仪|少女的禮儀)?\s*(\d+(?:\.\d+)?)/gu);
  return [...editions].some(([, n]) => !["1", "2", "2.1", "2.2"].includes(n));
}
export function resolveAcg(text, kind) {
  const raw = String(text || "").trim();
  if (!raw || unknownMoonEdition(raw)) return [];
  // "方舟" alone can also refer to the unrelated Ark game. Do not guess it without context.
  const matches = indices.filter((e) => (!kind || e.r.kind === kind || (e.r.kind === "studio" && ["game","vn"].includes(kind)) || (e.r.kind === "vn" && (kind === "game" || (kind === "anime" && e.r.adaptation)))) && contains(raw, e) &&
    (e.alias !== "近月" || !/(?:最近月|近月\s*(?:份|度|底|初|末|报|营业|销售|销量|财务|业绩|数据|计划|工作|趋势|来|收入|统计|价格|订单))/u.test(raw)) &&
    (e.alias !== "方舟" || /明日方舟|干员|罗德岛|博士|塔防/u.test(raw)) &&
    (!["AIR","Kanon","Rewrite","青空"].includes(e.alias) || !!kind || /Key|gal|视觉小说|动画|作品|剧情|路线|怎么样|好看/iu.test(raw)));
  const chosen = [];
  for (const e of matches.sort((a,b) => b.norm.length - a.norm.length)) {
    if (chosen.some((x) => x.r === e.r)) continue;
    if (chosen.some((x) => x.norm.includes(e.norm)) && !chosen.reduce((rest,x)=>rest.replaceAll(x.norm,""),normalize(raw)).includes(e.norm)) continue; // ignore embedded base title, not distinct mentions.
    chosen.push(e);
  }
  return chosen.slice(0, 2).map((e) => e.r);
}
// Character names are independent from title aliases: short/common names never become global title matches.
const contextOnlyNames = new Set(["才华", "黑猫", "京介", "梅露露", "高坂桐乃"]);
export function characterWorkCandidates(text, {allowShort=false, kind}={}) {
  const raw=String(text||"").trim();
  if (!raw || raw.length>160) return [];
  const hits=records.flatMap(r=>(r.people||[]).filter(name=>!contextOnlyNames.has(name)&&(allowShort||Array.from(name).length>=4)&&raw.includes(name)).map(name=>({r,name})))
    .filter(x=>!kind||x.r.kind===kind||(kind==="game"&&x.r.kind==="vn")||(kind==="anime"&&x.r.kind==="vn"&&x.r.adaptation));
  // Longest explicit mention wins over embedded nickname, but unrelated competing aliases remain ambiguous.
  const clean=hits.filter(x=>!hits.some(y=>y.name.length>x.name.length&&y.name.includes(x.name)));
  return [...new Set(clean.map(x=>x.r))];
}
export function characterWorkComparison(text) {
  const raw=String(text||"");
  const names=[...new Set(records.flatMap(r=>r.people||[]).filter(n=>!contextOnlyNames.has(n)&&raw.includes(n)))];
  const unique=names.flatMap(name=>{
    const owners=records.filter(r=>r.people?.includes(name));
    return owners.length===1?owners:[];
  });
  const result=[...new Set(unique)];
  return result.length===2?result:[];
}
export function exactAcgTitle(term, kind) {
  if (unknownMoonEdition(String(term || ""))) return null;
  const n = normalize(term);
  const found = indices.filter((e) => e.norm === n && (!kind || e.r.kind === kind || (e.r.kind === "vn" && kind === "game")) && e.alias !== "方舟");
  const unique = [...new Set(found.map((e) => e.r))];
  return unique.length === 1 ? unique[0] : null;
}
// Talking about a performance is not a request for its cast list.
const castCue = /声优|配音|CV\b|主角叫什么|角色叫什么|角色名单|登场角色|演员表|谁配(?:的|音|了)|由谁配/iu;
const staffCue = /作者|原作是谁|监督|导演|编剧|制作公司|制作人员|动画公司|画师|原画|作画|人设|音乐|配乐|主题曲|作曲|BGM|曲子/iu;
const identityCue = /(?:是|有|由|叫)谁|谁(?:配|画|写|做|作|演|负责|唱)|是哪(?:家|位|个)|哪位(?:配|画|导演|负责)|叫(?:什么|啥)|名单|登场角色|(?:声优|配音|演员)表|一览|查(?:一下|下)|列(?:一下|下)|谁[？?]?$|是(?:什么|啥)/u;
const preferenceCue = /谁(?:不|说|看了)|(?:喜欢|想|想让|偏爱|希望|推荐|想要)(?:谁|哪[个位])|(?:都|也)一个样/u;
const shortCredit = /^(?:那[，,、 ]*)?(?:这部|这个|她|他|它|这部动画|这作|那部|这段|这首|这里|这个动画|《[^《》]{1,40}》)?的?(?:声优|配音|CV|原作者|作者|监督|导演|编剧|制作公司|画师|原画|主题曲|音乐|作曲|BGM|配乐)(?:呢|是)?[。？?！!]*$/iu;
function requestedCredit(q) {
  // Also accept shorthand like “芙莉莲 CV？” only for a complete known title.
  const namedRole = q.match(/^(.{1,40}?)(?:的|\s)*(声优|配音|CV|原作者|作者|监督|导演|画师|原画|主题曲|配乐)(?:呢)?[？?]*$/iu);
  if (namedRole && exactAcgTitle(namedRole[1])) return castCue.test(namedRole[2]) ? "cast" : "staff";
  for (const clause of q.split(/[，,。；;!?！？]/u)) {
    if (preferenceCue.test(clause) || !(identityCue.test(clause) || shortCredit.test(clause))) continue;
    if (castCue.test(clause)) return "cast";
    if (staffCue.test(clause)) return "staff";
  }
  return "";
}
export function acgIntent(text) {
  const q = String(text || "").trim();
  const asksExperience = /(?:你|桐乃).{0,6}(?:玩过|有玩|玩了|在玩|玩不玩|看过|有看|看了|在看|看没看|追过|有追|在追|追了|入坑|听说过|知道|了解)|(?:你|桐乃)\s*(?:玩|看|追).{1,36}(?:吗|嘛|没|没有|？|\?)|(?:玩过|看过|追过).{1,36}(?:吗|嘛|没|没有|？|\?)/u.test(q);
  const fresh = /最新|刚更新|更新了(?:吗|没)|更新到|客户端版本|版本(?:号|多少|更新)|什么时候(?:播|更新|上线)|第几集|播到|放送|公测|开服|卡池|复刻|活动|补丁|维护|(?:今天|这周).{0,8}(?:更新|播)/u.test(q);
  const gameplayEvent = /卡池|复刻|活动|平衡|削弱|加强|补丁|维护|公测|开服|剧情|数值|新角色|攻略|福利|池子/u.test(q);
  const noLookup = /别(?:再)?(?:查|搜|联网)|不(?:用|想|要|必)(?:再)?(?:查|搜|联网)|别告诉我|不用告诉我/u.test(q);
  const craft = castCue.test(q) || staffCue.test(q);
  const personQuestion = /配过(?:哪些|什么)|配音过(?:哪些|什么)|(?:声优|监督|编剧|导演|原作者|制作人).{0,20}代表作|(?:代表作|参与过哪些作品)是什么/u.test(q);
  const creditIntent = craft && !personQuestion ? requestedCredit(q) : "";
  const factualDetail = !!creditIntent || personQuestion || /制作社|开发商|是哪部|哪家公司/u.test(q);
  const commentary = craft || /怎么看|魔法|怎么样|评价|吐槽|看点|剧情|设定|人物|角色|女主|男主|桥段|情节|哪一幕|哪段|路线|叙事|作画|节奏|配乐|值得|好看|好玩|推荐|喜欢|讨厌|感想/u.test(q);
  const vn = /galgame|\bgal\b|视觉小说|文字冒险|剧情线|角色线|哪条线/iu.test(q);
  const bracketed = q.match(/《([^《》]{2,48})》/u)?.[1] || "";
  // Only an explicitly identified public media title is eligible for automatic external lookup.
  // Do not send a full conversational sentence or infer titles from arbitrary unquoted text.
  const named = q.match(/^(?:桐乃[，,、\s]*)?(?:你)?(?:看过|玩过|了解|知道|听说过)(?:动画|动漫|番剧|游戏|视觉小说|gal(?:game)?)[：:\s]*([^《》？！?！。，,：:\n]{2,36}?)(?:怎么样|好看吗|好玩吗|吗|嘛|呢)[？?]?$/iu)?.[1]?.trim() || "";
  const quoted = bracketed || named;
  const game = /游戏|二游|手游|客户端|版本|卡池|抽卡|玩过|有玩|玩没玩|玩不玩|(?:你|桐乃).{0,4}玩/u.test(q);
  const anime = /动漫|动画|新番|番剧|追番|漫画|放送|第几集|看过|有看|追过|(?:你|桐乃).{0,4}追/u.test(q);
  return { asksExperience, commentary, craft, noLookup, unknownEdition: unknownMoonEdition(q), factualDetail, personQuestion, creditIntent, fresh, gameplayEvent, quoted, kind: vn ? "vn" : game && !anime ? "game" : anime && !game ? "anime" : "" };
}
