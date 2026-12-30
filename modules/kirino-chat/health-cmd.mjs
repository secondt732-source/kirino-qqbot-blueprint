// 哥哥专属 /状态 一键体检看板 (0 额外 LLM 工具，仅 ownerQQ 可触发)
// 在 QQ 里发「/状态」一秒查看：NTQQ 真在线探活耗时、今日消息与去AI味率、千叶天气与生活线、补漏/贴表情/精华/提醒、服务器 RAM/磁盘。

import { join } from "node:path";
import { aurabotPath } from "./runtime.mjs";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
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

const CMD_LIST_RE = /^[/／]?(?:指令|指令清单|命令|命令清单|菜单|帮助|help|commands)$/i;

export function buildCommandListText(isOwner = false) {
  const sections = [
    "【高坂桐乃指令清单】",
    "📌 互动与档案",
    "• 我的印象 / 印象卡：看熟络度、印象分和近期加减（群里可 @某人）",
    "• @桐乃 领养桐乃：获取桐乃小屋一次性注册/重置邀请码",
    "",
    "🎮 群聊工具",
    "• 群聊总结 / 昨日总结 / 今日词云：生成杂志日报或词云",
    "• 解析 <BV号或链接>：B 站视频解析",
    "",
    "🧠 记忆与偏好",
    "• /记忆 查看 | 删除 <词> | 本群 | 忘掉本群 | 别记这个 | 停止本群建档",
    "• /安静 [1h] / /取消安静：暂停或恢复本群主动插话",
    "• /别理我 / /可以理我 / /别语音 / /可以语音 / /别发表情 / /可以发表情",
  ];
  if (isOwner) {
    sections.push(
      "",
      "🔧 哥哥专属管理",
      "• 状态 / 体检：实时运行体检看板（网关/记忆/余额/省钱/资源）",
      "• /晚报：查看今日 3 行极简运营晚报（每晚 23:30 自动私发）",
      "• /省钱 / /立即瘦身：查看上下文水位或立刻压缩超标会话",
      "• /余额 / /余额校准：查 DeepSeek 与硅基/语音账单",
      "• 补漏：手动检索离线漏回消息",
      "• /停止主动 / /恢复主动：全局暂停或恢复主动搭话",
      "• /边界 解除 <作用域> <羞辱|二选一|偏好>：解除边界限制",
    );
  }
  sections.push("", "拿去吧 记不住别老来问我 哼");
  return sections.join("\n");
}

