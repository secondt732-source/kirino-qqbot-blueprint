// API 余额与账单面板 v1.0.0
// - DeepSeek 官方：实时查询 /user/balance（真实余额 + 每日快照自动算今日实耗）
// - 硅基流动 / MiniMax：国内按量账户无官方余额 API -> 读取本地精准计费账本 ledger.jsonl + 官网基准余额校准
// - 低余额自动私聊傲娇预警（绝不发群聊）+ QQ 私聊命令 /余额 与 /余额校准

import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const DSH_HOME = process.env.DSH_HOME || join(homedir(), ".dsh");
const AURABOT_DIR = process.env.AURABOT_DATA_DIR || join(DSH_HOME, "plugins-data", "aurabot");
const DSH_ENV = join(DSH_HOME, ".env");
const DSH_CRED = join(DSH_HOME, ".credentials.yaml");
const LEDGER_FILE = join(AURABOT_DIR, "modules-data", "api-wallet", "ledger.jsonl");

const DEFAULT_SETTINGS = {
  enabled: true,
  alertEnabled: true,
  alertThresholdCny: 10,
};

const DEFAULT_STATE = {
  deepseekCache: null,
  dailySnapshots: {}, // dateKey -> { dsStartBalance, dsLastBalance }
  calibrations: {
    siliconflow: null, // { balance: number, at: number, date: string }
    minimax: null,     // { balance: number, at: number, date: string }
  },
  lastAlertDate: {}, // provider -> dateKey
};

function bjDateKey(ts = Date.now()) {
  return new Date(ts + 8 * 3600_000).toISOString().slice(0, 10);
}

function bjMonthKey(ts = Date.now()) {
  return bjDateKey(ts).slice(0, 7);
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
  } catch {}
}

function readDeepSeekKey() {
  if (process.env.DEEPSEEK_API_KEY) return String(process.env.DEEPSEEK_API_KEY).trim();
  for (const p of [DSH_ENV, DSH_CRED]) {
    try {
      if (!existsSync(p)) continue;
      const txt = readFileSync(p, "utf8");
      for (const line of txt.split("\n")) {
        if (/deepseek/i.test(line)) {
          const m = line.match(/sk-[A-Za-z0-9_-]{16,}/);
          if (m) return m[0];
        }
      }
    } catch {}
  }
  return "";
}

