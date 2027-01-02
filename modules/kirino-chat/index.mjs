import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { familiarOutbound, outboundModeFor, outboundModesEnabled } from "./outbound-mode.mjs";

import { registrationFor } from "./registration.mjs";
import { cleanFinalReply, guardReplyItems } from "./final-reply-guard.mjs";
import { naturalDialogueEnabled, personaSource, NATURAL_PERSONA, NATURAL_FORMAT } from "./natural-dialogue.mjs";

const { version } = JSON.parse(readFileSync(new URL("./module.json", import.meta.url), "utf8"));
const files = [
  "behavior", "deai", "relationship", "memory-ctl", "group-eq", "circadian",
  "life-memory", "bond",
  "reconnect-catchup", "kirino-space-invite", "kirino-space-memory", "health-cmd", "typing-presence",
  "cold-war",
  "profile-learner", "memory-pack", "kirino-expressions", "private-reasoning",
  "fidelity-review", "media-guard", "impression", "time-windows", "voice-tail", "voice-replies", "interaction-events", "token-optimizer",
];
const imports = await Promise.allSettled(files.map((file) => import("./" + file + ".mjs")));
const modules = new Map(files.map((file, index) => [file, imports[index]]));

const DAY = 24 * 60 * 60 * 1000;
const INTERVAL = 3 * DAY;
const RETRY = 15 * 60 * 1000;

export function smartBubbleLimit(items, info, turn, ownerQQ) {
  if (!Array.isArray(items) || items.length < 2 || (info && outboundModeFor(info) !== "daily")) return items;
  const texts = items.filter((item) => item.kind === "text");
  if (texts.length < 2) return items;
  const targets = new Set(texts.filter((item) => item.replyTo).map((item) => item.replyTo));
  // Never attribute distinct replies to the same recipient merely to reduce bubble count.
  if (targets.size > 1 || (!info && texts.length !== items.length)) return items;
  if (texts.length === 2 && (!info || familiarOutbound(info.chatId, turn, ownerQQ))) {
    const len0 = String(texts[0].value || "").trim().length;
    const len1 = String(texts[1].value || "").trim().length;
    if ((len0 <= 28 && len1 <= 28) || (len0 <= 12 && len1 <= 40)) {
      return items;
    }
  }
  const merged = { ...texts[0], ...(targets.size ? { replyTo: targets.values().next().value } : {}), value: texts.map((item) => item.value).join(" ") };
  let placed = false;
  return items.flatMap((item) => {
    if (item.kind !== "text") return [item];
    if (placed) return [];
    placed = true;
    return [merged];
  });
}

