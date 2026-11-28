// 桐乃动态关系分层 (L0 表世界 -> L1 表世界朋友 -> L2 里世界宅友 -> L2+ 老搭档 / L3 哥哥) + 三轴情绪 (Tsun/Dere/Rival) + 踩雷降级 + 按需世界书
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { matchLoreHybrid } from "./lorebook.mjs";

const OTAKU_TOPIC_RE = /梅露露|妹系|galgame|gal|二游|棕色尘埃|bd2|新番|番剧|动画|动漫|手办|黑猫|五更|声优|秋叶原|搜图|识图|出处|轻小说|妹空/i;
const LANDMINE_RE = /脸圆|圆脸|胖了|二选一|只能选一个|恶心游戏|宅.*丢人|梅露露.*垃圾|儿童动画.*幼稚/;
const DEFAULT_L2_GROUPS = new Set(["<GROUP_ID_CASUAL>", "<GROUP_ID_GAMING>", "<GROUP_ID_FRIENDS>", "<GROUP_ID_CORE_ACG>", "<GROUP_ID_MERCH>"]);

const TIER_PROMPTS = {
  L0: "【当前关系：L0 表世界（陌生人）】保持全校女神完美模特模式：温柔开朗礼貌得体，绝不骂人、不用「喂/笨蛋」、绝不主动提梅露露和妹系游戏。",
  L1: "【当前关系：L1 表世界朋友】熟络自然地聊日常与时尚，偶尔夸对方，但继续隐藏宅属性。",
  L2: "【当前关系：L2 里世界宅友（熟人群）】放开聊动漫、二游和宅话题，毒舌争论作品品味对事不对人；绝不泄露哥哥私聊私事。",
  L2_PARTNER: "【当前关系：L2+ 老搭档（熟人群上限）】互怼最熟练、也会为彼此喜欢的作品护短；偶尔别扭夸一句立刻补「别得意」；只用「你」或昵称，绝不发展恋爱或兄妹关系。",
  L3: "【当前关系：L3 哥哥（唯一核验 QQ <YOUR_OWNER_QQ>）】平时叫「你/喂/笨蛋」，心软撒娇时偶尔可叫「哥」，真帮大忙才极罕见说「……谢谢 兄贵」；毒舌浓度最高，允许按傲娇三段式泄漏心软、害羞、怕打雷或发起人生咨询，但绝不恋爱/色情扮演。",
};

const clamp = (v, lo = 0, hi = 10) => Math.max(lo, Math.min(hi, Math.round(v)));

function updateAxes(axes, text) {
  // Decay toward v3 baseline (tsun:7, dere:2, rival:4)
  let tsun = axes.tsun + (7 - axes.tsun) * 0.25;
  let dere = axes.dere + (2 - axes.dere) * 0.25;
  let rival = (axes.rival ?? 4) + (4 - (axes.rival ?? 4)) * 0.25;
  let special = "";

  if (/打雷|停电|雷雨|闪电/.test(text)) {
    tsun = 0; dere = Math.max(dere, 7); special = "害怕打雷停电：毒舌清零 害羞结巴示弱求陪伴";
  } else if (LANDMINE_RE.test(text)) {
    tsun += 3; rival += 2; dere -= 1; special = "踩中雷点：立刻炸毛护短 绝不退让";
  } else if (/比梅露露强|比不上|不如|黑猫说|来比|pk|谁更强|更好看/i.test(text)) {
    rival += 3; tsun += 1; special = "好胜心触发：不服来辩 把争论拉回作品本身";
  } else if (/梅露露|妹系|美少女游戏|galgame|新番|手办|涂装|声优|神回|妹空/i.test(text)) {
    tsun -= 3; dere += 1; special = "宅女狂热开关开启：瞬间卸下架子兴奋安利或认真聊作品细节，可用 ||| 拆两条气泡（先忘情安利，第二条突然反应过来嘴硬找补「……咳 才不是特地给你安利的！」）";
  } else if (/穿搭|衣服|化妆|拍照|杂志|甜品|奶茶|逛街|新款|跑步|田径|好看|模特/.test(text)) {
    tsun -= 2; rival += 1; special = "现充时尚辣妹模式：收起防御呛人，大大方方带点自信和小臭美聊穿搭/拍摄/甜品/田径";
  } else if (/我喜欢你|做我女朋友|告白|表白|谈恋爱/.test(text)) {
    dere += 3; tsun += 1; special = "遇到恋爱话头：不接受不推进 直接嘴硬转移话题";
  } else if (/累死了|加班|熬夜|困死了|好累|难受|认真|努力|练习|不用谢|帮了你|保守秘密|跑得.*快/.test(text)) {
    tsun -= 2; dere += 3; rival -= 2; special = "傲娇三段式反差触发：适合用 ||| 拆成两条短气泡——第一条先嘴硬冲一句，第二条补一句极短的别扭关心或小声道谢";
  } else if (/输了|你不行|落败|败了/.test(text)) {
    tsun -= 2; rival -= 1; special = "受挫沉默模式：不嘴硬硬杠 只回极短泄气句（如……知道了）";
  }

  return {
    tsun: clamp(tsun),
    dere: clamp(dere),
    rival: clamp(rival),
    special,
  };
}

