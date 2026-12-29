import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export function aurabotPath(api, ...parts) {
  if (api?.dataDir) return resolve(api.dataDir(), "..", "..", ...parts);
  const root = process.env.AURABOT_DATA_DIR || join(process.env.DSH_HOME || join(homedir(), ".dsh"), "plugins-data", "aurabot");
  return join(root, ...parts);
}

export function siliconFlowKey(api) {
  try {
    return String(JSON.parse(readFileSync(aurabotPath(api, "local", "siliconflow-tts.json"), "utf8")).apiKey || "").trim();
  } catch {
    return "";
  }
}

export function deepSeekKey(api) {
  if (process.env.DEEPSEEK_API_KEY) return String(process.env.DEEPSEEK_API_KEY).trim();
  const dshHome = process.env.DSH_HOME || join(homedir(), ".dsh");
  const candidates = [
    join(dshHome, ".env"),
    join(dshHome, ".credentials.yaml"),
    aurabotPath(api, "..", "..", ".env"),
  ];
  for (const p of candidates) {
    try {
      if (!existsSync(p)) continue;
      const txt = readFileSync(p, "utf8");
      for (const line of txt.split(/\r?\n/)) {
        if (/deepseek/i.test(line)) {
          const m = line.match(/sk-[A-Za-z0-9_-]{16,}/);
          if (m) return m[0];
        }
      }
    } catch {}
  }
  return "";
}

export function probePython(api, consumer, imports) {
  const configured = api.settings?.()?.pythonBin || process.env.AURABOT_PYTHON;
  const candidates = configured ? [configured] : [join(homedir(), "Aurabot", "pyenv", "bin", "python"), "python3", "python"];
  const errors = [];
  for (const bin of candidates) {
    const result = spawnSync(bin, ["-c", "import " + imports.join(", ")], { encoding: "utf8", timeout: 3000 });
    if (result.status === 0) return { ok: true, bin };
    const detail = result.error?.code || result.stderr?.trim().split("\n").at(-1) || "退出码 " + result.status;
    errors.push(bin + " (" + detail + ")");
  }
  const error = "🔴 " + consumer + " Python 不可用，需 " + imports.join(", ") + "。已尝试 " + errors.join("；");
  (api.log?.error || api.log?.warn)?.(error);
  return { ok: false, bin: null, error };
}

export function gatewayExtensionsEnabled(api) {
  return api.config?.()?.ext?.["kirino-chat"]?.onebotStandardOnly !== true;
}

export const groupPacingEnabled = (config) => config?.ext?.["kirino-chat"]?.groupPacingEnabled === true;

const EXP_RULES = {
  voiceReplies: {
    private: { normalChance: [0.20, 0, 1], highEmotionChance: [0.40, 0, 1], cooldownSec: [120, 0], dailyMax: [10, 0, Infinity, true] },
    group: { normalChance: [0.10, 0, 1], highEmotionChance: [0.20, 0, 1], cooldownSec: [240, 0], dailyMax: [5, 0, Infinity, true] },
  },
  stickerReplies: { normalChance: [0.22, 0, 1], highEmotionChance: [0.38, 0, 1], cooldownSec: [45, 0] },
  impressionDeltas: {
    spam: [-8, -20, 0], night: [-10, -20, 0], repeat: [-6, -20, 0], doublesDown: [-12, -20, 0], hurry: [-5, -20, 0],
    help: [10, 0, 20], praise: [4, 0, 20], apology: [8, 0, 20], normal: [2, 0, 20],
  },
};

function readNumericRule(rules, raw) {
  return Object.fromEntries(Object.entries(rules).map(([key, [fallback, min, max = Infinity, integer = false]]) => {
    const value = Number.isFinite(raw?.[key]) ? Math.min(max, Math.max(min, raw[key])) : fallback;
    return [key, integer ? Math.floor(value) : value];
  }));
}

export const voiceReplySettings = (config, kind) =>
  readNumericRule(EXP_RULES.voiceReplies[kind], config?.ext?.["kirino-chat"]?.voiceReplies?.[kind]);

export const stickerReplySettings = (config) =>
  readNumericRule(EXP_RULES.stickerReplies, config?.ext?.["kirino-chat"]?.stickerReplies);

export const impressionDeltaSettings = (config) =>
  readNumericRule(EXP_RULES.impressionDeltas, config?.ext?.["kirino-chat"]?.impressionDeltas);
