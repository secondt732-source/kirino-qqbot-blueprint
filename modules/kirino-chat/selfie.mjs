import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { getSlotId } from "./circadian.mjs";
import { localSceneTime } from "./scene-clock.mjs";
import { aurabotPath } from "./runtime.mjs";

const SELFIE_REQ_RE = /自拍|发张照|拍张照|发个照|发照片|来张照|拍一张|发一张.*照|穿搭照|日常照|近照|美照|看看穿搭|看看你(?:穿|现在|今天|在干嘛)|今天.*穿搭|对镜拍|selfie/i;
const DRAFT_ID_RE = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/;

function ownerPrivate(chat, owner, sender) {
  const id = String(owner || "");
  return Boolean(id && chat?.kind === "private" && String(chat.userId) === id && chat.chatId === "private:" + id &&
    (sender === undefined || String(sender) === id));
}

function sceneSnippet(api, at) {
  try {
    const plan = JSON.parse(readFileSync(api.dataDir("daily-life.json"), "utf8"));
    const tz = plan.timeZone === "Asia/Tokyo" ? "Asia/Tokyo" : "Asia/Shanghai";
    const { dateKey, hour } = localSceneTime(at, tz);
    if (plan.date !== dateKey) return "";
    const scene = plan.slots?.[getSlotId(hour)];
    const activity = typeof scene === "string" ? scene : [scene?.place, scene?.activity].filter(Boolean).join("·");
    return [plan.outfit, activity].filter(Boolean).join("，").slice(0, 90);
  } catch {
    return "";
  }
}

async function renderSelfie(api, input) {
  const file = aurabotPath(api, "local", "image.mjs");
  const adapterSha256 = createHash("sha256").update(readFileSync(file)).digest("hex");
  const adapter = await import(pathToFileURL(file).href + "?sha256=" + adapterSha256);
  return { image: await adapter.default({ ...input, log: api.log }), adapterSha256 };
}

export function registerKirinoSelfie(api, { render = renderSelfie, now = Date.now, idForDraft = randomUUID } = {}) {
  const config = () => api.config?.() || {};
  const enabled = () => config().ext?.["kirino-chat"]?.selfieEnabled !== false;
  const dirs = () => ({ drafts: api.dataDir("selfie-review"), gallery: api.dataDir("selfie-gallery") });
  api.on("prompt", (content, info) => {
    if (!enabled() || !Array.isArray(content) || !ownerPrivate(info?.chat, config().ownerQQ, info?.senderId)) return content;
    const rawText = String(info?.queryText || "") || content.filter((item) => item?.type === "text")
      .map((item) => String(item.text || "").split("\n").filter((line) => !/^\s*【/.test(line)).join(" ")).join(" ");
    if (!SELFIE_REQ_RE.test(rawText)) return content;
    const scene = sceneSnippet(api, now());
    return [...content, {
      type: "text",
      text: "【自拍】用 kirino_take_selfie 发 AI 生成预览。只按需要填构图、穿搭和表情。" +
        (scene ? "日程参考：" + scene : ""),
    }];
  });
  api.on("message", async (msg) => {
    const match = String(msg?.wakeText || msg?.text || "").trim().match(/^[/／]自拍\s+收录\s+(\S+)$/u);
    if (!match || !ownerPrivate(msg, config().ownerQQ, msg.userId)) return false;
    const id = match[1];
    if (!DRAFT_ID_RE.test(id)) {
      await api.reply(msg, "用法：/自拍 收录 <预览编号>");
      return true;
    }
    const { drafts, gallery } = dirs();
    const source = join(drafts, id);
    const target = join(gallery, id);
    if (existsSync(target)) {
      await api.reply(msg, "这张已经收录了");
    } else if (!existsSync(join(source, "delivered")) || !existsSync(join(source, "preview.png")) || !existsSync(join(source, "meta.json"))) {
      await api.reply(msg, "没有找到已送达的预览");
    } else {
      mkdirSync(gallery, { recursive: true, mode: 0o700 });
      renameSync(source, target);
      await api.reply(msg, "收录好了");
    }
    return true;
  });
  api.tool(({ chat }) => {
    if (!enabled() || !ownerPrivate(chat, config().ownerQQ)) return [];
    return [api.defineTool({
      name: "kirino_take_selfie",
      description: "生成桐乃自拍预览，附 AI 生成标识，仅发给核验的主人私聊。",
      properties: {
        scene: { type: "string", description: "背景、光线与构图" },
        outfit: { type: "string", description: "服装" },
        expression: { type: "string", description: "表情" },
        mirror: { type: "boolean", description: "明确要求对镜照时开启" },
      },
      required: ["scene", "outfit", "expression"],
      slow: "……急什么啊，等我拍一张就是了。",
      execute: async ({ scene = "", outfit = "", expression = "", mirror = false }) => {
        if (!enabled() || config().dryRun || !ownerPrivate(chat, config().ownerQQ)) return { ok: false, message: "当前会话无法生成自拍" };
        const clip = (value) => String(value || "").trim().slice(0, 80);
        const size = "896x1152";
        const prompt = `高坂桐乃日常自拍，双粉紫发夹，穿搭：${clip(outfit)}，表情：${clip(expression)}，场景：${clip(scene)}${mirror ? "，对镜拍全身穿搭" : ""}`;
        const result = await render(api, { prompt, size, forceKirinoSelfie: true, mirror: Boolean(mirror) });
        if (!Buffer.isBuffer(result?.image) || !result.image.length) return { ok: false, message: "拍照失败，稍后再试一次" };
        if (!enabled() || !ownerPrivate(chat, config().ownerQQ)) return { ok: false, message: "当前会话无法发送自拍" };
        const id = idForDraft();
        if (!DRAFT_ID_RE.test(id)) throw new Error("不合法的预览编号");
        const { drafts } = dirs();
        mkdirSync(drafts, { recursive: true, mode: 0o700 });
        const dir = join(drafts, id);
        mkdirSync(dir, { mode: 0o700 });
        writeFileSync(join(dir, "preview.png"), result.image, { flag: "wx", mode: 0o600 });
        const version = config().ext?.["kirino-chat"]?.selfieReferenceVersion;
        const referenceVersion = typeof version === "string" && /^[\w.-]{1,40}$/.test(version) ? version : null;
        const adapterSha256 = /^[a-f\d]{64}$/.test(result.adapterSha256 || "") ? result.adapterSha256 : null;
        writeFileSync(join(dir, "meta.json"), JSON.stringify({
          id, generatedAt: now(), aiGenerated: true, imageSha256: createHash("sha256").update(result.image).digest("hex"),
          referenceVersion, adapterSha256, size, mirror: Boolean(mirror),
        }) + "\n", { flag: "wx", mode: 0o600 });
        const label = `AI 生成自拍 · /自拍 收录 ${id}`;
        const sent = await api.sendSegments(chat.chatId, [
          { type: "image", data: { file: "base64://" + result.image.toString("base64") } },
          { type: "text", data: { text: label } },
        ], "[AI 生成自拍]");
        if (sent?.message_id == null || String(sent.message_id).startsWith("sim-")) {
          rmSync(dir, { recursive: true, force: true });
          return { ok: false, message: "自拍预览没有确认送达" };
        }
        writeFileSync(join(dir, "delivered"), "", { flag: "wx", mode: 0o600 });
        return { ok: true, message: "已在主人私聊发送 AI 生成预览，确认后可收录。" };
      },
    })];
  });
}
