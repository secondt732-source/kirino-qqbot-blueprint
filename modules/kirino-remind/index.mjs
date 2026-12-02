// 桐乃傲娇闹钟与自然语言约定提醒 v1.0.0
// - 仅占用 1 个 LLM 工具 (manage_reminder)，支持相对时间 (inMinutes) + 绝对北京时间 (HH:MM / YYYY-MM-DD HH:MM) + 每日循环
// - 群聊到点 @本人 傲娇催促；哥哥私聊到点自动附带 MiniMax speech-2.8-hd 傲娇日语语音！

import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const DSH_HOME = process.env.DSH_HOME || join(homedir(), ".dsh");
const AURABOT_DIR = process.env.AURABOT_DATA_DIR || join(DSH_HOME, "plugins-data", "aurabot");
const LOCAL_TTS_PATH = join(AURABOT_DIR, "local", "tts.mjs");
const SF_CFG_PATH = join(AURABOT_DIR, "local", "siliconflow-tts.json");
const TMP_VOICE_DIR = "/tmp/kirino-remind-voice";
const MAX_ACTIVE_PER_USER = 8;

mkdirSync(TMP_VOICE_DIR, { recursive: true });

function fmtBj(ts) {
  const d = new Date(ts + 8 * 3600_000);
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${mi}`;
}

function parseDueAt({ inMinutes, at }) {
  const now = Date.now();
  if (Number.isFinite(Number(inMinutes)) && Number(inMinutes) > 0) {
    return now + Math.round(Number(inMinutes) * 60_000);
  }
  const s = String(at || "").trim();
  if (!s) return 0;

  // Format 1: YYYY-MM-DD HH:MM (Beijing UTC+8)
  const fullM = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[\sT]+(\d{1,2}):(\d{1,2})$/);
  if (fullM) {
    const [, y, mo, da, h, mi] = fullM.map(Number);
    return Date.UTC(y, mo - 1, da, h - 8, mi, 0);
  }
  // Format 2: HH:MM (today Beijing time; if already passed, tomorrow!)
  const hmM = s.match(/^(\d{1,2}):(\d{1,2})$/);
  if (hmM) {
    const h = Number(hmM[1]);
    const mi = Number(hmM[2]);
    const bjNow = new Date(now + 8 * 3600_000);
    let target = Date.UTC(bjNow.getUTCFullYear(), bjNow.getUTCMonth(), bjNow.getUTCDate(), h - 8, mi, 0);
    if (target <= now + 15_000) target += 86400_000;
    return target;
  }
  return 0;
}

async function generateKirinoNag(content, isOwner) {
  try {
    if (!existsSync(SF_CFG_PATH)) return null;
    const apiKey = String(JSON.parse(readFileSync(SF_CFG_PATH, "utf8")).apiKey || "").trim();
    if (!apiKey) return null;
    const res = await fetch("https://api.siliconflow.cn/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "Qwen/Qwen3-30B-A3B-Instruct-2507",
        messages: [
          {
            role: "system",
            content: isOwner
              ? "你是高坂桐乃，正在按约定准点提醒哥哥做事。输出严格 JSON：{\"zh\":\"25字内傲娇中文提醒，不用逗号句号改用空格，带1个日式颜文字\",\"ja\":\"[nag] 18字内地道日语桐乃口语催促\"}"
              : "你是高坂桐乃，正在群里按约定准点催群友做事。输出严格 JSON：{\"zh\":\"25字内傲娇中文提醒，不用逗号句号改用空格，带1个日式颜文字\"}",
          },
          { role: "user", content: `提醒事项：${content}` },
        ],
        max_tokens: 140,
        temperature: 0.65,
      }),
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return null;
    const raw = String((await res.json())?.choices?.[0]?.message?.content || "").trim();
    const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
    const m = cleaned.match(/\{[\s\S]*\}/);
    return m ? JSON.parse(m[0]) : null;
  } catch {
    return null;
  }
}

export default {
  id: "kirino-remind",
  name: "桐乃傲娇闹钟与约定提醒",
  version: "1.0.0",
  api: 1,

  setup(api) {
    const file = api.dataDir("reminders.json");
    const lastSenderByChat = new Map();
    let items = [];
    let nextId = 1;
    let ticking = false;

    function load() {
      try {
        if (existsSync(file)) {
          const d = JSON.parse(readFileSync(file, "utf8"));
          items = Array.isArray(d?.items) ? d.items : [];
          nextId = Number(d?.nextId || (items.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1));
        }
      } catch {
        items = [];
      }
    }

    function save() {
      try {
        mkdirSync(dirname(file), { recursive: true });
        const tmp = file + ".tmp";
        writeFileSync(tmp, JSON.stringify({ nextId, items }, null, 2), { mode: 0o600 });
        renameSync(tmp, file);
      } catch {}
    }

    load();

    async function fireReminder(r) {
      const ownerQQ = String(api.config().ownerQQ || "<YOUR_OWNER_QQ>");
      const isOwnerPrivate = r.chatId === `private:${ownerQQ}`;
      const gen = await generateKirinoNag(r.content, isOwnerPrivate);
      const zh = String(gen?.zh || `喂 到点啦！不是说好要「${r.content}」的吗 别磨蹭了笨蛋！ (╬◣д◢)`).trim();

      if (r.chatId.startsWith("group:")) {
        await api.sendSegments(r.chatId, [
          { type: "at", data: { qq: String(r.userId) } },
          { type: "text", data: { text: ` ${zh}` } },
        ], "kirino-remind");
      } else {
        await api.sendText(r.chatId, zh);
        // Brother private chat -> send live MiniMax speech-2.8-hd voice reminder!
        if (isOwnerPrivate && existsSync(LOCAL_TTS_PATH)) {
          const ja = String(gen?.ja || `[nag] ほら、時間だよ！早くしてよバカ！`).trim();
          let wavPath = "";
          try {
            const mod = await import(pathToFileURL(LOCAL_TTS_PATH).href);
            wavPath = await mod.default({ text: ja, outDir: TMP_VOICE_DIR, log: api.log });
            if (wavPath && existsSync(wavPath)) {
              await api.sendVoiceFile(r.chatId, wavPath, "kirino-remind-voice");
            }
          } catch (err) {
            api.log.warn(`[kirino-remind] 语音提醒合成失败(已发文字): ${err.message}`);
          } finally {
            if (wavPath) try { unlinkSync(wavPath); } catch {}
          }
        }
      }
      api.log.info(`[kirino-remind] 已触发提醒 #${r.id} chat=${r.chatId} content=${r.content}`);
    }

    async function tick() {
      const cfg = api.config();
      if (ticking || !cfg.enabled || cfg.dryRun) return;
      const now = Date.now();
      const due = items.filter((r) => r.dueAt <= now);
      if (!due.length) return;
      ticking = true;
      try {
        for (const r of due) {
          // Reschedule or remove BEFORE sending to prevent double-fire
          if (r.repeat === "daily") {
            while (r.dueAt <= now) r.dueAt += 86400_000;
          } else {
            items = items.filter((x) => x.id !== r.id);
          }
          save();
          try {
            await fireReminder(r);
          } catch (err) {
            api.log.warn(`[kirino-remind] 发送失败 #${r.id}: ${err.message}`);
          }
        }
      } finally {
        ticking = false;
      }
    }

    api.every(15_000, tick, "桐乃定时提醒巡检");

    // Direct commands for quick list/cancel + track last sender per chat
    api.on("message", async (msg) => {
      if (!msg || !msg.chatId) return false;
      if (msg.userId) lastSenderByChat.set(String(msg.chatId), String(msg.userId));
      const text = String(msg.text || msg.wakeText || "").replace(/^@\S+\s*/, "").trim();
      if (/^[/／]?(?:我的提醒|提醒列表|查看提醒)$/.test(text)) {
        const mine = items.filter((x) => x.chatId === msg.chatId && String(x.userId) === String(msg.userId));
        if (!mine.length) {
          await api.reply(msg, "你在这边还没让我记过任何提醒呢");
        } else {
          const lines = mine.map((x) => `#${x.id} [${fmtBj(x.dueAt)}${x.repeat === "daily" ? " 每天" : ""}] ${x.content}`);
          await api.reply(msg, "你的约定提醒：\n" + lines.join("\n"));
        }
        return true;
      }
      const cm = text.match(/^[/／]?(?:取消提醒|删除提醒)\s*#?(\d+)$/);
      if (cm) {
        const id = Number(cm[1]);
        const idx = items.findIndex((x) => x.id === id && x.chatId === msg.chatId && (String(x.userId) === String(msg.userId) || api.isOwner(msg.userId)));
        if (idx < 0) {
          await api.reply(msg, `没找到编号 #${id} 的提醒`);
        } else {
          const [removed] = items.splice(idx, 1);
          save();
          await api.reply(msg, `行吧 取消了 #${removed.id}「${removed.content}」 到时候别怪我没叫你！`);
        }
        return true;
      }
      return false;
    });

    // Single clean LLM tool
    api.tool(({ chat }) => {
      if (!chat || chat.kind === "system") return [];
      const chatId = String(chat.chatId || "");
      return [
        api.defineTool({
          name: "manage_reminder",
          description: "为当前群友或哥哥设定、查看或取消定时提醒/闹钟（支持相对分钟如 inMinutes=20，或北京时间 at='22:30' / '2026-11-29 08:00'，以及 repeat='daily' 每日循环）。",
          properties: {
            action: { type: "string", description: "add | list | cancel" },
            content: { type: "string", description: "提醒事项（action=add 时必填）" },
            inMinutes: { type: "number", description: "几分钟后提醒（如 15、0.5），与 at 二选一" },
            at: { type: "string", description: "北京时间绝对时刻（HH:MM 或 YYYY-MM-DD HH:MM），与 inMinutes 二选一" },
            repeat: { type: "string", description: "once(默认) | daily(每天循环)" },
            userId: { type: "string", description: "目标提醒人的 QQ 号（私聊可省略）" },
            id: { type: "number", description: "要取消的提醒编号（action=cancel 时必填）" },
          },
          required: ["action"],
          execute: async ({ action, content = "", inMinutes, at = "", repeat = "once", userId = "", id }) => {
            const act = String(action || "").toLowerCase();
            const uid = String(userId || chat.userId || lastSenderByChat.get(chatId) || api.config().ownerQQ || "");
            if (act === "list") {
              const list = items.filter((x) => x.chatId === chatId);
              if (!list.length) return { ok: true, message: "当前聊天没有待触发的提醒。" };
              return { ok: true, message: list.map((x) => `#${x.id} [${fmtBj(x.dueAt)}${x.repeat === "daily" ? " 每天" : ""}] ${x.content}`).join("\n") };
            }
            if (act === "cancel") {
              const idx = items.findIndex((x) => x.id === Number(id) && x.chatId === chatId);
              if (idx < 0) return { ok: false, message: `未找到编号 #${id} 的提醒` };
              const [rm] = items.splice(idx, 1);
              save();
              return { ok: true, message: `已取消 #${rm.id}「${rm.content}」` };
            }
            if (act === "add") {
              const cleanContent = String(content || "").trim().slice(0, 60);
              if (!cleanContent) return { ok: false, message: "请提供具体提醒事项" };
              const dueAt = parseDueAt({ inMinutes, at });
              if (!dueAt || dueAt < Date.now() + 5_000) return { ok: false, message: "提醒时间无效或已过去，请指定未来时间" };
              if (dueAt > Date.now() + 30 * 86400_000) return { ok: false, message: "提醒时间不能超过 30 天" };
              const activeCount = items.filter((x) => x.chatId === chatId && String(x.userId) === uid).length;
              if (activeCount >= MAX_ACTIVE_PER_USER) return { ok: false, message: `最多同时设 ${MAX_ACTIVE_PER_USER} 个提醒，先取消几个吧` };
              const rec = {
                id: nextId++,
                chatId,
                userId: uid,
                content: cleanContent,
                dueAt,
                repeat: String(repeat).toLowerCase() === "daily" ? "daily" : "once",
                createdAt: Date.now(),
              };
              items.push(rec);
              save();
              return { ok: true, message: `已记下 #${rec.id}：将在北京时间 ${fmtBj(rec.dueAt)}（${rec.repeat === "daily" ? "每天循环" : "单次"}）提醒「${rec.content}」` };
            }
            return { ok: false, message: "action 仅支持 add / list / cancel" };
          },
        }),
      ];
    });

    api.rule(() => [
      "【约定闹钟】对方让你过会儿/某时间提醒某事（如20分钟后叫我关火、明早8点喊我起床）时，立刻调用 manage_reminder 记下，并用桐乃傲娇口吻简短确认（如「行吧 记下了 到点喊你别磨蹭」）。",
    ]);

    api.route("/remind/status", () => ({
      ok: true,
      activeCount: items.length,
      upcoming: items.slice(0, 10).map((x) => ({ id: x.id, chatId: x.chatId, at: fmtBj(x.dueAt), repeat: x.repeat, content: x.content })),
    }));

    api.log.info(`[kirino-remind] loaded v1.0.0 (${items.length} active reminders)`);
  },
};
