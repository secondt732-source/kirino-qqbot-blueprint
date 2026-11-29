// 桐乃专属自拍模块 v2.0（防「去画」穿帮 + 专属 kirino_take_selfie 工具 + 按需零冗余上下文）
// 1. 注册仅主人可用的 kirino_take_selfie 工具，等待文案用桐乃傲娇拍照口吻，彻底告别「好，我这就去画，画好了发你。」穿帮
// 2. 结构化传参直连 local/image.mjs（强制走官方 TV 动画设定图 + Qwen-Image-Edit-2509 多图角色一致性）
// 3. api.on("prompt") 严格推入 { type: "text", text } 块，普通闲聊与非主人 0 字符开销

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const SELFIE_REQ_RE =
  /自拍|发张照|拍张照|发个照|发照片|来张照|拍一张|发一张.*照|穿搭照|日常照|近照|美照|看看穿搭|看看你(?:穿|现在|今天|在干嘛)|今天.*穿搭|对镜拍|selfie/i;

const IMAGE_SCRIPT = "/home/ubuntu/.dsh/plugins-data/aurabot/local/image.mjs";
const GALLERY_DIR = "/home/ubuntu/.dsh/plugins-data/aurabot/imagegen";

function getBeijingSlot() {
  const d = new Date(Date.now() + 8 * 3600_000);
  const h = d.getUTCHours();
  const dateKey = d.toISOString().slice(0, 10);
  let slot = "late_night";
  if (h >= 2 && h < 6) slot = "deep_sleep";
  else if (h >= 6 && h < 8) slot = "early_morning";
  else if (h >= 8 && h < 12) slot = "morning_class";
  else if (h >= 12 && h < 14) slot = "noon_break";
  else if (h >= 14 && h < 18) slot = "afternoon";
  else if (h >= 18 && h < 20) slot = "evening_home";
  else if (h >= 20 && h < 23) slot = "otaku_prime";
  return { dateKey, slot, hour: h };
}

function getTodaySceneSnippet(api) {
  try {
    const file = api.dataDir("daily-life.json");
    if (!existsSync(file)) return "";
    const plan = JSON.parse(readFileSync(file, "utf8"));
    const { dateKey, slot } = getBeijingSlot();
    const planDate = plan?.date || plan?.dateKey || "";
    if (planDate !== dateKey) return "";
    const s = plan.slots?.[slot];
    const locAct = typeof s === "string" ? s : [s?.place, s?.activity].filter(Boolean).join("·");
    const parts = [plan.outfit ? `穿搭:${plan.outfit}` : "", locAct ? `此刻:${locAct}` : ""].filter(Boolean);
    return parts.join("；").slice(0, 90);
  } catch {
    return "";
  }
}

