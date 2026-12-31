/**
 * 用户自带 API（BYOK）本地配置与工具
 * - API Key 仅存储在用户本机（浏览器 localStorage 或桌宠客户端本地配置文件），永不上传云端服务器。
 */

export type ByokPreset = "deepseek" | "siliconflow" | "ollama" | "custom";

export interface ByokConfig {
  enabled: boolean;
  preset: ByokPreset;
  baseUrl: string;
  apiKey: string;
  model: string;
  visionModel: string;
}

export const BYOK_STORAGE_KEY = "kirino_byok_config_v1";

export const BYOK_PRESETS: Record<
  ByokPreset,
  { label: string; baseUrl: string; model: string; visionModel: string; keyOptional?: boolean; hint: string }
> = {
  deepseek: {
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    visionModel: "",
    hint: "性价比高，日常聊天极快（官方接口暂不含看图，看屏幕可选硅基流动或 Ollama）",
  },
  siliconflow: {
    label: "硅基流动",
    baseUrl: "https://api.siliconflow.cn/v1",
    model: "deepseek-ai/DeepSeek-V3",
    visionModel: "Qwen/Qwen2.5-VL-72B-Instruct",
    hint: "同时支持对话与视觉模型，填写后可直接开启「看屏幕吐槽」",
  },
  ollama: {
    label: "本机 Ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "qwen2.5:7b",
    visionModel: "llava",
    keyOptional: true,
    hint: "完全离线本机运行，API Key 可留空；需本机先启动 Ollama",
  },
  custom: {
    label: "自定义",
    baseUrl: "",
    model: "",
    visionModel: "",
    hint: "支持任意 OpenAI 兼容接口（填入 Base URL、模型名与 API Key）",
  },
};

export const DEFAULT_BYOK_CONFIG: ByokConfig = {
  enabled: false,
  preset: "deepseek",
  baseUrl: BYOK_PRESETS.deepseek.baseUrl,
  apiKey: "",
  model: BYOK_PRESETS.deepseek.model,
  visionModel: "",
};

export function isKirinoPetShell(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__KIRINO_PET_SHELL__);
}

export function isLocalhostUrl(url: string): boolean {
  return /^https?:\/\/(?:127\.0\.0\.1|localhost|\:\:1)(?::\d+)?(?:\/|$)/i.test(String(url || "").trim());
}

export function normalizeChatCompletionsUrl(baseUrl: string): string {
  const raw = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!raw) return "";
  if (/\/chat\/completions$/i.test(raw)) return raw;
  if (/\/v1$/i.test(raw)) return `${raw}/chat/completions`;
  return `${raw}/v1/chat/completions`;
}

export function isByokReady(cfg: ByokConfig | null | undefined): boolean {
  if (!cfg || !cfg.enabled) return false;
  const url = String(cfg.baseUrl || "").trim();
  const model = String(cfg.model || "").trim();
  if (!url || !model) return false;
  if (!/^https?:\/\//i.test(url)) return false;
  if (isLocalhostUrl(url) || cfg.preset === "ollama") return true;
  return Boolean(String(cfg.apiKey || "").trim());
}

export function isByokVisionReady(cfg: ByokConfig | null | undefined): boolean {
  if (!isByokReady(cfg)) return false;
  if (String(cfg!.visionModel || "").trim()) return true;
  if (cfg!.preset === "ollama") return true;
  return false;
}

export function loadByokConfig(): ByokConfig {
  if (typeof window === "undefined") return { ...DEFAULT_BYOK_CONFIG };
  try {
    const raw = window.localStorage.getItem(BYOK_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_BYOK_CONFIG };
    const parsed = JSON.parse(raw);
    const preset: ByokPreset = ["deepseek", "siliconflow", "ollama", "custom"].includes(parsed?.preset)
      ? parsed.preset
      : "deepseek";
    return {
      enabled: Boolean(parsed?.enabled),
      preset,
      baseUrl: typeof parsed?.baseUrl === "string" ? parsed.baseUrl : BYOK_PRESETS[preset].baseUrl,
      apiKey: typeof parsed?.apiKey === "string" ? parsed.apiKey : "",
      model: typeof parsed?.model === "string" ? parsed.model : BYOK_PRESETS[preset].model,
      visionModel: typeof parsed?.visionModel === "string" ? parsed.visionModel : "",
    };
  } catch {
    return { ...DEFAULT_BYOK_CONFIG };
  }
}

export async function saveByokConfig(next: ByokConfig, clearShellKey = false): Promise<ByokConfig> {
  if (typeof window !== "undefined") {
    let toStore: ByokConfig = next;
    if (isKirinoPetShell()) {
      const invoke = (window as any).__TAURI_INTERNALS__?.invoke;
      if (typeof invoke === "function") {
        const patch: Record<string, any> = {
          byokEnabled: next.enabled,
          byokPreset: next.preset,
          byokBaseUrl: next.baseUrl,
          byokModel: next.model,
          byokVisionModel: next.visionModel,
        };
        if (clearShellKey) {
          patch.clearApiKey = true;
        } else if (next.apiKey && next.apiKey !== "__STORED_IN_SHELL__") {
          patch.byokApiKey = next.apiKey;
        }
        const saved = await invoke("save_local_config", { patch });
        toStore = {
          enabled: Boolean(saved?.byokEnabled ?? next.enabled),
          preset: (["deepseek", "siliconflow", "ollama", "custom"].includes(saved?.byokPreset)
            ? saved.byokPreset
            : next.preset) as ByokPreset,
          baseUrl: String(saved?.byokBaseUrl ?? next.baseUrl),
          apiKey: saved?.hasApiKey ? "__STORED_IN_SHELL__" : "",
          model: String(saved?.byokModel ?? next.model),
          visionModel: String(saved?.byokVisionModel ?? next.visionModel),
        };
      }
    }
    try {
      window.localStorage.setItem(BYOK_STORAGE_KEY, JSON.stringify(toStore));
    } catch {}
    window.dispatchEvent(new CustomEvent("kirino:byok-updated", { detail: toStore }));
    return toStore;
  }
  return next;
}

export async function hydrateByokFromPetShell(): Promise<ByokConfig> {
  const local = loadByokConfig();
  if (!isKirinoPetShell()) return local;
  try {
    const invoke = (window as any).__TAURI_INTERNALS__?.invoke;
    if (typeof invoke !== "function") return local;
    const shellCfg = await invoke("load_local_config");
    if (!shellCfg || typeof shellCfg !== "object") return local;
    if (!shellCfg.byokBaseUrl && !shellCfg.hasApiKey && !shellCfg.byokEnabled) return local;
    const preset: ByokPreset = ["deepseek", "siliconflow", "ollama", "custom"].includes(shellCfg.byokPreset)
      ? shellCfg.byokPreset
      : local.preset;
    const merged: ByokConfig = {
      enabled: Boolean(shellCfg.byokEnabled),
      preset,
      baseUrl: String(shellCfg.byokBaseUrl || local.baseUrl || BYOK_PRESETS[preset].baseUrl),
      apiKey: shellCfg.hasApiKey ? "__STORED_IN_SHELL__" : "",
      model: String(shellCfg.byokModel || local.model || BYOK_PRESETS[preset].model),
      visionModel: String(shellCfg.byokVisionModel || local.visionModel || ""),
    };
    try {
      window.localStorage.setItem(BYOK_STORAGE_KEY, JSON.stringify(merged));
    } catch {}
    return merged;
  } catch {
    return local;
  }
}
