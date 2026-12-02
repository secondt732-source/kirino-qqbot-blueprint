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

export function gatewayExtensionsEnabled(api) {
  const ext = api.config?.()?.ext;
  if (ext?.["kirino-perception"]?.onebotStandardOnly === true) return false;
  return ext?.["kirino-chat"]?.onebotStandardOnly !== true;
}