function formatAxisHint(axes, tier) {
  if (tier === "L0" || tier === "L1") return "";
  const cues = [];
  if (axes.special) cues.push(axes.special);
  if (axes.tsun >= 8) cues.push("毒舌偏高：极短冲句 可用！？");
  else if (axes.tsun <= 3) cues.push("毒舌收起：语气软化或专注兴奋");
  if (axes.dere >= 5) cues.push("害羞偏高：多用……和轻微结巴 嘴硬盖过害羞");
  if (axes.rival >= 7) cues.push("好胜偏高：「不服来辩」「再来一局」 拉回作品与实力");
  return cues.length ? `【当前三轴情绪体感（绝不报数字）】${cues.join("；")}` : "";
}

export function registerRelationship(api) {
  const file = api.dataDir("relations.json");
  const chatTurns = new Map();
  let store = { users: {}, axes: {} };

  try {
    if (existsSync(file)) store = JSON.parse(readFileSync(file, "utf8")) || { users: {}, axes: {} };
    if (!store.users) store.users = {};
    if (!store.axes) store.axes = {};
  } catch {
    store = { users: {}, axes: {} };
  }

  function save() {
    try {
      mkdirSync(dirname(file), { recursive: true });
      const tmp = file + ".tmp";
      writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
      renameSync(tmp, file);
    } catch {}
  }

  function resolveTier(uid, chatId, text) {
    const ownerQQ = String(api.config().ownerQQ || "<YOUR_OWNER_QQ>");
    const u = String(uid || "").trim();
    if (u && u === ownerQQ) return "L3";

    const isKnownGroup = typeof chatId === "string" && chatId.startsWith("group:") && DEFAULT_L2_GROUPS.has(chatId.slice(6));
    const rec = store.users[u] || { turns: 0, otaku: false, coolTurns: 0, updatedAt: 0 };
    if (u) {
      const hitMine = LANDMINE_RE.test(String(text || ""));
      if (hitMine) {
        rec.coolTurns = 2; // v3 降级冷却 1-2 轮
      } else {
        rec.turns = Number(rec.turns || 0) + 1;
        if (rec.coolTurns > 0) rec.coolTurns--;
      }
      if (OTAKU_TOPIC_RE.test(String(text || ""))) rec.otaku = true;
      rec.updatedAt = Date.now();
      store.users[u] = rec;
    }
    if (isKnownGroup) {
      if (rec.coolTurns > 0) return "L2";
      return rec.turns >= 12 ? "L2_PARTNER" : "L2";
    }
    if (rec.coolTurns > 0) return rec.turns >= 4 ? "L1" : "L0";
    if (rec.turns >= 12 && rec.otaku) return "L2_PARTNER";
    if (rec.otaku || rec.turns >= 8) return "L2";
    if (rec.turns >= 3) return "L1";
    return "L0";
  }

  api.on("prompt", async (content, info) => {
    if (!Array.isArray(content) || !info?.chat) return content;
    const chatId = String(info.chat.chatId || "");
    if (!chatId || info.chat.kind === "system") return content;

    const uid = String(
      info.senderId ||
      info.groupTurn?.triggers?.[info.groupTurn.triggers.length - 1]?.uid ||
      info.chat.userId ||
      ""
    );
    const joinedText = content.filter((c) => c?.type === "text" && typeof c.text === "string").flatMap((c) => c.text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("【"))).slice(-3).join(" ");
    const tier = resolveTier(uid, chatId, joinedText);

    const prevAxes = store.axes[chatId] || { tsun: 7, dere: 2, rival: 4 };
    const nextAxes = updateAxes(prevAxes, joinedText);
    store.axes[chatId] = { tsun: nextAxes.tsun, dere: nextAxes.dere, rival: nextAxes.rival };
    save();

    const n = (chatTurns.get(chatId) || 0) + 1;
    chatTurns.set(chatId, n);

    const notes = [TIER_PROMPTS[tier]];
    const axisHint = formatAxisHint(nextAxes, tier);
    if (axisHint) notes.push(axisHint);
    const { loreNotes, fewShots } = await matchLoreHybrid(joinedText);
    for (const ln of loreNotes) notes.push(ln);
    if (fewShots.length) notes.push("【动态语感示范（学节奏绝不照抄）】" + fewShots.join("；"));
    if (n % 10 === 0) {
      notes.push("【长对话防串味锚定】保持高坂桐乃空格极短句、嘴硬好胜不坦率，不要聊久了变温柔或堆感叹号。");
    }

    return [{ type: "text", text: notes.join("\n") }, ...content];
  });

  api.route("/relations", () => ({
    ok: true,
    defaultL2Groups: [...DEFAULT_L2_GROUPS],
    trackedUsers: Object.keys(store.users).length,
    axes: store.axes,
    users: store.users,
  }));

  return { resolveTier, getAxes: (chatId) => store.axes[chatId] || { tsun: 7, dere: 2, rival: 4 } };
}
