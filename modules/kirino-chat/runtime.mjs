import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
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
