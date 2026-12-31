/**
 * BYOK 安全护栏：严禁云端接口接收或存储任何用户 API Key 或桌面截图原图。
 */

const FORBIDDEN_KEYS = new Set([
  "apikey",
  "api_key",
  "key",
  "token",
  "accesstoken",
  "access_token",
  "authorization",
  "secret",
  "image",
  "images",
  "imageurl",
  "image_url",
  "imagedata",
  "image_data",
  "screenshot",
  "screen",
  "base64",
  "dataurl",
  "data_url",
]);

const SECRET_VALUE_RE =
  /\bsk-[A-Za-z0-9_-]{14,}\b|\bAIza[0-9A-Za-z_-]{30,}\b|\bgsk_[A-Za-z0-9]{20,}\b|\bxai-[A-Za-z0-9_-]{20,}\b|\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bAKIA[0-9A-Z]{16}\b|data:image\/[a-zA-Z0-9.+-]+;base64,/i;
const RAW_BASE64_BLOB_RE = /(?:^|[\s"'=:])[A-Za-z0-9+/]{160,}={0,2}(?:$|[\s"'])/;

export function findForbiddenByokField(body: unknown, depth = 0): string | null {
  if (!body || typeof body !== "object") return null;
  if (depth > 4) return "forbidden_depth";
  if (Array.isArray(body)) {
    for (const item of body) {
      const hit = findForbiddenByokField(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
    const lk = k.toLowerCase().replace(/[^a-z0-9_]/g, "");
    if (FORBIDDEN_KEYS.has(lk)) return `forbidden_field:${k}`;
    if (typeof v === "string" && (SECRET_VALUE_RE.test(v) || RAW_BASE64_BLOB_RE.test(v))) {
      return `forbidden_value:${k}`;
    }
    if (v && typeof v === "object") {
      const hit = findForbiddenByokField(v, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}
