// 哥哥专属 /状态 一键体检看板 (0 额外 LLM 工具，仅 ownerQQ 可触发)
// 在 QQ 里发「/状态」一秒查看：NTQQ 真在线探活耗时、今日消息与去AI味率、千叶天气与生活线、补漏/贴表情/精华/提醒、服务器 RAM/磁盘。

import { join } from "node:path";
import { aurabotPath } from "./runtime.mjs";
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function bjDateStr() {
  return new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
}

async function fetchLocalJson(path) {
  try {
    const r = await fetch(`http://127.0.0.1:16190/aurabot/api/ext/${path}`, { signal: AbortSignal.timeout(2500) });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

function countTodayChatlog(directory) {
  try {
    const f = `${directory}/${bjDateStr()}.jsonl`;
    if (!existsSync(f)) return { total: 0, bot: 0 };
    const lines = readFileSync(f, "utf8").split("\n").filter(Boolean);
    let bot = 0;
    for (const l of lines) {
      if (l.includes("\"who\":\"bot\"")) bot++;
    }
    return { total: lines.length, bot };
  } catch {
    return { total: 0, bot: 0 };
  }
}

async function getDiskUsage() {
  try {
    const { stdout } = await execFileAsync("df", ["-h", "/"], { timeout: 2500 });
    const row = String(stdout || "").trim().split("\n")[1]?.trim().split(/\s+/);
    if (row && row.length >= 5) return `${row[2]}/${row[1]} (${row[4]})`;
  } catch {}
  return "未知";
}

export function registerHealthCmd(api) {
  async function buildDashboardText(showPrivate = true) {
    const ownerQQ = Number(api.config().ownerQQ || 0);
    const t0 = Date.now();
    let ntqqLine = `WS=${api.core?.onebot?.state || "?"}`;
    if (ownerQQ) {
      try {
        const probe = await api.onebot("get_stranger_info", { user_id: ownerQQ, no_cache: true }, { timeoutMs: 4000 });
        const ok = Boolean(probe?.user_id || probe?.data?.user_id);
        ntqqLine = ok ? `真在线 (${Date.now() - t0}ms)` : `异常 (${Date.now() - t0}ms)`;
      } catch (e) {
        ntqqLine = `探活失败 (${String(e?.message || "timeout").slice(0, 20)})`;
      }
    }

    const [deai, react, catchup, weather, circ, ess, bond, cold, remind, wallet, scopes, disk] = await Promise.all([
      fetchLocalJson("kirino-chat/deai/status"),
      fetchLocalJson("kirino-chat/emoji-react/status"),
      fetchLocalJson("kirino-chat/catchup/status"),
      fetchLocalJson("kirino-chat/weather/status"),
      fetchLocalJson("kirino-chat/circadian/status"),
      fetchLocalJson("kirino-chat/essence-like/status"),
      fetchLocalJson("kirino-chat/bond/status"),
      fetchLocalJson("kirino-chat/cold-war/status"),
      fetchLocalJson("kirino-remind/remind/status"),
      fetchLocalJson("api-wallet/summary"),
      fetchLocalJson("../memory/scopes"),
      getDiskUsage(),
    ]);

    const todayLog = countTodayChatlog(aurabotPath(api, "chatlog"));
    const totalMemGb = (os.totalmem() / 1073741824).toFixed(1);
    const usedMemGb = ((os.totalmem() - os.freemem()) / 1073741824).toFixed(1);
    const upHours = (process.uptime() / 3600).toFixed(1);

    const watchdogState = process.env.AURABOT_WATCHDOG_STATE || join(os.tmpdir(), "kirino-watchdog-state.json");
    let wdStatus = "待检";
    try {
      if (existsSync(watchdogState)) {
        const w = JSON.parse(readFileSync(watchdogState, "utf8"));
        wdStatus = w?.status || "未知";
      }
    } catch {}

    const chiba = weather?.chiba ? `${weather.chiba.temp}°C ${weather.chiba.desc}` : "未拉取";
    const cs = showPrivate ? circ?.currentScene : null;
    const scene = cs ? (typeof cs === "string" ? cs : `${cs.place || ""}·${cs.activity || ""}`).slice(0, 26) : "—";
    const leakPct = deai ? `${deai.leakRatePercent}%` : "—";
    const privVoice = circ?.privateVoiceEasterEgg ? `${circ.privateVoiceEasterEgg.usedToday}/${circ.privateVoiceEasterEgg.maxPerDay}` : "—";
    const recovered = catchup?.stats ? (Number(catchup.stats.privateRecovered || 0) + Number(catchup.stats.groupRecovered || 0)) : 0;

    return [
      `【高坂桐乃运行体检 · ${bjDateStr()}】`,
      `• 网关探活：${ntqqLine}｜哨兵：${wdStatus}`,
      `• 今日互动：共 ${todayLog.total} 条（桐乃回 ${todayLog.bot} 条）｜AI味泄露：${leakPct}`,
      `• 拟人状态：贴表情 ${react?.sent ?? 0}｜补漏 ${recovered}｜冷战中 ${cold?.active?.length ?? 0}｜私聊语音彩蛋 ${privVoice}`,
      `• 记忆档案：群友印象 ${bond?.trackedUsers ?? 0} 人｜群×人档案 ${scopes?.profiles?.counts?.member ?? 0} 份｜群精华 ${ess?.totalEssences ?? 0} 条｜待办闹钟 ${remind?.activeCount ?? 0} 个`,
      `• 生活锚点：千叶 ${chiba}｜此刻：${scene}`,
      `• API 余额：DeepSeek ${wallet?.deepseekBalance != null ? `¥${Number(wallet.deepseekBalance).toFixed(2)}` : "—"}｜硅基今日估耗 ¥${Number(wallet?.sfTodayCny || 0).toFixed(2)}｜语音今日估耗 ¥${Number(wallet?.mmTodayCny || 0).toFixed(2)}`,
      `• 云端资源：RAM ${usedMemGb}/${totalMemGb}G｜磁盘 ${disk}｜进程运行 ${upHours}h`,
      `本姑娘状态好着呢 少操心啦 哼 (￣∀￣)`,
    ].join("\n");
  }

  api.on("message", async (msg) => {
    if (!msg || !msg.chatId || !api.isOwner(msg.userId)) return false;
    const text = String(msg.text || msg.wakeText || "").replace(/^@\S+\s*/, "").trim();
    const hitPrivate = msg.kind === "private" && /^[/／]?(?:状态|体检|系统状态|运行状态)$/.test(text);
    const hitGroup = msg.kind === "group" && /^[/／](?:状态|体检)$/.test(text);
    if (!hitPrivate && !hitGroup) return false;

    const report = await buildDashboardText(hitPrivate);
    await api.reply(msg, report);
    api.log.info(`[health-cmd] 已向哥哥发送实时运行体检`);
    return true;
  });

  api.route("/health/dashboard", async () => ({
    ok: true,
    report: await buildDashboardText(),
  }));
}
