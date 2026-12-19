// 高坂桐乃·专属生活长线、私密手账与哥哥记忆学习引擎 v5.0.0
// 1. life-arcs.json：4 条跨周/跨月演进的个人暗线（《妹☆空》写作 / 杂志模特 / 田径部 / 隐宅宅友圈）
// 2. kirino-diary.json：每晚 23:45 自动复盘当天日程 + 哥哥私聊，生成第一人称傲娇私密手账（仅存本地，绝不发空间）
// 3. owner-memory.json：自动从私聊学习哥哥习惯、相识纪念与短期「嘴硬牵挂清单」（严格与群聊隔离）
// 4. 私聊专属暗号「偷看手账 / 看手账 / 生活长线」：仅哥哥本人私聊可触发，非主人或群聊完全静默

import { aurabotPath } from "./runtime.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { askLiteJson } from "./sf-lite.mjs";
import { DAY, memberScope, normalizedText } from "./memory-scope.mjs";
import { guardedOwner } from "./owner-speakup.mjs";
import { factRef, profileLearningEnabled, strictProfileText } from "./profile-facts.mjs";

const continuityEnabled = (cfg) => cfg.ext?.["kirino-chat"]?.lifeContinuityV2Enabled === true;
const PEEK_RE = /^[/／]?(?:偷看手[账帐]|看手[账帐]|偷看日记|看日记|桐乃手[账帐]|手[账帐]|生活长线|成长线|我的记忆)(?:\s+(\d+))?$/;
const CONCERN_QUESTION = /[？?]|怎么样|怎样|咋样|了吗|了没|没呢|后来呢/u;
const DIRECT_ANSWER = /^(?:还没|没弄完|已经好了|做完了|搞定了|过了|没过|解决了|找到了|没找到|成了|没成)[！!。……\s]*$/u;
const STOP_FOLLOWUP = /别(?:再)?问|不用再问|先不聊这个|不想说这件事/u;
const FOLLOWUP_ANSWER_WINDOW = DAY;
const DONE = /搞定了|完成了|解决了|弄好了|做完了|结束了|取消了|不用了|不做了|已完成|已解决|已搞定/u;
const matchesFollowup = (topic, text) => CONCERN_QUESTION.test(text) && concernMatches(topic, text);

