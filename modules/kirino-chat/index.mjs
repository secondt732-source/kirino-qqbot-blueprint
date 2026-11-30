import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { registerRhythm, registerPresence } from "./behavior.mjs";
import { registerDeAi } from "./deai.mjs";
import { registerRelationship } from "./relationship.mjs";
import { registerMemoryControls } from "./memory-ctl.mjs";
import { registerGroupEq } from "./group-eq.mjs";
import { registerCircadian } from "./circadian.mjs";
import { registerLifeMemory } from "./life-memory.mjs";
import { registerBond } from "./bond.mjs";
import { registerHerdEcho } from "./herd-echo.mjs";
import { registerGroupLore } from "./group-lore.mjs";
import { registerTypoHumanizer } from "./typo-humanizer.mjs";
import { registerLinkReader } from "./link-reader.mjs";
import { registerReconnectCatchup } from "./reconnect-catchup.mjs";
import { registerHealthCmd } from "./health-cmd.mjs";
import { registerHippocampus } from "./hippocampus.mjs";
import { registerEssenceAndLike } from "./essence-like.mjs";
import { registerTypingPresence } from "./typing-presence.mjs";
import { registerChibaWeather } from "./weather-chiba.mjs";
import { registerImgBridge } from "./img-bridge.mjs";
import { registerColdWar } from "./cold-war.mjs";
import { registerSocialRadar } from "./social-radar.mjs";
import { registerEmojiReact } from "./emoji-react.mjs";
import { registerExpressionLearner } from "./expression-learner.mjs";
import { registerMemoryGraph } from "./memory-graph.mjs";
import { registerProfileLearner } from "./profile-learner.mjs";
import { registerMemoryPack } from "./memory-pack.mjs";
import { memberScope } from "./memory-scope.mjs";
import { registerGifGrid } from "./gif-grid.mjs";
import { registerKirinoExpressions } from "./kirino-expressions.mjs";
import { registerVoiceStt } from "./voice-stt.mjs";
import { registerBiliParser } from "./bili-parser.mjs";
import { registerActivePoke } from "./active-poke.mjs";
import { registerGalBgm } from "./gal-bgm.mjs";
import { registerMediaGuard } from "./media-guard.mjs";
import { registerForwardReader } from "./forward-reader.mjs";
import { registerKirinoSelfie } from "./selfie.mjs";

const DAY = 24 * 60 * 60 * 1000;
const INTERVAL = 3 * DAY;
const RETRY = 15 * 60 * 1000;

// 允许傲娇反差/炸毛场景拆成最多 2 条极短气泡，3 条以上或长内容合并为 1 条防刷屏
export function smartBubbleLimit(items) {
  if (items.length < 2 || items.some((item) => item.kind !== "text")) return items;
  const targets = new Set(items.filter((item) => item.replyTo).map((item) => item.replyTo));
  if (targets.size > 1) return items;
  if (items.length === 2) {
    const len0 = String(items[0].value || "").trim().length;
    const len1 = String(items[1].value || "").trim().length;
    if ((len0 <= 28 && len1 <= 28) || (len0 <= 12 && len1 <= 40)) {
      return items;
    }
  }
  return [{ ...items[0], replyTo: targets.values().next().value, value: items.map((item) => item.value).join(" ") }];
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
  version: "5.0.0",
  api: 1,
  setup(api) {
    api.on("rules", (rules) => rules.replace(
      /- 像真人打字一样，一句一行[^\n]*/,
      "- 随口回复以 4–14 字短句为主，吐槽/安利/拌嘴可自然说到 12–28 字；傲娇反差或炸毛时可用一次 ||| 拆成最多两条短气泡，极少用颜文字。认真查资料时可写清楚。"
    ));
    api.on("reply/items", smartBubbleLimit);
    registerMemoryCycle(api);
    registerRhythm(api);
    registerPresence(api);
    const rel = registerRelationship(api);
    const bond = registerBond(api);
    let controls;
    const learner = registerProfileLearner(api, { bond: bond.view, purge: (scope) => controls?.purge(scope) ?? false });
    const { store } = learner;
    const lore = registerGroupLore(api, { nameFor: (group, uid) => {
      const key = memberScope(group, uid, api.config().ownerQQ);
      return store.control(key).forgottenAt || store.control(key).frozenAt ? false : store.entries(key)?.nick || bond.view(group, uid)?.name;
    } });
    const slang = registerExpressionLearner(api);
    const pack = registerMemoryPack(api, { store, relationship: rel, bond, lore, slang });
    controls = registerMemoryControls(api, { store, relationship: rel, bond, pack });
    const graph = registerMemoryGraph(api);
    registerGroupEq(api);
    const lifeMem = registerLifeMemory(api);
    registerCircadian(api, lifeMem);
    registerHerdEcho(api);
    registerTypoHumanizer(api);
    registerLinkReader(api);
    registerReconnectCatchup(api);
    registerHealthCmd(api);
    registerHippocampus(api, { allowTier: (info) => !["L0", "L1"].includes(pack.getTier(info)) });
    registerEssenceAndLike(api);
    registerTypingPresence(api);
    registerChibaWeather(api);
    registerImgBridge(api);
    registerColdWar(api);
    registerSocialRadar(api);
    registerEmojiReact(api);
    registerGifGrid(api);
    registerKirinoExpressions(api, rel.getAxes);
    registerVoiceStt(api);
    registerBiliParser(api);
    registerActivePoke(api);
    registerGalBgm(api);
    registerMediaGuard(api);
    registerForwardReader(api);
    registerKirinoSelfie(api);
    registerDeAi(api);
    return { memoryScopes: () => ({ ...pack.status(), lastDedupe: graph.health().lastRun || null }) };
  },
};
