// 高坂桐乃高保真双路由生图引擎 v1.1.0
// - 桐乃自拍 / 本人出镜：自动挂载官方 TV 动画设定参考图（R01–R05 / F02–F10 / P01）+ 基准外观锚点，走硅基流动 Qwen/Qwen-Image-Edit-2509 多图角色一致性生成
// - 参考图改画：走 Qwen/Qwen-Image-Edit-2509
// - 普通文生图：走 OpenMOSS-Team/MOSS-Image（自动吸附至官方白名单尺寸，防 400 / 超时自动降级 Qwen/Qwen-Image -> Tongyi-MAI/Z-Image-Turbo）

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const supportsImage = true;

const DSH_HOME = process.env.DSH_HOME || join(homedir(), ".dsh");
const AURABOT_DIR = process.env.AURABOT_DATA_DIR || join(DSH_HOME, "plugins-data", "aurabot");
const CFG_FILE = join(AURABOT_DIR, "config.json");
const REF_DIR = join(AURABOT_DIR, "local", "kirino-ref");
const WALLET_LEDGER = join(AURABOT_DIR, "modules-data", "api-wallet", "ledger.jsonl");
function recordImgSpend(model) {
  try {
    mkdirSync(join(AURABOT_DIR, "modules-data", "api-wallet"), { recursive: true });
    const m = String(model || "");
    const estCny = m.includes("Edit") ? 0.12 : m.includes("Turbo") ? 0.02 : 0.08;
    const ts = Date.now();
    const date = new Date(ts + 8 * 3600_000).toISOString().slice(0, 10);
    appendFileSync(WALLET_LEDGER, JSON.stringify({ ts, date, provider: "siliconflow", kind: "image", model: m, units: 1, estCny }) + "\n");
  } catch {}
}

const KIRINO_SELF_RE =
  /高坂桐乃|桐乃|kirino|kousaka|自拍|对镜拍|照镜子|近照|日常照|穿搭照|美照|本人照|我的照片|拍张照|发张照|selfie/i;
const MIRROR_SELFIE_RE = /镜子|对镜|全身镜|试衣间|mirror\s*selfie|in\s+the\s+mirror/i;

const MOSS_WHITELIST = [
  [1024, 1024],
  [832, 1216],
  [1216, 832],
  [896, 1152],
  [1152, 896],
  [768, 1344],
  [1344, 768],
  [1568, 672],
];

export function snapMossSize(size) {
  const m = /^(\d+)\s*[x×*]\s*(\d+)$/i.exec(String(size || ""));
  if (!m) return "1024x1024";
  const w = Number(m[1]);
  const h = Number(m[2]);
  if (!w || !h) return "1024x1024";
  const ratio = w / h;
  let best = MOSS_WHITELIST[0];
  let bestDiff = Infinity;
  for (const cand of MOSS_WHITELIST) {
    const diff = Math.abs(cand[0] / cand[1] - ratio);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = cand;
    }
  }
  return `${best[0]}x${best[1]}`;
}