function saveSelfieToGallery(buf, label) {
  try {
    mkdirSync(GALLERY_DIR, { recursive: true });
    const d = new Date(Date.now() + 8 * 3600_000);
    const stamp = d.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
    const slug = String(label || "kirino-selfie")
      .replace(/[\\/:*?"<>|\s]+/g, "-")
      .slice(0, 28);
    const full = join(GALLERY_DIR, `${stamp}-桐乃自拍-${slug}.png`);
    writeFileSync(full, buf);
    return full;
  } catch {
    return "";
  }
}

export function registerKirinoSelfie(api) {
  const lastSenderByChat = new Map();

  // 1) 记录每个会话的最近发言者 + 按需注入自拍工具引导（严格仅对主人、严格使用 { type: "text", text }）
  api.on("prompt", (content, info) => {
    if (!Array.isArray(content) || !info?.chat) return content;
    const chatId = String(info.chat.chatId || "");
    const cfg = api.config?.() || {};
    const ownerQQ = String(cfg.ownerQQ || "");
    if (!ownerQQ) return content;

    const senderId = String(info?.senderId || (info.chat.kind === "private" ? info.chat.userId : "") || "");
    if (chatId && senderId) lastSenderByChat.set(chatId, senderId);

    const isOwnerPrivate = info.chat.kind === "private" && String(info.chat.userId || "") === ownerQQ;
    const isOwnerSender = senderId === ownerQQ;
    if (!isOwnerPrivate && !isOwnerSender) return content;

    const rawText = content
      .filter((c) => c?.type === "text" && typeof c.text === "string")
      .map((c) =>
        c.text
          .split("\n")
          .filter((l) => !/^\s*【/.test(l))
          .join(" ")
      )
      .join(" ")
      .trim();

    if (!rawText || !SELFIE_REQ_RE.test(rawText)) return content;

    const scene = getTodaySceneSnippet(api);
    const sceneTip = scene ? `可自然贴合今日日程穿搭（${scene}）` : "按当前时段和季节自然搭配服装与背景";
    content.push({
      type: "text",
      text:
        `【桐乃自拍触发】哥哥在要你的自拍/穿搭/近照！务必调用 kirino_take_selfie 工具（严禁调用 qq_draw_image，绝不说「去画」「画好了」）。` +
        `按当前真实状态填好 scene、outfit、expression（${sceneTip}；没说对镜拍时 mirror 填 false）。拍完发出去后用桐乃傲娇口吻补 1 句简短嘴硬吐槽（如「……就这一张，不准乱传」「恶心死了干嘛突然要看」）。`,
    });
    return content;
  });

  // 2) 注册专属自拍工具 kirino_take_selfie（仅主人可触发，桐乃原味等待提示，彻底消除「去画」穿帮）
  api.tool(({ chat }) => {
    if (!chat || chat.kind === "system") return [];
    const cfg = api.config?.() || {};
    const ownerQQ = String(cfg.ownerQQ || "");
    const chatId = String(chat.chatId || "");
    if (chat.kind === "private" && String(chat.userId || "") !== ownerQQ) return [];

    return [
      api.defineTool({
        name: "kirino_take_selfie",
        description:
          "【仅哥哥可用】拍一张高坂桐乃本人的日常自拍/穿搭近照并直接发到当前聊天（使用官方 TV 动画设定参考图锁脸、双粉紫发夹与画风）。凡是哥哥要看自拍、穿搭、近照、在干嘛拍张照时，必须用本工具，不要用 qq_draw_image。",
        properties: {
          scene: {
            type: "string",
            description: "当前所处地点、光线与姿态（如「原宿街头深秋午后阳光」「自己房间柔和台灯下」「放学回家的千叶住宅街夕阳」）",
          },
          outfit: {
            type: "string",
            description: "今天穿的服装（如「浅蓝毛领冬装外套配米色围巾」「白色短袖水手服」「米色针织开衫居家便服」「和服」）",
          },
          expression: {
            type: "string",
            description: "表情与情绪（如「自信略带傲娇轻笑」「微微脸红别扭撇嘴」「元气比耶灿烂笑」「鼓嘴瞪镜头」）",
          },
          mirror: {
            type: "boolean",
            description: "是否对镜全身/半身穿搭拍（只有明确要求对镜拍/全身镜穿搭时才填 true，默认 false 为前置摄像头直拍视角）",
          },
        },
        required: ["scene", "outfit", "expression"],
        slow: "……急什么啊，等我拍一张就是了。",
        execute: async ({ scene = "", outfit = "", expression = "", mirror = false }) => {
          const curOwner = String(api.config?.()?.ownerQQ || ownerQQ);
          const isOwnerPrivate = chat.kind === "private" && String(chat.userId || "") === curOwner;
          const isOwnerGroup = chat.kind === "group" && lastSenderByChat.get(chatId) === curOwner;
          if (!isOwnerPrivate && !isOwnerGroup) {
            return { ok: false, message: "自拍只给哥哥拍，别人要一律用桐乃口吻拒绝。" };
          }

          const startedAt = Date.now();
          const prompt = `高坂桐乃自拍，穿搭：${outfit}，表情：${expression}，场景：${scene}${mirror ? "，对镜拍全身穿搭" : ""}`;
          const mod = await import(pathToFileURL(IMAGE_SCRIPT).href + "?v=" + Date.now());
          const buf = await mod.default({
            prompt,
            size: "896x1152",
            forceKirinoSelfie: true,
            mirror: Boolean(mirror),
            log: api.log,
          });
          if (!Buffer.isBuffer(buf) || !buf.length) {
            return { ok: false, message: "拍照失败，稍后再试一次" };
          }
          await api.sendSegments(
            chatId,
            [{ type: "image", data: { file: "base64://" + buf.toString("base64") } }],
            `[桐乃自拍] ${String(outfit).slice(0, 20)}`
          );
          const saved = saveSelfieToGallery(buf, `${outfit}-${scene}`);
          const sec = ((Date.now() - startedAt) / 1000).toFixed(1);
          api.log.info(`[selfie] 桐乃自拍已发送 (${chatId}, ${Math.round(buf.length / 1024)}KB, ${sec}s${saved ? ", saved" : ""})`);
          return {
            ok: true,
            message: "自拍已经拍好发出去了。用桐乃傲娇口吻随口补一句简短嘴硬吐槽即可（不要描述没看到的细节，严禁提画画、提示词或工具）。",
            bytes: buf.length,
            elapsedMs: Date.now() - startedAt,
          };
        },
      }),
    ];
  });
}