export function buildDailyBriefText({ date = bjDateStr(), wallet, optimizer, bond } = {}) {
  const ds = wallet?.deepseekBalance != null ? `¥${Number(wallet.deepseekBalance).toFixed(2)}` : "—";
  const sf = `¥${Number(wallet?.sfTodayCny || 0).toFixed(2)}`;
  const mm = `¥${Number(wallet?.mmTodayCny || 0).toFixed(2)}`;
  const rot = optimizer?.totalRotations ?? 0;
  const maxK = optimizer?.maxEstimatedTokens ? `${Math.round(optimizer.maxEstimatedTokens / 1000)}K` : "—";
  const active = optimizer?.activeSessions ?? 0;
  const movers = Array.isArray(bond?.todayMovers) && bond.todayMovers.length
    ? bond.todayMovers.slice(0, 2).map((m) => `${m.name}(${m.dailyDelta > 0 ? "+" : ""}${m.dailyDelta}·${m.score})`).join("、")
    : "今日平稳";
  return [
    `【桐乃晚报 · ${date}】`,
    `• 账单：DeepSeek 余额 ${ds}｜硅基今日 ${sf}｜语音 ${mm}`,
    `• 省钱：累计瘦身 ${rot} 次｜最高上下文 ${maxK}（活跃 ${active} 个会话）`,
    `• 好感变动：${movers}`,
  ].join("\n");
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

    const [deai, catchup, circ, bond, cold, wallet, scopes, opt, disk] = await Promise.all([
      fetchLocalJson("kirino-chat/deai/status"),
      fetchLocalJson("kirino-chat/catchup/status"),
      fetchLocalJson("kirino-chat/circadian/status"),
      fetchLocalJson("kirino-chat/bond/status"),
      fetchLocalJson("kirino-chat/cold-war/status"),
      fetchLocalJson("api-wallet/summary"),
      fetchLocalJson("../memory/scopes"),
      fetchLocalJson("kirino-chat/token-optimizer/status"),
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

    const cs = showPrivate ? circ?.currentScene : null;
    const scene = cs ? (typeof cs === "string" ? cs : `${cs.place || ""}·${cs.activity || ""}`).slice(0, 26) : "—";
    const leakPct = deai ? `${deai.rawBlacklistRatePercent ?? deai.leakRatePercent}%` : "—";
    const privVoice = circ?.privateVoiceEasterEgg ? `${circ.privateVoiceEasterEgg.usedToday}/${circ.privateVoiceEasterEgg.maxPerDay}` : "—";
    const recovered = catchup?.stats ? (Number(catchup.stats.privateRecovered || 0) + Number(catchup.stats.groupRecovered || 0)) : 0;

    return [
      `【高坂桐乃运行体检 · ${bjDateStr()}】`,
      `• 网关探活：${ntqqLine}｜哨兵：${wdStatus}`,
      `• 今日互动：共 ${todayLog.total} 条（桐乃回 ${todayLog.bot} 条）｜清洗前命中：${leakPct}`,
      `• 拟人状态：补漏 ${recovered}｜冷战中 ${cold?.active?.length ?? 0}｜私聊语音彩蛋 ${privVoice}｜此刻：${scene}`,
      `• 记忆档案：群友印象 ${bond?.trackedUsers ?? 0} 人｜群×人档案 ${scopes?.profiles?.counts?.member ?? 0} 份`,
      `• API 余额：DeepSeek ${wallet?.deepseekBalance != null ? `¥${Number(wallet.deepseekBalance).toFixed(2)}` : "—"}｜硅基今日估耗 ¥${Number(wallet?.sfTodayCny || 0).toFixed(2)}｜语音今日估耗 ¥${Number(wallet?.mmTodayCny || 0).toFixed(2)}`,
      `• 自动省钱：${opt?.enabled ? "开启" : "关闭"}｜累计瘦身 ${opt?.totalRotations ?? 0} 次｜最高上下文 ${opt?.maxEstimatedTokens ? `${Math.round(opt.maxEstimatedTokens / 1000)}K` : "—"}`,
      `• 云端资源：RAM ${usedMemGb}/${totalMemGb}G｜磁盘 ${disk}｜进程运行 ${upHours}h`,
      `本姑娘状态好着呢 少操心啦 哼 (￣∀￣)`,
    ].join("\n");
  }

  api.on("message", async (msg) => {
    if (!msg || !msg.chatId) return false;
    const text = String(msg.text || msg.wakeText || "").replace(/^@\S+\s*/, "").trim();
    if (msg.kind === "private" && CMD_LIST_RE.test(text)) {
      const owner = Boolean(api.isOwner(msg.userId));
      await api.reply(msg, buildCommandListText(owner));
      api.log.info(`[health-cmd] 已向${owner ? "哥哥" : "私聊用户"}发送指令清单`);
      return true;
    }
    if (!api.isOwner(msg.userId)) return false;
    if (msg.kind === "private" && /^[/／]?晚报$/.test(text)) {
      const [wallet, optimizer, bond] = await Promise.all([
        fetchLocalJson("api-wallet/summary"),
        fetchLocalJson("kirino-chat/token-optimizer/status"),
        fetchLocalJson("kirino-chat/bond/status"),
      ]);
      await api.reply(msg, buildDailyBriefText({ wallet, optimizer, bond }));
      return true;
    }
    const hitPrivate = msg.kind === "private" && /^[/／]?(?:状态|体检|系统状态|运行状态)$/.test(text);
    const hitGroup = msg.kind === "group" && /^[/／](?:状态|体检)$/.test(text);
    if (!hitPrivate && !hitGroup) return false;

    const report = await buildDashboardText(hitPrivate);
    await api.reply(msg, report);
    api.log.info(`[health-cmd] 已向哥哥发送实时运行体检`);
    return true;
  });

  // 哥哥专属每日 23:30 极简 3 行晚报（0 LLM 成本）
  const briefStateFile = api.dataDir?.("daily-brief.json");
  let lastBriefDate = "";
  if (briefStateFile && existsSync(briefStateFile)) {
    try { lastBriefDate = String(JSON.parse(readFileSync(briefStateFile, "utf8"))?.lastDate || ""); } catch {}
  }
  async function maybeSendDailyBrief() {
    const cfg = api.config?.() || {};
    if (!cfg.enabled || cfg.dryRun || cfg.ext?.["kirino-chat"]?.dailyBriefEnabled === false) return;
    const ownerQQ = String(cfg.ownerQQ || "");
    if (!ownerQQ) return;
    const bj = new Date(Date.now() + 8 * 3600_000);
    const today = bj.toISOString().slice(0, 10);
    if (bj.getUTCHours() !== 23 || bj.getUTCMinutes() < 30 || lastBriefDate === today) return;
    const sendText = api.core?.hub?.sendText;
    if (typeof sendText !== "function") return;
    lastBriefDate = today;
    if (briefStateFile) {
      try {
        mkdirSync(dirname(briefStateFile), { recursive: true });
        const tmp = briefStateFile + ".tmp";
        writeFileSync(tmp, JSON.stringify({ lastDate: today }) + "\n", { mode: 0o600 });
        renameSync(tmp, briefStateFile);
      } catch {}
    }
    try {
      const [wallet, optimizer, bond] = await Promise.all([
        fetchLocalJson("api-wallet/summary"),
        fetchLocalJson("kirino-chat/token-optimizer/status"),
        fetchLocalJson("kirino-chat/bond/status"),
      ]);
      await sendText(`private:${ownerQQ}`, buildDailyBriefText({ date: today, wallet, optimizer, bond }));
      api.log?.info?.(`[health-cmd] 已向哥哥发送今日 23:30 运营晚报`);
    } catch (err) {
      api.log?.warn?.(`[health-cmd] 每日晚报发送失败: ${err?.message || err}`);
    }
  }
  api.every?.(5 * 60_000, maybeSendDailyBrief, "daily-brief");

  api.route("/health/dashboard", async () => ({
    ok: true,
    report: await buildDashboardText(),
  }));
}