// A diary prediction is not evidence. Accept a short, literal topic from the owner's unfinished task only.
function pendingTopic(topic, lines) {
  if (!strictProfileText(topic, 26) || !/^[\p{L}\p{N}· ]{2,26}$/u.test(topic) ||
      /^(?:我|今天|明天|晚点|还没|准备|计划|待办|作业|任务)$/u.test(topic)) return false;
  const index = lines.findLastIndex(line => strictProfileText(line, 120) &&
    /^我(?:今天|这周|现在|今晚|明天|最近)?(?:还没|还得|还要|要|得|打算|准备|计划|有个|的)/u.test(line) &&
    /还没|还得|还要|明天要|打算|准备|计划|没做完|没写完/u.test(line) && line.includes(topic) &&
    !/[“”‘’"'「」『』？?：:]|说|同事|朋友|他|她|假如|如果|没打算|不准备|不用|取消/u.test(line));
  return index >= 0 && !lines.slice(index).some(line => STOP_FOLLOWUP.test(line) || DONE.test(line));
}

function concernKey(topic) {
  return normalizedText(topic).replace(/(?:的事|进度|进展|情况|怎么样|后来)+$/u, "");
}

function concernMatches(topic, text) {
  const key = concernKey(topic);
  const body = normalizedText(text);
  const points = [...key];
  if (points.length < 2) return false;
  const size = points.length >= 5 ? 3 : 2;
  return points.some((_, index) => index + size <= points.length && body.includes(points.slice(index, index + size).join("")));
}

const DEFAULT_ARCS = {
  updatedAt: "",
  arcs: {
    novel: {
      title: "《妹☆空》小说连载",
      stage: "构思新章大纲，偶尔卡文抓狂想找哥哥人生咨询",
      progress: 35,
      nextBeat: "把卡住的妹妹告白转折写顺，找机会让哥哥试读挑刺",
    },
    model: {
      title: "杂志读者模特企划",
      stage: "筹备初冬特辑穿搭试装与原宿/涉谷外景拍摄",
      progress: 40,
      nextBeat: "跟绫濑敲定下次棚拍时间，挑一套最显气质的冬装大衣",
    },
    track: {
      title: "田径部日常与备战",
      stage: "放学后坚持短跑起跑与冲刺加练，保持王牌状态",
      progress: 45,
      nextBeat: "在队内计时赛刷新百米成绩，绝不输给后辈",
    },
    otaku: {
      title: "隐宅日常与宅友圈",
      stage: "一边提防老爸和绫濑，一边筹备冬CM与追《梅露露》新回",
      progress: 50,
      nextBeat: "去秋叶原盯限定《梅露露》周边补货，顺便和黑猫辩论新番",
    },
  },
};

const DEFAULT_OWNER_MEMORY = {
  metDate: "2026-11-26",
  lastLearnedDate: "",
  profile: {
    schedule: [],
    hobbies: [],
    traits: [],
    insideJokes: [],
  },
  milestones: [
    { date: "2026-11-26", title: "和哥哥正式连上线", note: "以后就归我管了……才不是特意记住这天的！" },
  ],
  concerns: [], // { topic, addedDate, expiresAt, mentioned }
};

function getBeijingNow(offsetDays = 0) {
  const d = new Date(Date.now() + 8 * 3600_000 + offsetDays * 86400_000);
  const hour = d.getUTCHours();
  const minute = d.getUTCMinutes();
  const dow = d.getUTCDay();
  const dayNames = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  return {
    hour,
    minute,
    dow,
    dayLabel: dayNames[dow],
    dateKey: d.toISOString().slice(0, 10),
  };
}

function daysBetween(dateA, dateB) {
  const a = Date.parse(`${dateA}T00:00:00Z`);
  const b = Date.parse(`${dateB}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 1;
  return Math.max(1, Math.floor((b - a) / 86400_000) + 1);
}

function readJson(file, fallback) {
  try {
    if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  } catch {}
  return structuredClone(fallback);
}

function saveJson(file, data) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = file + ".tmp";
    writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, file);
    return true;
  } catch { return false; }
}

const COMMAND_NOISE_RE = /(?:指令|菜单|帮助|我的印象|\/[a-z\u4e00-\u9fff]+)/i;
const FICTIONAL_DIARY_RE = /(?:妹☆空|妹空|私图|私照|识图|偷发|藏图|图库|宅展|告白段落|写小说|小说片段)/;

function filterLearnedStrings(incomingArr) {
  return (Array.isArray(incomingArr) ? incomingArr : []).filter((raw) => {
    const s = String(raw || "").trim();
    return s.length >= 2 && !COMMAND_NOISE_RE.test(s) && !FICTIONAL_DIARY_RE.test(s);
  });
}

function mergeUniqueStrings(baseArr, incomingArr, maxLen = 8, maxItemChars = 28) {
  const out = Array.isArray(baseArr) ? baseArr.filter((x) => typeof x === "string" && x.trim()) : [];
  const seen = new Set(out.map((s) => s.toLowerCase()));
  for (const raw of Array.isArray(incomingArr) ? incomingArr : []) {
    const s = String(raw || "").trim().slice(0, maxItemChars);
    if (!s || s.length < 2) continue;
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out.slice(-maxLen);
}

function readOwnerPrivateChatForDate(chatlogDir, dateKey, ownerQQ, evidence) {
  const file = join(chatlogDir, `${dateKey}.jsonl`);
  if (!existsSync(file)) return [];
  const targetChat = `private:${ownerQQ}`;
  const out = [];
  try {
    const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
    for (const line of lines) {
      try {
        const r = JSON.parse(line);
        if (r.chatId !== targetChat) continue;
        const text = String(r.text || "").replace(/\s+/g, " ").trim();
        if (!text || text.startsWith("[系统")) continue;
        if (r.who !== "bot" && String(r.uid) === ownerQQ && !r.forgottenAt && r.kind !== "seen") evidence.push(text);
        const who = r.who === "bot" ? "桐乃" : "哥哥";
        out.push(`${who}: ${text.slice(0, 90)}`);
      } catch {}
    }
  } catch {}
  return out;
}

export function registerLifeMemory(api, { clock = Date.now, ask = askLiteJson } = {}) {
  const chatlogDir = aurabotPath(api, "chatlog");
  const arcsFile = api.dataDir("life-arcs.json");
  const diaryFile = api.dataDir("kirino-diary.json");
  const ownerFile = api.dataDir("owner-memory.json");
  const planFile = api.dataDir("daily-life.json");

  let arcsData = readJson(arcsFile, DEFAULT_ARCS);
  let diaryList = readJson(diaryFile, []);
  if (!Array.isArray(diaryList)) diaryList = [];
  let ownerMem = readJson(ownerFile, DEFAULT_OWNER_MEMORY);
  if (!ownerMem.profile) ownerMem.profile = structuredClone(DEFAULT_OWNER_MEMORY.profile);
  if (!Array.isArray(ownerMem.milestones)) ownerMem.milestones = structuredClone(DEFAULT_OWNER_MEMORY.milestones);
  if (!Array.isArray(ownerMem.concerns)) ownerMem.concerns = [];

  if (!existsSync(arcsFile)) saveJson(arcsFile, arcsData);
  if (!existsSync(diaryFile)) saveJson(diaryFile, diaryList);
  if (!existsSync(ownerFile)) saveJson(ownerFile, ownerMem);

  let reflecting = false;
  let offeredFollowup;

  function getLatestDiary() {
    return diaryList.length ? diaryList[diaryList.length - 1] : null;
  }

  function getCarryoverForPlanning() {
    const latest = getLatestDiary();
    const arcLines = Object.values(arcsData.arcs || {})
      .map((a) => `${a.title}:${a.stage}（下一步:${a.nextBeat}）`)
      .join("；");
    return {
      latestDate: latest?.date || "",
      carryover: latest?.carryover || "",
      brotherMoments: latest?.brotherMoments || "",
      arcSummary: arcLines,
    };
  }

  function getActiveConcerns(nowDateKey) {
    const nowMs = Date.parse(`${nowDateKey}T23:59:59Z`) || Date.now();
    ownerMem.concerns = ownerMem.concerns.filter((c) => {
      if (!c?.topic) return false;
      const exp = Date.parse(`${c.expiresAt || nowDateKey}T23:59:59Z`);
      return !Number.isFinite(exp) || exp >= nowMs;
    });
    return ownerMem.concerns;
  }

  function saveConcernChanges(concerns, recent = ownerMem.concernFollowups, stopped = ownerMem.concernStopped) {
    const updated = { ...ownerMem, concerns, ...(recent ? { concernFollowups: recent } : {}), ...(stopped ? { concernStopped: stopped } : {}) };
    if (!saveJson(ownerFile, updated)) return false;
    ownerMem = updated;
    return true;
  }

  function finishUnanswered(time) {
    let changed = false;
    const stopped = { ...ownerMem.concernStopped };
    const concerns = ownerMem.concerns.map((item) => {
      const state = item.followup;
      if (!state?.askedAt || time < state.askedAt + FOLLOWUP_ANSWER_WINDOW) return item;
      const misses = (state.misses || 0) + 1;
      changed = true;
      if (misses >= 2) stopped[factRef(concernKey(item.topic))] = time;
      return { ...item, followup: { misses, lastAskedAt: state.askedAt, ...(misses >= 2 ? { stoppedAt: time } : {}) } };
    });
    if (changed) saveConcernChanges(concerns, undefined, stopped);
  }

  function takeConcernFollowup(chat, time = clock(), turn) {
    if (chat?.kind !== "private" || !api.isOwner(chat.userId) ||
        memberScope(chat.chatId, chat.userId, api.config().ownerQQ) !== "private:owner" || api.config().dryRun) return "";
    const dateKey = new Date(time + 8 * 3600_000).toISOString().slice(0, 10);
    const recent = (Array.isArray(ownerMem.concernFollowups) ? ownerMem.concernFollowups : [])
      .filter((at) => Number.isFinite(at) && at > time - 7 * DAY && at <= time);
    if (recent.length >= 2 || recent.some((at) => time - at < 3 * DAY)) return "";
    const v2 = profileLearningEnabled(api.config());
    if (v2) {
      if (turn?.source !== "speakup" || (offeredFollowup && time - offeredFollowup.at < 180_000)) return "";
      finishUnanswered(time);
    }
    const cfg = api.config();
    const concerns = getActiveConcerns(dateKey);
    const concern = concerns.find((item) => (v2 ?
      ((!guardedOwner(cfg) || (!item.mentioned && item.evidence === factRef(chat.chatId + ":" + item.topic) &&
        Number.isFinite(Date.parse(item.expiresAt)) && cfg.enabled !== false && cfg.memory?.enabled !== false)) &&
        (!item.mentioned || item.followup) && !item.followup?.askedAt && !item.followup?.stoppedAt && !item.followup?.answeredAt &&
        !ownerMem.concernStopped?.[factRef(concernKey(item.topic))] && concernKey(item.topic).length >= 2 && strictProfileText(item.topic, 36)) :
      !item.mentioned && typeof item.topic === "string" && normalizedText(item.topic)));
    if (!concern) return "";
    const topic = [...concern.topic.replace(/[<>【】「」\r\n]/g, " ").trim()].slice(0, 36).join("");
    if (!topic) return "";
    const key = normalizedText(concern.topic);
    if (v2) {
      offeredFollowup = { turn, at: time, key };
      return topic;
    }
    const updated = { ...ownerMem, concernFollowups: [...recent, time], concerns: concerns.map((item) =>
      normalizedText(item.topic) === key ? { ...item, mentioned: true } : item) };
    if (!saveJson(ownerFile, updated)) return "";
    ownerMem = updated;
    return topic;
  }

  api.on("activity", (event) => {
    const cfg = api.config();
    const owner = String(cfg.ownerQQ || "");
    if (!profileLearningEnabled(cfg) || !owner || event?.chatId !== `private:${owner}` || cfg.dryRun) return;
    const time = clock();
    if (event.kind === "out") {
      if (!offeredFollowup || event.groupTurn !== offeredFollowup.turn) return;
      const { key } = offeredFollowup;
      offeredFollowup = undefined;
      const item = ownerMem.concerns.find((row) => normalizedText(row.topic) === key);
      const text = String(event.confirmedText || "");
      if (!item || !event.confirmed || !matchesFollowup(item.topic, text)) return;
      const recent = (Array.isArray(ownerMem.concernFollowups) ? ownerMem.concernFollowups : [])
        .filter((at) => Number.isFinite(at) && at > time - 7 * DAY && at <= time);
      saveConcernChanges(ownerMem.concerns.map((row) => row === item ? {
        ...item, mentioned: true, followup: { misses: item.followup?.misses || 0, askedAt: time },
      } : row), [...recent, time]);
    } else if (event.kind === "in" && String(event.userId) === owner) {
      finishUnanswered(time);
      const text = String(event.text || "").trim();
      if (guardedOwner(cfg) && !/^[/／]/u.test(text) && (STOP_FOLLOWUP.test(text) || DONE.test(text))) {
        const stop = STOP_FOLLOWUP.test(text);
        const updated = ownerMem.concerns.map(row => {
          if (!row.evidence || row.mentioned || row.followup?.answeredAt || row.followup?.stoppedAt ||
              !(stop || concernMatches(row.topic, text))) return row;
          return { ...row, followup: stop ? { stoppedAt: time } : { answeredAt: time } };
        });
        if (updated.some((row, i) => row !== ownerMem.concerns[i])) saveConcernChanges(updated);
      }
      const item = ownerMem.concerns.find((row) => !row.followup?.stoppedAt && !row.followup?.answeredAt &&
        (row.followup?.askedAt ? time >= row.followup.askedAt : row.followup?.lastAskedAt && concernMatches(row.topic, text)));
      if (!item || !text || /^[/／]/u.test(text)) return;
      const direct = Boolean(item.followup.askedAt && time - item.followup.askedAt <= 20 * 60_000);
      const stop = STOP_FOLLOWUP.test(text) && (direct || concernMatches(item.topic, text));
      if (!stop && !concernMatches(item.topic, text) && !(direct && DIRECT_ANSWER.test(text))) return;
      saveConcernChanges(ownerMem.concerns.map((row) => row === item ? {
        ...item, followup: { misses: 0, ...(stop ? { stoppedAt: time } : { answeredAt: time }) },
      } : row), undefined, stop ? { ...ownerMem.concernStopped, [factRef(concernKey(item.topic))]: time } : undefined);
    }
  });
  api.every(60 * 60_000, () => {
    if (profileLearningEnabled(api.config())) finishUnanswered(clock());
  }, "主人私聊续话止损");

  async function reflectDate(dateKey, { force = false } = {}) {
    if (reflecting) return { ok: false, reason: "already reflecting" };
    if (!force && diaryList.some((d) => d.date === dateKey)) {
      return { ok: true, skipped: true, date: dateKey };
    }
    reflecting = true;
    try {
      const ownerQQ = String(api.config?.()?.ownerQQ || "");
      const evidence = [];
      const ownerLines = ownerQQ ? readOwnerPrivateChatForDate(chatlogDir, dateKey, ownerQQ, evidence) : [];
      const plan = readJson(planFile, null);
      const dayPlanText =
        plan && plan.date === dateKey
          ? `今日主题:${plan.theme}｜穿搭:${plan.outfit}｜日程摘要:${Object.values(plan.slots || {})
              .map((s) => (typeof s === "string" ? s : `${s.place || ""}:${s.activity || ""}`))
              .slice(0, 5)
              .join("；")}`
          : `常规千叶初中生日常（上课/田径或原宿模特工作/晚上隐宅时间）`;

      const ownerSpokeCount = ownerLines.filter((l) => l.startsWith("哥哥:")).length;
      const chatSample = ownerLines.slice(-45).join("\n") || "（今天和哥哥私聊很少，大概各自在忙）";
      const currentArcsStr = JSON.stringify(arcsData.arcs, null, 0);
      const existingProfileStr = JSON.stringify(ownerMem.profile, null, 0);

      const j = await ask({
        system:
          "你是《我的妹妹哪有这么可爱》原著 14 岁高坂桐乃的私密手账与记忆整理引擎。" +
          "严格遵守原著：千叶初中生（住千叶高坂家自己粉红卧室，绝不住校/无宿舍）、田径部+原宿/涉谷读者模特、无宠物、死守隐宅秘密（绝不直播/不发公开动态）、对哥哥（唯一私聊对象）嘴硬毒舌但内心非常在意。" +
          "绝不编造聊天记录里没出现过的哥哥隐私或未发生的互动（严禁编造偷发小说、查哥哥图库/相册/识图、藏私照等剧情），只提炼今天私聊里哥哥本人真实说出的习惯/喜好/近况；机器人命令词（如“指令”“菜单”）不算性格特征。" +
          "只输出严格 JSON：" +
          '{"mood":"4-8字心情标签","entry":"110-160字桐乃第一人称傲娇私密手账（自然写今天的事和对哥哥的别扭真心话）","brotherMoments":"30字内今天和哥哥互动精华（没聊就写今天没怎么搭理他）","carryover":"35字内明天要延续的事情或约定（无真实约定就留空字符串）","arcUpdate":{"key":"novel|model|track|otaku","stage":"24字内推进后的新进展","nextBeat":"24字内下一步打算","delta":5},"learnedProfile":{"schedule":[],"hobbies":[],"traits":[],"insideJokes":[]},"newConcern":"26字内只摘哥哥亲口提到的未完成事项原文短语，不含主语和时间（没有就留空）","newMilestone":{"title":"","note":""}}',
        prompt:
          `日期：${dateKey}\n` +
          `虚构角色计划（不等于已发生）：${dayPlanText}\n` +
          `当前4条生活长线：${currentArcsStr}\n` +
          `已学到的哥哥画像：${existingProfileStr}\n` +
          `今日与哥哥私聊记录：\n${chatSample}\n` +
          `请生成今晚的桐乃私密手账，没有证据推进生活线就让arcUpdate为null，仅从真实私聊里谨慎提炼新增的哥哥习惯/牵挂（没有新增就留空数组或空串）。区分虚构角色计划与真实聊天；日程计划不能当完成事实，任何现实互动只依据聊天记录。`,
        maxTokens: 700,
        temperature: 0.65,
        timeoutMs: 25_000,
      }, api);

      if (!j || !j.entry) {
        return { ok: false, reason: "lite llm returned empty" };
      }

      const dObj = new Date(Date.parse(`${dateKey}T12:00:00Z`));
      const dayNames = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
      const rawCarry = String(j.carryover || "").trim().slice(0, 60);
      const diaryItem = {
        date: dateKey,
        dayLabel: dayNames[dObj.getUTCDay()] || "",
        outfit: plan?.date === dateKey ? plan.outfit : "",
        mood: String(j.mood || "嘴硬但挺充实").slice(0, 16),
        entry: String(j.entry).trim().slice(0, 220),
        brotherMoments: String(j.brotherMoments || "").trim().slice(0, 60),
        carryover: FICTIONAL_DIARY_RE.test(rawCarry) ? "" : rawCarry,
        createdAt: Date.now(),
      };

      const idx = diaryList.findIndex((d) => d.date === dateKey);
      if (idx >= 0) diaryList[idx] = diaryItem;
      else diaryList.push(diaryItem);
      diaryList.sort((a, b) => String(a.date).localeCompare(String(b.date)));
      if (diaryList.length > 90) diaryList = diaryList.slice(-90);
      saveJson(diaryFile, diaryList);

      // Update life arc
      const au = j.arcUpdate;
      if (au && au.key && arcsData.arcs?.[au.key]) {
        const target = arcsData.arcs[au.key];
        if (au.stage) target.stage = String(au.stage).trim().slice(0, 40);
        if (au.nextBeat) target.nextBeat = String(au.nextBeat).trim().slice(0, 40);
        const delta = Math.max(0, Math.min(15, Number(au.delta) || 5));
        target.progress = ((Number(target.progress) || 0) + delta) % 100;
        if (target.progress < 10) target.progress = 15;
        arcsData.updatedAt = dateKey;
        saveJson(arcsFile, arcsData);
      }

      // Incrementally learn Owner profile & short-term concerns ONLY when Owner actually spoke today
      if (ownerSpokeCount >= 1) {
        const lp = j.learnedProfile || {};
        ownerMem.profile.schedule = mergeUniqueStrings(ownerMem.profile.schedule, filterLearnedStrings(lp.schedule), 6, 24);
        ownerMem.profile.hobbies = mergeUniqueStrings(ownerMem.profile.hobbies, filterLearnedStrings(lp.hobbies), 8, 24);
        ownerMem.profile.traits = mergeUniqueStrings(ownerMem.profile.traits, filterLearnedStrings(lp.traits), 6, 24);
        ownerMem.profile.insideJokes = mergeUniqueStrings(ownerMem.profile.insideJokes, filterLearnedStrings(lp.insideJokes), 6, 24);
        ownerMem.lastLearnedDate = dateKey;

        const nc = String(j.newConcern || "").trim().slice(0, 36);
        const cfg = api.config();
        const guarded = guardedOwner(cfg);
        if (nc && (!guarded || (!cfg.dryRun && cfg.enabled !== false && cfg.memory?.enabled !== false &&
            String(cfg.ownerQQ) === ownerQQ && pendingTopic(nc, evidence))) && !FICTIONAL_DIARY_RE.test(nc) && !COMMAND_NOISE_RE.test(nc) && !ownerMem.concerns.some((c) => c.topic === nc)) {
          const expDate = new Date(Date.parse(`${dateKey}T12:00:00Z`) + 5 * 86400_000).toISOString().slice(0, 10);
          ownerMem.concerns.push({ topic: nc, addedDate: dateKey, expiresAt: expDate, mentioned: false,
            ...(guarded ? { evidence: factRef("private:" + ownerQQ + ":" + nc) } : {}) });
          ownerMem.concerns = ownerMem.concerns.slice(-5);
        }

        const nm = j.newMilestone;
        if (nm?.title && String(nm.title).trim().length >= 3) {
          const title = String(nm.title).trim().slice(0, 24);
          const note = String(nm.note || "").trim().slice(0, 48);
          if (!FICTIONAL_DIARY_RE.test(title) && !FICTIONAL_DIARY_RE.test(note) && !ownerMem.milestones.some((m) => m.title === title)) {
            ownerMem.milestones.push({ date: dateKey, title, note });
            ownerMem.milestones = ownerMem.milestones.slice(-20);
          }
        }
        saveJson(ownerFile, ownerMem);
      }

      api.log.info(`[life-memory] 已写完 ${dateKey} 私密手账并更新专属记忆 (${diaryItem.mood})`);
      return { ok: true, date: dateKey, diary: diaryItem };
    } catch (err) {
      api.log.warn(`[life-memory] 复盘 ${dateKey} 失败: ${err.message}`);
      return { ok: false, error: err.message };
    } finally {
      reflecting = false;
    }
  }

  // Nightly scheduler: 23:45 write today's diary; if missed yesterday, catch up once after startup
  function checkNightlyReflection() {
    const now = getBeijingNow();
    if (now.hour === 23 && now.minute >= 42) {
      if (!diaryList.some((d) => d.date === now.dateKey)) {
        reflectDate(now.dateKey);
      }
      return;
    }
    const yKey = getBeijingNow(-1).dateKey;
    if (!diaryList.some((d) => d.date === yKey) && existsSync(join(chatlogDir, `${yKey}.jsonl`))) {
      reflectDate(yKey);
    }
  }

  api.later(15_000, checkNightlyReflection);
  api.every(10 * 60_000, checkNightlyReflection, "桐乃每晚私密手账与哥哥记忆沉淀");

  // 1) Strictly Owner-Private Context Injection (0 chars in all group chats!)
  api.context(({ chat }) => {
    if (!chat || chat.kind !== "private" || !api.isOwner(chat.userId)) return "";
    if (continuityEnabled(api.config())) return "";
    const now = getBeijingNow();
    const parts = [];
    const metDays = daysBetween(ownerMem.metDate || "2026-11-26", now.dateKey);

    const latest = getLatestDiary();
    if (latest?.carryover) {
      parts.push(`昨日延续(${latest.date}):${latest.carryover}`);
    }

    const arcKeys = Object.keys(arcsData.arcs || {});
    if (arcKeys.length) {
      const todayIdx = (now.dow + Number(now.dateKey.slice(8, 10))) % arcKeys.length;
      const a = arcsData.arcs[arcKeys[todayIdx]];
      if (a) parts.push(`近期心事[${a.title}]:${a.stage}`);
    }

    const pBits = [
      ...ownerMem.profile.hobbies.slice(-3),
      ...ownerMem.profile.schedule.slice(-2),
      ...ownerMem.profile.insideJokes.slice(-2),
    ].filter(Boolean);
    if (pBits.length) {
      parts.push(`了解哥哥:${pBits.join("、").slice(0, 60)}`);
    }

    if (!parts.length) return "";
    return `【哥哥专属记忆·相识第${metDays}天（严禁在群里泄密）】${parts.join("｜")}`;
  });

  // V2: fictional role lore is on demand; real memory stays in the scoped memory pack.
  api.on("prompt", (content, info) => {
    if (!continuityEnabled(api.config()) || !Array.isArray(content) ||
        info?.chat?.kind !== "private" || !api.isOwner(info.chat.userId) ||
        memberScope(info.chat.chatId, info.chat.userId, api.config().ownerQQ) !== "private:owner" ||
        (info.senderId && !api.isOwner(info.senderId)) || info.source === "speakup") return content;
    const query = String(info.queryText || "").trim();
    if (!/你(?:的|最近|这几天|现在|昨天|今天)|桐乃(?:的|最近)/.test(query)) return content;
    const choices = [
      ["novel", /小说|妹空|妹☆空|写作|赶稿|卡文/],
      ["model", /模特|杂志|外拍|棚拍|穿搭/],
      ["track", /田径|短跑|跑步|训练|比赛/],
      ["otaku", /梅露露|周边|手办|新番|宅友/],
    ];
    const match = choices.find(([, pattern]) => pattern.test(query));
    const arc = match && arcsData.arcs?.[match[0]];
    if (!arc) return content;
    const title = String(arc.title || "").replace(/[<>【】\r\n]/g, "").slice(0, 24);
    return [{ type: "text", text: "【虚构角色生活线】可围绕" + title +
      "谈角色爱好和长期目标；不要说当天已完成的剧情、编造进展或现实经历。" }, ...content];
  });

  // 2) Owner-only secret command: 偷看手账 / 看手账 / 生活长线 (strictly private chat!)
  api.on("message", async (msg) => {
    const isPrivate = msg?.kind === "private" || msg?.chat?.kind === "private" || String(msg?.chatId || "").startsWith("private:");
    if (!msg || !isPrivate || !api.isOwner(msg.userId)) return false;
    const text = String(msg.text || msg.wakeText || "").trim();
    const m = PEEK_RE.exec(text);
    if (!m) return false;

    const now = getBeijingNow();
    const metDays = daysBetween(ownerMem.metDate || "2026-11-26", now.dateKey);

    if (/生活长线|成长线/.test(text)) {
      const lines = [
        "……干嘛偷翻我备忘录啊！也就给你看一眼啦（不准笑）：",
        "",
        ...Object.values(arcsData.arcs || {}).map(
          (a) => `• ${a.title}（${a.progress}%）\n  近况：${a.stage}\n  下一步：${a.nextBeat}`
        ),
      ];
      await api.reply(msg, lines.join("\n"));
      return true;
    }

    if (/我的记忆/.test(text)) {
      const prof = ownerMem.profile;
      const concerns = getActiveConcerns(now.dateKey);
      const lines = [
        `……哼 谁会专门记你的事啊（相识第 ${metDays} 天）`,
        prof.hobbies.length ? `• 喜好/常聊：${prof.hobbies.join("、")}` : "",
        prof.schedule.length ? `• 作息习惯：${prof.schedule.join("、")}` : "",
        prof.traits.length ? `• 印象：${prof.traits.join("、")}` : "",
        prof.insideJokes.length ? `• 专属梗：${prof.insideJokes.join("、")}` : "",
        concerns.length ? `• 最近悄悄记挂：${concerns.map((c) => c.topic).join("；")}` : "",
        ownerMem.milestones.length
          ? `• 重要日子：${ownerMem.milestones.slice(-4).map((x) => `${x.date} ${x.title}`).join("｜")}`
          : "",
      ].filter(Boolean);
      await api.reply(msg, lines.join("\n"));
      return true;
    }

    // Default: 偷看手账 [N]
    const count = Math.max(1, Math.min(5, Number(m[1]) || 2));
    if (!diaryList.length) {
      await api.reply(msg, "……喂！偷翻我抽屉干嘛！手账本才刚拆封呢，今晚 23:45 才写第一篇好不好！");
      return true;
    }
    const recent = diaryList.slice(-count).reverse();
    const entries = recent.map(
      (d) =>
        `📖 ${d.date} ${d.dayLabel}｜心情：${d.mood}\n${d.entry}` +
        (d.carryover ? `\n↳ 明日备忘：${d.carryover}` : "")
    );
    const header = [
      "……喂！！谁准你翻我抽屉里的手账的啊！？（啪地按住本子但已经晚了）",
      `—— 哼 看完不准笑也不准跟任何人说！（相识第 ${metDays} 天｜共 ${diaryList.length} 篇）`,
      "",
      ...entries,
      "",
      "（可发「偷看手账 5」「生活长线」「我的记忆」查看更多）",
    ];
    await api.reply(msg, header.join("\n"));
    return true;
  });

  // 3) Debug & management routes
  api.route("/life/status", () => ({
    ok: true,
    metDays: daysBetween(ownerMem.metDate || "2026-11-26", getBeijingNow().dateKey),
    diaryCount: diaryList.length,
    latestDiary: getLatestDiary(),
    arcs: arcsData,
    ownerMemory: ownerMem,
  }));

  api.route("/life/reflect", async (req) => {
    const q = api.core?.http?.query?.(req) || {};
    const dateKey = String(q.date || getBeijingNow().dateKey);
    return reflectDate(dateKey, { force: q.force === "1" || q.force === "true" });
  });

  return { getCarryoverForPlanning, reflectDate, getLatestDiary, takeConcernFollowup, matchesFollowup };
}