async function fetchDeepSeekBalance() {
  const key = readDeepSeekKey();
  if (!key) return { ok: false, error: "未检测到 DEEPSEEK_API_KEY" };
  try {
    const res = await fetch("https://api.deepseek.com/user/balance", {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const infos = Array.isArray(j.balance_infos) ? j.balance_infos : [];
    const cny = infos.find((x) => x.currency === "CNY") || infos[0] || {};
    return {
      ok: true,
      available: Boolean(j.is_available),
      currency: cny.currency || "CNY",
      total: Number(cny.total_balance ?? 0),
      granted: Number(cny.granted_balance ?? 0),
      toppedUp: Number(cny.topped_up_balance ?? 0),
      checkedAt: Date.now(),
    };
  } catch (err) {
    return { ok: false, error: String(err?.message || "查询失败").slice(0, 60) };
  }
}

function aggregateLedger(calibrations) {
  const today = bjDateKey();
  const month = bjMonthKey();
  const stats = {
    siliconflow: {
      todayCny: 0, monthCny: 0, sinceCalCny: 0,
      todayImages: 0, todayLlmCalls: 0, todayTokens: 0, todayTtsCalls: 0,
      monthImages: 0, monthLlmCalls: 0,
    },
    minimax: {
      todayCny: 0, monthCny: 0, sinceCalCny: 0,
      todayCalls: 0, todayChars: 0, todayCacheHits: 0,
      monthCalls: 0, monthChars: 0, monthCacheHits: 0,
    },
  };

  if (!existsSync(LEDGER_FILE)) return stats;
  try {
    const lines = readFileSync(LEDGER_FILE, "utf8").split("\n").filter(Boolean);
    const sfCalAt = Number(calibrations?.siliconflow?.at || 0);
    const mmCalAt = Number(calibrations?.minimax?.at || 0);
    for (const line of lines) {
      let r;
      try { r = JSON.parse(line); } catch { continue; }
      const ts = Number(r.ts || 0);
      const d = String(r.date || (ts ? bjDateKey(ts) : ""));
      const m = d.slice(0, 7);
      const cost = Math.max(0, Number(r.estCny || 0));
      const units = Math.max(0, Number(r.units || 0));

      if (r.provider === "siliconflow") {
        const s = stats.siliconflow;
        if (m === month) {
          s.monthCny += cost;
          if (r.kind === "image") s.monthImages += 1;
          else if (r.kind === "llm") s.monthLlmCalls += 1;
        }
        if (d === today) {
          s.todayCny += cost;
          if (r.kind === "image") s.todayImages += 1;
          else if (r.kind === "llm") { s.todayLlmCalls += 1; s.todayTokens += units; }
          else if (r.kind === "tts") s.todayTtsCalls += 1;
        }
        if (sfCalAt && ts >= sfCalAt) s.sinceCalCny += cost;
      } else if (r.provider === "minimax") {
        const s = stats.minimax;
        if (m === month) {
          s.monthCny += cost;
          if (r.cached) s.monthCacheHits += 1;
          else { s.monthCalls += 1; s.monthChars += units; }
        }
        if (d === today) {
          s.todayCny += cost;
          if (r.cached) s.todayCacheHits += 1;
          else { s.todayCalls += 1; s.todayChars += units; }
        }
        if (mmCalAt && ts >= mmCalAt) s.sinceCalCny += cost;
      }
    }
  } catch {}

  for (const k of ["siliconflow", "minimax"]) {
    stats[k].todayCny = Number(stats[k].todayCny.toFixed(4));
    stats[k].monthCny = Number(stats[k].monthCny.toFixed(4));
    stats[k].sinceCalCny = Number(stats[k].sinceCalCny.toFixed(4));
  }
  return stats;
}

const fmtCny = (n) => (Number.isFinite(Number(n)) ? `¥${Number(n).toFixed(2)}` : "—");

export default {
  id: "api-wallet",
  name: "API 余额与账单面板",
  version: "1.0.0",
  api: 1,
  panel: "panel.js",
  defaults: DEFAULT_SETTINGS,
  setup(api) {
    const stateFile = api.dataDir("wallet-state.json");
    let state = readJson(stateFile, DEFAULT_STATE);
    if (!state.dailySnapshots) state.dailySnapshots = {};
    if (!state.calibrations) state.calibrations = { siliconflow: null, minimax: null };
    if (!state.lastAlertDate) state.lastAlertDate = {};

    const getSettings = () => ({ ...DEFAULT_SETTINGS, ...(api.settings?.() || {}) });

    function persist() {
      // Keep last 30 days of snapshots
      const keys = Object.keys(state.dailySnapshots).sort();
      if (keys.length > 30) {
        for (const k of keys.slice(0, keys.length - 30)) delete state.dailySnapshots[k];
      }
      saveJson(stateFile, state);
    }

    async function refreshDeepSeek(force = false) {
      const cached = state.deepseekCache;
      if (!force && cached?.ok && Date.now() - Number(cached.checkedAt || 0) < 120_000) {
        return cached;
      }
      const res = await fetchDeepSeekBalance();
      if (res.ok) {
        state.deepseekCache = res;
        const today = bjDateKey();
        const snap = state.dailySnapshots[today] || { dsStartBalance: res.total, dsLastBalance: res.total };
        if (typeof snap.dsStartBalance !== "number") snap.dsStartBalance = res.total;
        snap.dsLastBalance = res.total;
        state.dailySnapshots[today] = snap;
        persist();
      }
      return res.ok ? res : (cached || res);
    }

    async function buildSnapshot(force = false) {
      const ds = await refreshDeepSeek(force);
      const today = bjDateKey();
      const snap = state.dailySnapshots[today];
      const dsTodaySpend =
        ds?.ok && snap && typeof snap.dsStartBalance === "number"
          ? Math.max(0, Number((snap.dsStartBalance - ds.total).toFixed(4)))
          : null;

      const ledger = aggregateLedger(state.calibrations);
      const sfCal = state.calibrations?.siliconflow;
      const mmCal = state.calibrations?.minimax;
      const sfEstBalance = sfCal ? Math.max(0, Number((sfCal.balance - ledger.siliconflow.sinceCalCny).toFixed(2))) : null;
      const mmEstBalance = mmCal ? Math.max(0, Number((mmCal.balance - ledger.minimax.sinceCalCny).toFixed(2))) : null;

      return {
        ok: true,
        today,
        settings: getSettings(),
        deepseek: {
          ...ds,
          todaySpend: dsTodaySpend,
          consoleUrl: "https://platform.deepseek.com/usage",
        },
        siliconflow: {
          apiNote: "硅基流动国内站已下线 /v1/user/info（410 Gone），此处采用本地自动计费 + 基准校准估算",
          calibrated: sfCal,
          estBalance: sfEstBalance,
          ...ledger.siliconflow,
          consoleUrl: "https://cloud.siliconflow.cn/expensebill",
        },
        minimax: {
          apiNote: "MiniMax 按量账户无公开余额接口，此处按 speech-2.8-hd 实际合成字数精准估算（已扣除本地缓存命中）",
          calibrated: mmCal,
          estBalance: mmEstBalance,
          ...ledger.minimax,
          consoleUrl: "https://platform.minimaxi.com/user-center/payment/balance",
        },
      };
    }

    function formatQqReport(data) {
      const ds = data.deepseek;
      const sf = data.siliconflow;
      const mm = data.minimax;
      const dsLine = ds?.ok
        ? `• DeepSeek 官方（真实）：${fmtCny(ds.total)}（充值 ${fmtCny(ds.toppedUp)}｜今日实耗 ${ds.todaySpend !== null ? fmtCny(ds.todaySpend) : "统计中"}）`
        : `• DeepSeek 官方：查询失败（${ds?.error || "未知"}）`;
      const sfLine =
        `• 硅基流动（本地记账）：${sf.estBalance !== null ? `估余 ${fmtCny(sf.estBalance)}` : "未校准余额"}｜今日估耗 ${fmtCny(sf.todayCny)}` +
        `（自拍/画图 ${sf.todayImages} 张、分析 ${sf.todayLlmCalls} 次）`;
      const mmLine =
        `• MiniMax 语音（本地记账）：${mm.estBalance !== null ? `估余 ${fmtCny(mm.estBalance)}` : "未校准余额"}｜今日估耗 ${fmtCny(mm.todayCny)}` +
        `（新合成 ${mm.todayCalls} 条/${mm.todayChars} 字，缓存白嫖 ${mm.todayCacheHits} 次）`;
      return [
        `【API 余额与今日账单 · ${data.today}】`,
        dsLine,
        sfLine,
        mmLine,
        "",
        "提示：可发「/余额校准 硅基 余额」或「/余额校准 minimax 余额」录入官网数字开启估余预警。",
      ].join("\n");
    }

    async function checkLowBalanceAlert() {
      const cfg = getSettings();
      if (!cfg.enabled || !cfg.alertEnabled) return;
      const ownerQQ = String(api.config?.()?.ownerQQ || "");
      if (!ownerQQ) return;
      const threshold = Math.max(1, Number(cfg.alertThresholdCny || 10));
      const data = await buildSnapshot(true);
      const today = data.today;
      const warnings = [];

      if (data.deepseek?.ok && data.deepseek.total < threshold && state.lastAlertDate.deepseek !== today) {
        warnings.push(`DeepSeek 余额只剩 ${fmtCny(data.deepseek.total)}`);
        state.lastAlertDate.deepseek = today;
      }
      if (data.siliconflow.estBalance !== null && data.siliconflow.estBalance < threshold && state.lastAlertDate.siliconflow !== today) {
        warnings.push(`硅基流动估余只剩 ${fmtCny(data.siliconflow.estBalance)}`);
        state.lastAlertDate.siliconflow = today;
      }
      if (data.minimax.estBalance !== null && data.minimax.estBalance < threshold && state.lastAlertDate.minimax !== today) {
        warnings.push(`MiniMax 语音估余只剩 ${fmtCny(data.minimax.estBalance)}`);
        state.lastAlertDate.minimax = today;
      }

      if (warnings.length) {
        persist();
        const text = `……喂 提醒你一句，${warnings.join("，")} 了！快去充一下别聊到一半断电啊……才不是怕不能跟你聊天呢！`;
        try {
          await api.sendText(`private:${ownerQQ}`, text);
          api.log.info(`[api-wallet] 已向哥哥发送低余额私聊提醒: ${warnings.join("; ")}`);
        } catch {}
      }
    }

    api.later(8000, () => refreshDeepSeek(true));
    api.every(60 * 60_000, checkLowBalanceAlert, "API 余额巡检与低余额提醒");

    // Owner-only private chat commands: /余额 & /余额校准
    api.on("message", async (msg) => {
      const isPrivate = msg?.kind === "private" || String(msg?.chatId || "").startsWith("private:");
      if (!msg || !isPrivate || !api.isOwner(msg.userId)) return false;
      const text = String(msg.text || msg.wakeText || "").trim();

      if (/^[/／]?(?:余额|查余额|账单|api余额)$/i.test(text)) {
        const data = await buildSnapshot(true);
        await api.reply(msg, formatQqReport(data));
        return true;
      }

      const calM = /^[/／]?余额校准\s+(硅基|硅基流动|sf|siliconflow|minimax|语音|mm)\s+([0-9]+(?:\.[0-9]+)?)$/i.exec(text);
      if (calM) {
        const rawP = calM[1].toLowerCase();
        const val = Number(calM[2]);
        const key = /minimax|语音|mm/.test(rawP) ? "minimax" : "siliconflow";
        state.calibrations[key] = { balance: val, at: Date.now(), date: bjDateKey() };
        delete state.lastAlertDate[key];
        persist();
        const label = key === "minimax" ? "MiniMax 语音" : "硅基流动";
        await api.reply(msg, `好啦，${label} 基准余额已校准为 ${fmtCny(val)}，后面会自动按调用扣减估算。`);
        return true;
      }

      return false;
    });

    // Panel & health-cmd routes
    api.route("/state", async (req) => {
      const q = api.core?.http?.query?.(req) || {};
      return buildSnapshot(q.force === "1" || q.force === "true");
    });

    api.route("/summary", async () => {
      const d = await buildSnapshot(false);
      return {
        ok: true,
        deepseekBalance: d.deepseek?.ok ? d.deepseek.total : null,
        deepseekTodaySpend: d.deepseek?.todaySpend ?? null,
        sfEstBalance: d.siliconflow.estBalance,
        sfTodayCny: d.siliconflow.todayCny,
        mmEstBalance: d.minimax.estBalance,
        mmTodayCny: d.minimax.todayCny,
      };
    });

    api.route("/calibrate", async (req) => {
      const body = (await api.core?.http?.body?.(req).catch(() => ({}))) || {};
      const provider = String(body.provider || "").toLowerCase();
      const val = Number(body.balance);
      if (!["siliconflow", "minimax"].includes(provider)) {
        return { ok: false, message: "provider 仅支持 siliconflow 或 minimax" };
      }
      if (!Number.isFinite(val) || val < 0) {
        return { ok: false, message: "请输入有效的非负金额" };
      }
      state.calibrations[provider] = { balance: Number(val.toFixed(2)), at: Date.now(), date: bjDateKey() };
      delete state.lastAlertDate[provider];
      persist();
      return { ok: true, message: `已校准 ${provider} 余额为 ¥${val.toFixed(2)}`, data: await buildSnapshot(false) };
    });

    api.log.info("[api-wallet] loaded v1.0.0: DeepSeek 实时余额 + 硅基/MiniMax 本地计费面板就绪");
  },
};