const OUTFIT_RULES = [
  {
    name: "school_uniform",
    re: /校服|水手服|制服|放学|学校|教室|田径部|社团|上学|sailor|uniform/i,
    ref: "01_角色与设定/R02_校服正侧背与表情.jpg",
    hint: "Wearing the exact school sailor uniform from image 2: white short-sleeve sailor blouse with blue-gray collar and white trim, pale lilac-pink ribbon tie, blue-gray pleated skirt.",
  },
  {
    name: "kimono",
    re: /和服|浴衣|新年|初诣|祭典|烟火大会|kimono|yukata/i,
    ref: "03_宣传图/P01_第一季官网新年和服壁纸.jpg",
    hint: "Wearing a festive Japanese turquoise-green floral kimono inspired by image 2.",
  },
  {
    name: "summer_jacket",
    re: /白外套|夏装|短裤|凉鞋|海边|沙滩|夏天|盛夏|summer/i,
    ref: "01_角色与设定/R05_白外套夏装三视图.jpg",
    hint: "Wearing the summer outfit from image 2: short white jacket over a blue-and-white striped top and blue shorts.",
  },
  {
    name: "winter_coat",
    re: /冬装|外套|大衣|围巾|毛领|羽绒|初冬|深秋|雪|寒风|原宿|涩谷|秋叶原|街头|外景|逛街|winter|coat|scarf|harajuku/i,
    ref: "02_正片剧照/F09_第2季第12话_冬装回头.jpg",
    hint: "Wearing the stylish light-blue winter coat with fluffy white fur collar from image 2, paired with a cozy winter scarf or chic autumn-winter layers.",
  },
  {
    name: "s2_casual",
    re: /浅黄|连体|黄裙|便服|居家|在家|房间|卧室|睡衣|针织|毛衣|开衫|hoodie|room|bedroom/i,
    ref: null,
    hint: "Wearing stylish modern Japanese teen casual fashion matching the prompt (or the light-yellow ruffled outfit from image 1 when unspecified).",
  },
];

const EXPR_RULES = [
  { name: "angry", re: /生气|发火|炸毛|鼓嘴|瞪|凶|气鼓鼓|不爽|angry|glare|pout/i, ref: "02_正片剧照/F06_第2季第04话_发火.jpg" },
  { name: "blush", re: /害羞|脸红|傲娇|不好意思|扭捏|慌张|惊讶|blush|shy|flustered/i, ref: "02_正片剧照/F03_第1季第07话_惊讶泛红.jpg" },
  { name: "laugh", re: /大笑|开心|元气|笑眯眯|雀跃|比耶|剪刀手|灿烂|happy|laugh|peace/i, ref: "02_正片剧照/F05_第2季第02话_雀跃闭眼.jpg" },
  { name: "serious", re: /认真|较劲|盯|严肃|自信|得意|smirk|confident/i, ref: "02_正片剧照/F07_第2季第05话_较劲凝视.jpg" },
];

const KIRINO_TV_ANCHOR =
  "2010s Japanese TV anime cel-shaded screenshot style (Oreimo TV anime by Hiroyuki Oda, crisp clean dark outlines, flat colors and restrained cel shading, NO text, NO pink dotted background, NO character sheet layout, single full-bleed anime frame). " +
  "The exact girl from image 1 (Kirino Kousaka): fashionable slender Japanese middle-school girl, very long waist-length straight warm golden-brown hair flowing past her shoulders and chest, side-swept layered bangs, two long face-framing strands, subtly flipped outer ends, two thin pale lilac-pink hair clips overlapping at her left temple (viewer right side), NO headband, large blue-teal eyes, warm fair skin.";

const refCache = new Map();

function loadRefDataUri(relPath) {
  if (!relPath) return null;
  if (refCache.has(relPath)) return refCache.get(relPath);
  const full = join(REF_DIR, relPath);
  if (!existsSync(full)) return null;
  const buf = readFileSync(full);
  const mime = relPath.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
  const uri = `data:${mime};base64,${buf.toString("base64")}`;
  refCache.set(relPath, uri);
  return uri;
}

function getSiliconFlowConfig() {
  const cfg = JSON.parse(readFileSync(CFG_FILE, "utf8"));
  const ig = cfg.imageGen || {};
  const baseUrl = String(ig.baseUrl || "https://api.siliconflow.cn/v1").replace(/\/+$/, "");
  const apiKey = String(ig.apiKey || "").trim();
  if (!apiKey) throw new Error("未配置生图 API Key");
  return { baseUrl, apiKey, fallbackModel: ig.model || "Tongyi-MAI/Z-Image-Turbo" };
}

