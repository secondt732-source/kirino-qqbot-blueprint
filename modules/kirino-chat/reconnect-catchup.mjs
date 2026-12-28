// 桐乃重连自动补漏引擎 (Reconnect Offline Catch-Up v1.0.0)
// - 监听 OneBot 重连 / 服务重启上线，延迟 12 秒待 NapCat 拉齐离线消息后自动检索：
//   ① 哥哥私聊 (get_friend_msg_history)：检索最后一次回复后 6 小时内漏回的私聊消息，合并成 1 条自然桐乃回复
//   ② 白名单群聊 (get_group_msg_history)：仅检索 3 小时内明确 @桐乃 或点名「桐乃/高坂桐乃」且未回复的消息，每群合并成 1 条自然补回
// - 严格防重复回复 (handledMsgIds 持久化去重)、防撞车 (跳过 25 秒内刚到的实时消息)、防刷屏 (每轮 ≥5 分钟冷却、每群错峰 3.5 秒)
// - 0 额外 LLM 工具！支持哥哥随时发「补漏」手动触发一次。

import { gatewayExtensionsEnabled } from "./runtime.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { cleanAiFlavor } from "./deai.mjs";

const PRIVATE_LOOKBACK_MS = 6 * 3600_000;
const GROUP_LOOKBACK_MS = 3 * 3600_000;
const LIVE_GRACE_MS = 25_000;       // Never race with real-time messages arriving in the last 25s
const AUTO_COOLDOWN_MS = 5 * 60_000;
const HANDLED_RING_MAX = 400;

const SKIP_CMD_RE = /^[/／]?(?:群聊总结|今日总结|昨日总结|群日报|词云|我的印象|好感度|印象卡|赞我|补漏|我的提醒|提醒列表|颜文字)/;

function segsToText(segs, botQQ) {
  const arr = Array.isArray(segs) ? segs : [];
  let text = "";
  let atBot = false;
  for (const s of arr) {
    if (!s || typeof s !== "object") continue;
    if (s.type === "text" && s.data?.text) text += String(s.data.text);
    else if (s.type === "at") {
      const selfQQ = String(botQQ ?? "").trim();
      const qq = String(s.data?.qq ?? "").trim();
      if (selfQQ && qq === selfQQ) atBot = true;
    } else if (s.type === "image") {
      text += String(s.data?.summary || "[图片]");
    } else if (s.type === "record") {
      text += "[语音]";
    } else if (s.type === "forward") {
      text += "[合并转发]";
    }
  }
  return { text: text.replace(/\s+/g, " ").trim(), atBot };
}