export function registerMemoryCycle(api, now = Date.now) {
  const file = api.dataDir("memory-cycle.json");
  let running = false;
  const enhanced = () => api.config().ext?.memory?.prioritizeRecent === true;

  function read() {
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return null;
    }
  }

  function save(state) {
    const temporary = file + ".tmp";
    writeFileSync(temporary, JSON.stringify(state) + "\n", { mode: 0o600 });
    renameSync(temporary, file);
  }

  async function sweep() {
    const cfg = api.config();
    if (running || !cfg.enabled || cfg.dryRun || !cfg.memory.enabled) return;
    const time = now();
    const state = read() || (enhanced() ? { dueAt: time, retryAt: 0 } : null);
    if (!state && !enhanced()) {
      save({ dueAt: time + INTERVAL, retryAt: 0 });
      return;
    }
    if (time < Math.max(state.dueAt, state.retryAt || 0)) return;
    const memory = api.use("memory");
    if (!memory?.consolidate) return;
    running = true;
    try {
      const scheduled = enhanced() && memory.consolidateScheduled;
      const result = scheduled ? await memory.consolidateScheduled(Boolean(state.historyFirst)) :
        await memory.consolidate({ includeToday: true });
      if (scheduled) {
        const at = now();
        const budget = memory.consolidationBudget();
        const exhausted = result.budgetExhausted || budget.used >= budget.limit;
        const nextDay = Math.floor((at + 8 * 3600_000) / DAY + 1) * DAY - 8 * 3600_000 + 5 * 60_000;
        const complete = result.ok && !result.incomplete && !result.budgetExhausted;
        const status = !result.ok ? "failed" : complete ? "complete" : exhausted ? "budget" : "pending";
        // On large budgets alternate recent and historical work across batches.
        const historyFirst = !exhausted && result.ok && result.incomplete && !state.historyFirst;
        const dueAt = exhausted ? nextDay : at + (complete ? 4 * 3600_000 : result.ok ? 5 * 60_000 : RETRY);
        save({ dueAt, retryAt: dueAt, historyFirst, status, lastRunAt: at,
          lastCompletedAt: complete ? at : state.lastCompletedAt || null });
        api.log.info("[memory-cycle] " + status + " batches=" + budget.used + "/" + budget.limit);
        return;
      }
      if (result.ok && !result.incomplete && !result.budgetExhausted) {
        save({ dueAt: now() + INTERVAL, retryAt: 0, lastCompletedAt: now() });
        api.log.info("三天群聊记忆整理完成");
      } else {
        save({ ...state, retryAt: now() + (result.budgetExhausted ? 4 * 3600_000 : RETRY) });
        api.log.warn("三天记忆整理本轮尚未完成，将从已保存的进度继续");
      }
    } catch (error) {
      if (!enhanced()) throw error;
      save({ ...state, retryAt: now() + RETRY, status: "failed" });
      api.log.warn("[memory-cycle] 整理异常，稍后重试");
    } finally {
      running = false;
    }
  }

  api.route?.("/memory-cycle/status", () => {
    const { dueAt, lastRunAt, lastCompletedAt, status, retryAt } = read() || {};
    return { running, dueAt, retryAt, lastRunAt, lastCompletedAt, status };
  });
  api.later(1000, sweep);
  api.every(60000, sweep, "三天记忆整理");
  return sweep;
}