function detectMimeFromBase64(b64) {
  if (b64.startsWith("iVBORw0KGgo")) return "image/png";
  if (b64.startsWith("R0lGOD")) return "image/gif";
  if (b64.startsWith("UklGR")) return "image/webp";
  return "image/jpeg";
}

async function fetchResultBuffer(respJson) {
  const item = (respJson.images || respJson.data || [])[0] || {};
  if (item.b64_json) return Buffer.from(item.b64_json, "base64");
  if (item.url) {
    const imgRes = await fetch(item.url, { signal: AbortSignal.timeout(90_000) });
    if (!imgRes.ok) throw new Error(`下载生成图片失败（HTTP ${imgRes.status}）`);
    return Buffer.from(await imgRes.arrayBuffer());
  }
  throw new Error("生图接口未返回有效图片");
}

async function callSiliconFlow({ baseUrl, apiKey, payload, timeoutMs = 130_000 }) {
  const res = await fetch(`${baseUrl}/images/generations`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = json?.error?.message || json?.message || `HTTP ${res.status}`;
    throw new Error(`${payload.model}: ${msg}`);
  }
  const buf = await fetchResultBuffer(json);
  recordImgSpend(payload.model);
  return buf;
}

function getBeijingMonth() {
  return new Date(Date.now() + 8 * 3600_000).getUTCMonth() + 1;
}

function buildKirinoSelfieRequest(rawPrompt, { mirror = null } = {}) {
  const baseRef = loadRefDataUri("01_角色与设定/R04_第二季官网手机角色图.jpg");
  if (!baseRef) return null;

  const isMirror = typeof mirror === "boolean" ? mirror : MIRROR_SELFIE_RE.test(rawPrompt);
  let outfit = OUTFIT_RULES.find((r) => r.re.test(rawPrompt));
  if (!outfit) {
    const month = getBeijingMonth();
    const isOutdoor = /外面|街|公园|车站|咖啡|店|买|逛|路上|外景|晴|雨|夕阳|黄昏/i.test(rawPrompt);
    if (isOutdoor && (month >= 11 || month <= 2)) {
      outfit = OUTFIT_RULES.find((r) => r.name === "winter_coat");
    } else {
      outfit = OUTFIT_RULES.find((r) => r.name === "s2_casual");
    }
  }
  const expr = EXPR_RULES.find((r) => r.re.test(rawPrompt));

  const image2 = outfit?.ref ? loadRefDataUri(outfit.ref) : null;
  const image3 = expr?.ref ? loadRefDataUri(expr.ref) : null;

  const framing = isMirror
    ? "Casual vertical mirror selfie shot in a stylish mirror, holding her phone naturally while glancing into the mirror reflection."
    : "Direct front-camera selfie POV shot (the camera IS the lens taking her selfie — NO phone, NO smartphone, NO camera object visible anywhere in the picture). Slight high-angle chest-up portrait, looking directly into the lens as if sending a candid selfie to her brother.";

  const prompt = [
    KIRINO_TV_ANCHOR,
    framing,
    outfit?.hint || "",
    `Scene and request details: ${rawPrompt}.`,
    "Completely replace the pink dotted background and remove all Japanese text from the reference image.",
  ]
    .filter(Boolean)
    .join(" ");

  const neg = [
    isMirror ? "" : "smartphone, phone, mobile phone, holding phone, camera",
    "headband, hairband, brown eyes, text, logo, character sheet, multiple views, split screen, 3d render, photorealistic, realistic skin, short hair, missing hair clips, hair clips on wrong side, pink dotted background, deformed hands, extra fingers",
  ]
    .filter(Boolean)
    .join(", ");

  const payload = {
    model: "Qwen/Qwen-Image-Edit-2509",
    prompt,
    negative_prompt: neg,
    image: baseRef,
    ...(image2 ? { image2 } : {}),
    ...(image3 ? { image3 } : {}),
    num_inference_steps: 22,
    cfg: 4.5,
  };

  return {
    payload,
    meta: { outfit: outfit?.name || "default", expr: expr?.name || "auto", mirror: isMirror, refCount: 1 + (image2 ? 1 : 0) + (image3 ? 1 : 0) },
  };
}

