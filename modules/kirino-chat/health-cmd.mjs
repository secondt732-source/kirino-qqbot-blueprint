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

const CMD_LIST_RE = /^[/／]?(?:指令|指令清单|命令|命令清单|菜单|帮助|help|commands)$/i;

export function buildCommandListText(isOwner = false) {
  const sections = [
    "【高坂桐乃指令清单】",
    "📌 互动与档案",
    "• 我的印象 / 印象卡：看熟络度、印象分和近期加减（群里可 @某人）",
    "• 赞我：资料卡 10 连赞",
    "• 我的提醒 / 取消提醒 <编号>：查或删闹钟（直接说「10分钟后提醒我…」也能设）",
    "• 天气 <城市> / 千叶天气 / 北京天气：查实时天气",
    "",
    "🎮 群聊娱乐与工具",
    "• 群聊总结 / 昨日总结 / 今日词云：生成杂志日报或词云",
    "• 入典 / 语录 / 随机语录 / 删语录 <编号>：引用金句做语录海报",
    "• 敲打 / 摸头 / 垃圾桶 / 逮捕 / 举牌 @某人：做头像表情包",
    "• 解析 <BV号或链接>：B 站视频解析｜发图说「出处」：识图找番",
    "",
    "🧠 记忆与偏好",
    "• /记忆 查看 | 删除 <词> | 本群 | 忘掉本群 | 别记这个 | 别学这个 | 停止本群建档",
    "• /安静 [1h] / /取消安静：暂停或恢复本群主动插话",
    "• /别理我 / /可以理我 / /别语音 / /可以语音 / /别发表情 / /可以发表情",
  ];
  if (isOwner) {
    sections.push(
      "",
      "🔧 哥哥专属管理",
      "• 状态 / 体检：实时运行体检看板（网关/记忆/余额/省钱/资源）",
      "• /省钱 / /立即瘦身：查看上下文水位或立刻压缩超标会话",
      "• /余额 / /余额校准：查 DeepSeek 与硅基/语音账单",
      "• 补漏：手动检索离线漏回消息",
      "• /停止主动 / /恢复主动：全局暂停或恢复主动搭话",
      "• /边界 解除 <作用域> <羞辱|二选一|偏好>：解除边界限制",
      "• /记忆 通过黑话 <词>：审核群黑话",
    );
  }
  sections.push("", "拿去吧 记不住别老来问我 哼");
  return sections.join("\n");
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

    const [deai, react, catchup, weather, circ, ess, bond, cold, remind, wallet, scopes, opt, disk] = await Promise.all([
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
