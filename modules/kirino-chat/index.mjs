import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { memberScope } from "./memory-scope.mjs";
import { activeProfileFact, profileLearningEnabled, strictProfileAlias } from "./profile-facts.mjs";
import { familiarOutbound, outboundModeFor, outboundModesEnabled } from "./outbound-mode.mjs";

import { registrationFor } from "./registration.mjs";

const { version } = JSON.parse(readFileSync(new URL("./module.json", import.meta.url), "utf8"));
const files = [
  "behavior", "deai", "relationship", "memory-ctl", "group-eq", "circadian", "lorebook",
  "life-memory", "bond", "herd-echo", "group-lore", "typo-humanizer", "link-reader",
  "reconnect-catchup", "health-cmd", "hippocampus", "essence-like", "typing-presence", "weather-chiba",
  "img-bridge", "cold-war", "social-radar", "emoji-react", "expression-learner", "memory-graph",
  "profile-learner", "memory-pack", "gif-grid", "kirino-expressions", "voice-stt", "bili-parser", "private-reasoning", "group-pacing",
  "active-poke", "gal-bgm", "media-guard", "forward-reader", "selfie", "impression", "fidelity-review", "quiet-ctl", "time-windows", "voice-tail", "voice-replies", "interaction-events", "experience-settings",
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
  if (!info && (texts.length !== items.length || targets.size > 1)) return items;
  if (texts.length === 2 && (!info || familiarOutbound(info.chatId, turn, ownerQQ))) {
    const len0 = String(texts[0].value || "").trim().length;
    const len1 = String(texts[1].value || "").trim().length;
    if ((len0 <= 28 && len1 <= 28) || (len0 <= 12 && len1 <= 40)) {
      return items;
    }
  }
  const merged = { ...texts[0], replyTo: targets.values().next().value, value: texts.map((item) => item.value).join(" ") };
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
    const state = read();
    if (!state) {
      save({ dueAt: time + INTERVAL, retryAt: 0 });
      return;
    }
    if (time < Math.max(state.dueAt, state.retryAt || 0)) return;
    const memory = api.use("memory");
    if (!memory?.consolidate) return;
    running = true;
    try {
      const result = await memory.consolidate({ includeToday: true });
      if (result.ok && !result.incomplete && !result.budgetExhausted) {
        save({ dueAt: now() + INTERVAL, retryAt: 0, lastCompletedAt: now() });
        api.log.info("三天群聊记忆整理完成");
      } else {
        save({ ...state, retryAt: now() + (result.budgetExhausted ? DAY : RETRY) });
        api.log.warn("三天记忆整理本轮尚未完成，将从已保存的进度继续");
      }
    } finally {
      running = false;
    }
  }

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
    registry.start("dialogue-rules", (child) => {
      child.on("rules", (rules) => rules.replace(
        /- 像真人打字一样，一句一行[^\n]*/,
        outboundModesEnabled(child.config())
          ? "- 日常闲聊以 4–14 字为主，吐槽/安利/拌嘴可用 12–28 字。L0–L1 一条，熟人才可用 ||| 拆成两条。查攻略、查数据和严肃回复按事实写完整，可保留格式。"
          : "- 随口回复以 4–14 字短句为主，吐槽/安利/拌嘴可自然说到 12–28 字；傲娇反差或炸毛时可用一次 ||| 拆成最多两条短气泡，极少用颜文字。认真查资料时可写清楚。"
      ));
    });
    registry.start("memory-cycle", registerMemoryCycle);
    const experience = add("experience-settings", "experience-settings", "registerExperienceSettings");
    add("rhythm", "behavior", "registerRhythm");
    add("presence", "behavior", "registerPresence");
    add("private-reasoning", "private-reasoning", "registerPrivateReasoning");
    const groupPacing = add("group-pacing", "group-pacing", "registerGroupPacing");
    let coldWar;
    let bond;
    const interactions = api.config().ext?.["kirino-chat"]?.interactionRoutingEnabled === false ? undefined :
      add("interaction-events", "interaction-events", "registerInteractionEvents", { coldWar: () => coldWar });
    const canonQuotes = add("canon-quotes", "lorebook", "registerCanonQuotes");
    const rel = add("relationship", "relationship", "registerRelationship", {
      interactions, canonQuotes, readRepair: interactions ? (chatId, uid) => bond?.repairView(chatId, uid) : undefined,
    });
    bond = add("bond", "bond", "registerBond", { interactions, experience });
    let controls;
    const learner = add("profile-learner", "profile-learner", "registerProfileLearner", {
      bond: bond?.view,
      purge: (scope) => controls?.purge(scope) ?? false,
    });
    const store = learner?.store;
    const lore = add("group-lore", "group-lore", "registerGroupLore", { nameFor: (group, uid) => {
      const config = api.config();
      const key = memberScope(group, uid, config.ownerQQ);
      const control = store?.control(key);
      if (control?.forgottenAt || control?.frozenAt || control?.profileOptedOutAt) return false;
      const profile = store?.entries(key);
      if (!profileLearningEnabled(config)) return profile?.nick || bond?.view(group, uid)?.name;
      const nick = activeProfileFact(profile, "nick", profile?.nick, Date.now(), 20);
      return nick?.source === "self" ? strictProfileAlias(nick.text) || false : false;
    } });
    const slang = add("expression-learner", "expression-learner", "registerExpressionLearner");
    let circadian;
    const pack = registry.start("memory-pack", (child) => {
      if (!store || !rel) throw new Error("需要群档案和关系模块");
      const module = modules.get("memory-pack");
      if (module.status === "rejected") throw module.reason;
      return module.value.registerMemoryPack(child, { store, relationship: rel, bond, lore, slang,
        replyMode: (chat, sender) => circadian?.replyMode(chat, sender) });
    });
    controls = registry.start("memory-ctl", (child) => {
      if (!store || !rel || !bond) throw new Error("需要群档案、关系和好感模块");
      const module = modules.get("memory-ctl");
      if (module.status === "rejected") throw module.reason;
      return module.value.registerMemoryControls(child, { store, relationship: rel, bond, pack, slang });
    });
    const graph = add("memory-graph", "memory-graph", "registerMemoryGraph", { profileStore: store });
    add("group-eq", "group-eq", "registerGroupEq");
    const lifeMem = add("life-memory", "life-memory", "registerLifeMemory");
    circadian = add("circadian", "circadian", "registerCircadian", lifeMem, { experience });
    add("herd-echo", "herd-echo", "registerHerdEcho");
    add("link-reader", "link-reader", "registerLinkReader");
    add("reconnect-catchup", "reconnect-catchup", "registerReconnectCatchup");
    add("health-cmd", "health-cmd", "registerHealthCmd");
    add("hippocampus", "hippocampus", "registerHippocampus", { allowTier: (info) => Boolean(pack) && !["L0", "L1"].includes(pack.getTier(info)) });
    add("essence-like", "essence-like", "registerEssenceAndLike");
    add("weather-chiba", "weather-chiba", "registerChibaWeather");
    add("img-bridge", "img-bridge", "registerImgBridge");
    coldWar = add("cold-war", "cold-war", "registerColdWar", { interactions });
    add("impression", "impression", "registerImpression", { bond, relationship: rel, replyMode: circadian?.replyMode, interactions, coldWar });
    add("social-radar", "social-radar", "registerSocialRadar");
    add("emoji-react", "emoji-react", "registerEmojiReact");
    add("gif-grid", "gif-grid", "registerGifGrid");
    add("voice-stt", "voice-stt", "registerVoiceStt");
    add("bili-parser", "bili-parser", "registerBiliParser");
    add("active-poke", "active-poke", "registerActivePoke");
    add("gal-bgm", "gal-bgm", "registerGalBgm");
    add("media-guard", "media-guard", "registerMediaGuard");
    add("forward-reader", "forward-reader", "registerForwardReader");
    add("selfie", "selfie", "registerKirinoSelfie");
    const fidelity = add("fidelity-review", "fidelity-review", "registerFidelityReview", {
      getImpression: bond?.impressionDistribution,
      findMemes: slang ? (group, text) => slang.query(group, text).map((item) => item.split("＝", 1)[0]) : undefined,
    });
    const deai = add("deai", "deai", "registerDeAi", { bond, relationship: rel, noteCleaning: fidelity?.noteCleaning });
    const quiet = add("quiet-ctl", "quiet-ctl", "registerQuietControls");
    const windows = add("time-windows", "time-windows", "registerTimeWindows");
    if (interactions && rel) add("interaction-observer", "interaction-events", "registerInteractionObserver", {
      interactions, relationship: rel, canObserve: (scope) => !store?.control(scope).frozenAt,
    });
    add("typing-presence", "typing-presence", "registerTypingPresence");
    add("voice-tail", "voice-tail", "registerVoiceTail");
    add("voice-replies", "voice-replies", "registerVoiceReplies", { ...deai, experience });
    add("kirino-expressions", "kirino-expressions", "registerKirinoExpressions", rel?.replyContext, { experience });
    registry.start("dialogue-bubbles", (child) => child.on("reply/items", (items, info) => {
      const config = child.config();
      return outboundModesEnabled(config) ? smartBubbleLimit(items, info, rel?.replyContext(info), config.ownerQQ) : smartBubbleLimit(items);
    }));
    add("typo-humanizer", "typo-humanizer", "registerTypoHumanizer", { replyContext: rel?.replyContext });

    return {
      quiet,
      groupPacing,
      groupMemoryPrivacy: learner?.groupMemoryPrivacy,
      timeWindows: windows,
      memoryScopes() {
        const graphHealth = graph?.health();
        return {
          ...(pack?.status() || { ok: false }),
          lastDedupe: graphHealth?.lastRun || null,
          legacy: graphHealth?.legacy || null,
        };
      },
      registrationStatus: registry.systems,
      readStatus: registry.readStatus,
    };
  },
};