export default async function generateImage({ prompt, size, image, forceKirinoSelfie = false, mirror = null, log }) {
  const text = String(prompt || "").trim();
  const { baseUrl, apiKey, fallbackModel } = getSiliconFlowConfig();
  const isKirinoSelf = Boolean(forceKirinoSelfie) || KIRINO_SELF_RE.test(text);

  // 路线 A：传入了外部参考图（img2img 改画）
  if (image) {
    const cleanB64 = String(image).replace(/^data:[^,]+,/, "");
    const userUri = `data:${detectMimeFromBase64(cleanB64)};base64,${cleanB64}`;
    const ref2 = isKirinoSelf ? loadRefDataUri("01_角色与设定/R04_第二季官网手机角色图.jpg") : null;
    const editPrompt = isKirinoSelf
      ? `${KIRINO_TV_ANCHOR.replace("image 1", "image 2")} Edit image 1 according to: ${text}.`
      : text;
    log?.info?.(`[image-v1.1] 改画模式 Qwen-Image-Edit-2509 (kirinoRef=${Boolean(ref2)})`);
    return callSiliconFlow({
      baseUrl,
      apiKey,
      payload: {
        model: "Qwen/Qwen-Image-Edit-2509",
        prompt: editPrompt,
        image: userUri,
        ...(ref2 ? { image2: ref2 } : {}),
        num_inference_steps: 22,
        cfg: 4.5,
      },
    });
  }

  // 路线 B：桐乃自拍 / 本人出镜（官方 TV 设定图多图角色一致性）
  if (isKirinoSelf) {
    const req = buildKirinoSelfieRequest(text, { mirror });
    if (req) {
      try {
        log?.info?.(
          `[image-v1.1] 桐乃自拍 Qwen-Image-Edit-2509 (outfit=${req.meta.outfit}, expr=${req.meta.expr}, refs=${req.meta.refCount}, mirror=${req.meta.mirror})`
        );
        return await callSiliconFlow({ baseUrl, apiKey, payload: req.payload, timeoutMs: 130_000 });
      } catch (err) {
        log?.warn?.(`[image-v1.1] Qwen-Image-Edit-2509 失败，降级文生图: ${err.message}`);
      }
    }
  }

  // 路线 C：非桐乃普通文生图（MOSS-Image 白名单尺寸主力，超时/失败降级 Qwen-Image -> Z-Image-Turbo）
  const rawSize = /^\d+x\d+$/i.test(String(size || "")) ? String(size) : "1024x1024";
  const mossSize = snapMossSize(rawSize);
  const t2iPrompt = isKirinoSelf ? `${KIRINO_TV_ANCHOR} ${text}` : text;
  const candidates = [
    { model: "OpenMOSS-Team/MOSS-Image", extra: { image_size: mossSize }, timeoutMs: 65_000 },
    { model: "Qwen/Qwen-Image", extra: { image_size: mossSize }, timeoutMs: 75_000 },
    { model: fallbackModel || "Tongyi-MAI/Z-Image-Turbo", extra: { image_size: rawSize }, timeoutMs: 60_000 },
  ];
  let lastErr;
  for (const cand of candidates) {
    try {
      log?.info?.(`[image-v1.1] 文生图 ${cand.model} (${cand.extra.image_size})`);
      return await callSiliconFlow({
        baseUrl,
        apiKey,
        payload: { model: cand.model, prompt: t2iPrompt, ...cand.extra },
        timeoutMs: cand.timeoutMs,
      });
    } catch (err) {
      lastErr = err;
      log?.warn?.(`[image-v1.1] ${cand.model} 失败: ${err.message}`);
    }
  }
  throw lastErr || new Error("生图全部渠道失败");
}