function fmtHhMm(tsMs) {
  const d = new Date(tsMs + 8 * 3600_000);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

export function registerReconnectCatchup(api) {
  const stateFile = api.dataDir("catchup-state.json");
  let state = {
    lastRunAt: 0,
    lastBotReplyAt: {}, // chatId -> tsMs
    handledIds: [],     // string[]
    stats: { runs: 0, privateRecovered: 0, groupRecovered: 0 },
  };
  let running = false;
  let prevObState = "";
  let scheduledTimer = null;

  try {
    if (existsSync(stateFile)) {
      const parsed = JSON.parse(readFileSync(stateFile, "utf8"));
      if (parsed && typeof parsed === "object") {
        state = {
          lastRunAt: Number(parsed.lastRunAt || 0),
          lastBotReplyAt: parsed.lastBotReplyAt || {},
          handledIds: Array.isArray(parsed.handledIds) ? parsed.handledIds : [],
          stats: parsed.stats || { runs: 0, privateRecovered: 0, groupRecovered: 0 },
        };
      }
    }
  } catch {}

  const handledSet = new Set(state.handledIds.map(String));

  function saveState() {
    try {
      state.handledIds = [...handledSet].slice(-HANDLED_RING_MAX);
      mkdirSync(dirname(stateFile), { recursive: true });
      const tmp = stateFile + ".tmp";
      writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
      renameSync(tmp, stateFile);
    } catch {}
  }

  function markHandled(mid) {
    if (!mid) return;
    handledSet.add(String(mid));
    if (handledSet.size > HANDLED_RING_MAX + 50) {
      const keep = [...handledSet].slice(-HANDLED_RING_MAX);
      handledSet.clear();
      for (const k of keep) handledSet.add(k);
    }
  }

  // Track every live incoming message ID & outgoing bot reply timestamp so catch-up never double-replies!
  api.on("message", async (msg) => {
    if (!msg || !msg.chatId) return false;
    if (msg.messageId) markHandled(msg.messageId);

    // Owner manual command: "补漏" / "/补漏"
    const text = String(msg.text || msg.wakeText || "").replace(/^@\S+\s*/, "").trim();
    if (/^[/／]?(?:补漏|重连补漏|检索未回)$/.test(text) && api.isOwner(msg.userId)) {
      const res = await runCatchup({ force: true, dryRun: false, trigger: "manual" });
      if (res.recoveredChats === 0) {
        await api.reply(msg, `查完啦 最近掉线期间没有漏回的消息 放心吧 (￣∀￣)`);
      } else {
        await api.reply(msg, `补漏完成！刚补回了 ${res.recoveredChats} 个聊天里的 ${res.recoveredMsgs} 条漏回消息 (*´∀｀)`);
      }
      return true;
    }
    return false;
  });

  api.on("send", (segments, info) => {
    if (info?.chatId) {
      state.lastBotReplyAt[String(info.chatId)] = Date.now();
    }
    return segments;
  });

  async function runCatchup({ force = false, dryRun = false, trigger = "auto" } = {}) {
    const cfg = api.config();
    if (!gatewayExtensionsEnabled(api)) return { ok: true, skipped: true, reason: "standard-only", recoveredChats: 0, recoveredMsgs: 0 };
    if (running) return { ok: false, reason: "already running", recoveredChats: 0, recoveredMsgs: 0 };
    if (!cfg.enabled || cfg.dryRun) return { ok: false, reason: "bot disabled", recoveredChats: 0, recoveredMsgs: 0 };
    if (api.core?.onebot?.state !== "connected") return { ok: false, reason: "onebot not connected", recoveredChats: 0, recoveredMsgs: 0 };

    const now = Date.now();
    if (!force && now - (state.lastRunAt || 0) < AUTO_COOLDOWN_MS) {
      return { ok: true, skipped: true, reason: "cooldown", recoveredChats: 0, recoveredMsgs: 0 };
    }

    running = true;
    const botQQ = String(cfg.botQQ ?? "").trim();
    const ownerQQ = String(cfg.ownerQQ || "");
    const wakeWords = Array.isArray(cfg.group?.wakeWords) && cfg.group.wakeWords.length
      ? cfg.group.wakeWords
      : ["桐乃", "高坂桐乃"];
    const groups = cfg.allow?.groups || [];

    const report = { ok: true, trigger, dryRun, recoveredChats: 0, recoveredMsgs: 0, details: [] };

    try {
      if (!dryRun) {
        state.lastRunAt = now;
        state.stats.runs = (state.stats.runs || 0) + 1;
      }

      // 1. Check Owner Private Chat missed messages
      if (ownerQQ) {
        try {
          const hist = await api.onebot("get_friend_msg_history", { user_id: Number(ownerQQ), count: 12 }, { timeoutMs: 8000 });
          const msgs = (hist?.messages || hist?.data?.messages || []).slice().sort((a, b) => Number(a.time || 0) - Number(b.time || 0));
          const chatId = `private:${ownerQQ}`;

          // Find timestamp of latest bot message inside history or local state
          let lastBotTs = Number(state.lastBotReplyAt[chatId] || 0);
          for (const m of msgs) {
            if (botQQ && String(m.user_id || m.sender?.user_id || "") === botQQ) {
              const tMs = Number(m.time || 0) * 1000;
              if (tMs > lastBotTs) lastBotTs = tMs;
            }
          }

          const missed = [];
          for (const m of msgs) {
            const uid = String(m.user_id || m.sender?.user_id || "");
            const mid = String(m.message_id || "");
            const tMs = Number(m.time || 0) * 1000;
            if (!uid || uid === botQQ || uid !== ownerQQ) continue;
            if (tMs <= lastBotTs) continue;
            if (now - tMs > PRIVATE_LOOKBACK_MS || now - tMs < LIVE_GRACE_MS) continue;
            if (mid && handledSet.has(mid)) continue;
            const { text } = segsToText(m.message, botQQ);
            if (!text || SKIP_CMD_RE.test(text)) continue;
            missed.push({ mid, tMs, text });
          }

          if (missed.length) {
            const items = missed.slice(-4);
            report.recoveredChats++;
            report.recoveredMsgs += items.length;
            report.details.push({ chatId, count: items.length, preview: items.map((x) => `[${fmtHhMm(x.tMs)}] ${x.text.slice(0, 40)}`) });

            if (!dryRun) {
              for (const x of items) markHandled(x.mid);
              saveState();
              const prompt = `【重连补漏·L3唯一哥哥私聊】你刚才 QQ 掉线了一会儿，刚重新连上就看到哥哥离线期间给你发了以下消息：\n` +
                items.map((x) => `[${fmtHhMm(x.tMs)}] 哥哥：${x.text}`).join("\n") +
                `\n请按高坂桐乃对哥哥的傲娇口吻（不要说客服腔，用空格代替逗号句号），先自然顺口提一句「刚掉线没收到」或「刚刚信号断了」，再直接把哥哥的话一起回应完（1–2 句短口语即可）。`;
              const rawReply = await api.think(prompt, { title: "reconnect-catchup-private", timeoutMs: 35_000 });
              const cleaned = cleanAiFlavor(String(rawReply || "").trim());
              if (cleaned) {
                await api.sendText(chatId, cleaned);
                state.lastBotReplyAt[chatId] = Date.now();
                state.stats.privateRecovered = (state.stats.privateRecovered || 0) + items.length;
                api.log.info(`[catchup] 私聊补回 ${items.length} 条 -> ${chatId}`);
              }
            }
          }
        } catch (err) {
          api.log.warn(`[catchup] 私聊历史检索失败: ${err.message}`);
        }
      }

      // 2. Check Whitelisted Groups (fetch read-only histories concurrently; keep outbound send stagger!)
      const groupHistories = await Promise.allSettled(
        groups.map(async (gid) => api.onebot("get_group_msg_history", { group_id: Number(gid), count: 25 }, { timeoutMs: 8000 }))
      );
      for (let i = 0; i < groups.length; i++) {
        const gid = groups[i];
        try {
          const histRes = groupHistories[i];
          if (histRes.status === "rejected") throw histRes.reason;
          const hist = histRes.value;
          const msgs = (hist?.messages || hist?.data?.messages || []).slice().sort((a, b) => Number(a.time || 0) - Number(b.time || 0));
          const chatId = `group:${gid}`;

          let lastBotTs = Number(state.lastBotReplyAt[chatId] || 0);
          for (const m of msgs) {
            if (botQQ && String(m.user_id || m.sender?.user_id || "") === botQQ) {
              const tMs = Number(m.time || 0) * 1000;
              if (tMs > lastBotTs) lastBotTs = tMs;
            }
          }

          const missed = [];
          for (const m of msgs) {
            const uid = String(m.user_id || m.sender?.user_id || "");
            const mid = String(m.message_id || "");
            const tMs = Number(m.time || 0) * 1000;
            if (!uid || uid === botQQ) continue;
            if (tMs <= lastBotTs) continue;
            if (now - tMs > GROUP_LOOKBACK_MS || now - tMs < LIVE_GRACE_MS) continue;
            if (mid && handledSet.has(mid)) continue;
            const { text, atBot } = segsToText(m.message, botQQ);
            if (!text || SKIP_CMD_RE.test(text)) continue;
            const calledName = wakeWords.some((w) => w && text.includes(w));
            if (!atBot && !calledName) continue;
            const nick = String(m.sender?.card || m.sender?.nickname || uid).slice(0, 14);
            missed.push({ mid, uid, nick, tMs, text });
          }

          if (missed.length) {
            const items = missed.slice(-3);
            report.recoveredChats++;
            report.recoveredMsgs += items.length;
            report.details.push({ chatId, count: items.length, preview: items.map((x) => `[${fmtHhMm(x.tMs)}] ${x.nick}: ${x.text.slice(0, 40)}`) });

            if (!dryRun) {
              for (const x of items) markHandled(x.mid);
              saveState();
              const prompt = `【重连补漏·QQ群聊】你刚才 QQ 掉线没收到，刚重连上来发现群里有人喊你：\n` +
                items.map((x) => `[${fmtHhMm(x.tMs)}] ${x.nick}：${x.text}`).join("\n") +
                `\n请按高坂桐乃在熟人群的傲娇短口语（用空格代替逗号句号，绝不写小作文），自然补一句「刚掉线没看见」并顺手把上面的话接住回复（1–2 句搞定）。`;
              const rawReply = await api.think(prompt, { title: `reconnect-catchup-${gid}`, timeoutMs: 35_000 });
              const cleaned = cleanAiFlavor(String(rawReply || "").trim());
              if (cleaned) {
                const uniqueSenders = [...new Set(items.map((x) => x.uid))];
                if (uniqueSenders.length === 1) {
                  await api.sendSegments(chatId, [
                    { type: "at", data: { qq: uniqueSenders[0] } },
                    { type: "text", data: { text: ` ${cleaned}` } },
                  ], "reconnect-catchup");
                } else {
                  await api.sendText(chatId, cleaned);
                }
                state.lastBotReplyAt[chatId] = Date.now();
                state.stats.groupRecovered = (state.stats.groupRecovered || 0) + items.length;
                api.log.info(`[catchup] 群聊补回 ${items.length} 条 -> ${chatId}`);
              }
              await new Promise((r) => setTimeout(r, 3500));
            }
          }
        } catch (err) {
          api.log.warn(`[catchup] 群 ${gid} 历史检索失败: ${err.message}`);
        }
      }

      if (!dryRun) saveState();
      return report;
    } finally {
      running = false;
    }
  }

  function scheduleCatchup(trigger, delayMs = 12_000) {
    if (scheduledTimer) clearTimeout(scheduledTimer);
    scheduledTimer = setTimeout(() => {
      scheduledTimer = null;
      runCatchup({ force: false, dryRun: false, trigger }).catch(() => {});
    }, delayMs);
  }

  // Trigger A: OneBot lifecycle connect event
  api.on("onebot", (ev) => {
    if (ev?.post_type === "meta_event" && ev?.meta_event_type === "lifecycle" && ev?.sub_type === "connect") {
      api.log.info("[catchup] 检测到 OneBot 重连事件，12 秒后自动检索掉线期间未回复消息");
      scheduleCatchup("lifecycle-connect", 12_000);
    }
  });

  // Trigger B: Poll OneBot connection state transitions (disconnected -> connected)
  api.every(15_000, () => {
    const cur = String(api.core?.onebot?.state || "");
    if (prevObState && prevObState !== "connected" && cur === "connected") {
      api.log.info(`[catchup] 检测到网关状态恢复 (${prevObState} -> connected)，12 秒后自动补漏`);
      scheduleCatchup("state-transition", 12_000);
    }
    prevObState = cur;
  }, "重连状态监听");

  // Also run once 18s after startup in case NapCat reconnected while Aurabot was restarting
  api.later(18_000, () => {
    prevObState = String(api.core?.onebot?.state || "");
    if (prevObState === "connected") {
      runCatchup({ force: false, dryRun: false, trigger: "boot-check" }).catch(() => {});
    }
  });

  api.onDispose(() => {
    if (scheduledTimer) clearTimeout(scheduledTimer);
    saveState();
  });

  api.route("/catchup/status", () => ({
    ok: true,
    onebotState: String(api.core?.onebot?.state || ""),
    lastRunAt: state.lastRunAt ? new Date(state.lastRunAt).toISOString() : null,
    trackedHandledIds: handledSet.size,
    stats: state.stats,
  }));

  api.route("/catchup/run", async (req) => {
    const q = api.core?.http?.query?.(req) || {};
    const dryRun = q.dry === "1" || q.dry === "true";
    return await runCatchup({ force: true, dryRun, trigger: "http-manual" });
  });
}