export default {
  id: "kirino-chat",
  name: "桐乃群聊、关系分层与高保真守卫",
  version,
  api: 1,
  setup(api) {
    const registry = registrationFor(api);
    const add = (name, file, handler, ...args) => registry.start(name, (child) => {
      const module = modules.get(file);
      if (module.status === "rejected") throw module.reason;
      return module.value[handler](child, ...args);
    });
    registry.start("final-reply-guard", (child) => { child.on("reply", cleanFinalReply); child.on("reply/items", guardReplyItems); });
    registry.start("dialogue-rules", (child) => {
      child.on("rules", rules => rules + "\n- 只发送给对方看的最终聊天正文。不要输出推理、英文自我纠错、格式检查、候选草稿或对 QQ 表情标签的讨论；这些过程绝不能混进回复。");
      let lastSource = "pending";
      child.on("persona", (text) => {
        lastSource = personaSource(text, child.config());
        return lastSource === "natural" ? NATURAL_PERSONA : text;
      });
      child.route?.("/dialogue/status", () => ({ enabled: naturalDialogueEnabled(child.config()), lastSource }));
      child.on("rules", (rules) => rules.replace(
        /- 像真人打字一样，一句一行[^\n]*/,
        naturalDialogueEnabled(child.config()) ? NATURAL_FORMAT :
        outboundModesEnabled(child.config())
          ? "- 日常闲聊以 4–14 字为主，吐槽/安利/拌嘴可用 12–28 字。L0–L1 一条，熟人才可用 ||| 拆成两条。查攻略、查数据和严肃回复按事实写完整，可保留格式。"
          : "- 随口回复以 4–14 字短句为主，吐槽/安利/拌嘴可自然说到 12–28 字；傲娇反差或炸毛时可用一次 ||| 拆成最多两条短气泡，极少用颜文字。认真查资料时可写清楚。"
      ));
    });
    registry.start("memory-cycle", registerMemoryCycle);
    const rhythm = add("rhythm", "behavior", "registerRhythm");
    add("presence", "behavior", "registerPresence");
    add("private-reasoning", "private-reasoning", "registerPrivateReasoning");
    let coldWar;
    let bond;
    const interactions = api.config().ext?.["kirino-chat"]?.interactionRoutingEnabled === false ? undefined :
      add("interaction-events", "interaction-events", "registerInteractionEvents", { coldWar: () => coldWar });
    const rel = add("relationship", "relationship", "registerRelationship", {
      interactions, prior: rhythm?.prior,
      readRepair: interactions ? (chatId, uid) => bond?.repairView(chatId, uid) : undefined,
      readBondScore: (chatId, uid) => bond?.familiarityScore?.(chatId, uid),
    });
    bond = add("bond", "bond", "registerBond", { interactions });
    let controls, pack;
    const learner = add("profile-learner", "profile-learner", "registerProfileLearner", {
      bond: bond?.view,
      purge: (scope) => controls?.purge(scope) ?? false,
      invalidate: scope => {
        rhythm?.invalidate(scope);
        pack?.dropCooldown(scope);
      },
    });
    const store = learner?.store;
    let circadian;
    pack = registry.start("memory-pack", (child) => {
      if (!store || !rel) throw new Error("需要群档案和关系模块");
      const module = modules.get("memory-pack");
      if (module.status === "rejected") throw module.reason;
      return module.value.registerMemoryPack(child, { store, relationship: rel, bond,
        replyMode: (chat, sender) => circadian?.replyMode(chat, sender) });
    });
    controls = registry.start("memory-ctl", (child) => {
      if (!store || !rel || !bond) throw new Error("需要群档案、关系和好感模块");
      const module = modules.get("memory-ctl");
      if (module.status === "rejected") throw module.reason;
      return module.value.registerMemoryControls(child, { store, relationship: rel, bond, pack, invalidate: rhythm?.invalidate });
    });
    add("group-eq", "group-eq", "registerGroupEq");
    const lifeMem = add("life-memory", "life-memory", "registerLifeMemory");
    circadian = add("circadian", "circadian", "registerCircadian", lifeMem);
    add("reconnect-catchup", "reconnect-catchup", "registerReconnectCatchup");
    add("kirino-space-invite", "kirino-space-invite", "registerKirinoSpaceInvite");
    registry.start("kirino-space-memory", (child) => {
      const module = modules.get("kirino-space-memory");
      if (module.status === "rejected") throw module.reason;
      return module.value.registerKirinoSpaceMemoryBridge(child, { store });
    });
    add("health-cmd", "health-cmd", "registerHealthCmd");
    coldWar = add("cold-war", "cold-war", "registerColdWar", { interactions });
    add("impression", "impression", "registerImpression", { bond, relationship: rel, replyMode: circadian?.replyMode, interactions, coldWar });
    add("media-guard", "media-guard", "registerMediaGuard");
    const fidelity = add("fidelity-review", "fidelity-review", "registerFidelityReview", {
      getImpression: () => registry.readStatus("/impression/status")?.distribution,
    });
    const deai = add("deai", "deai", "registerDeAi", { bond, relationship: rel, noteCleaning: fidelity?.noteCleaning });
    const windows = add("time-windows", "time-windows", "registerTimeWindows");
    if (interactions && rel) add("interaction-observer", "interaction-events", "registerInteractionObserver", {
      interactions, relationship: rel, canObserve: (scope) => !store?.control(scope).frozenAt,
    });
    add("typing-presence", "typing-presence", "registerTypingPresence");
    add("voice-tail", "voice-tail", "registerVoiceTail");
    add("voice-replies", "voice-replies", "registerVoiceReplies", { ...deai });
    add("kirino-expressions", "kirino-expressions", "registerKirinoExpressions", rel?.replyContext);
    registry.start("dialogue-bubbles", (child) => child.on("reply/items", (items, info) => {
      const config = child.config();
      return outboundModesEnabled(config) ? smartBubbleLimit(items, info, rel?.replyContext(info), config.ownerQQ) : smartBubbleLimit(items);
    }));
    const tokenOptimizer = add("token-optimizer", "token-optimizer", "registerTokenOptimizer");

    return {
      groupMemoryPrivacy: learner?.groupMemoryPrivacy,
      timeWindows: windows,
      tokenOptimizer,
      memoryScopes() {
        return {
          ...(pack?.status() || { ok: false }),
          lastDedupe: null,
          legacy: null,
        };
      },
      registrationStatus: registry.systems,
      readStatus: registry.readStatus,
    };
  },
};
