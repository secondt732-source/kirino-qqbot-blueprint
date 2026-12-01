#!/usr/bin/env node
import { readFileSync, writeFileSync, renameSync, statSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const anchor = "        sentIds.add(String(r.message_id))\n";
const added = `        if (turn?.chatId === chatId && tgt.kind === 'group' && r.message_id != null &&
            String(r.message_id) !== '0' && cfg.ext?.['kirino-chat']?.canonQuoteLimitsEnabled === true) {
          const confirmedText = message.filter((seg) => seg.type === 'text')
            .map((seg) => String(seg.data?.text ?? '')).join(' ')
          if (confirmedText) onActivity?.({
            kind: 'canon/confirmed', chatId, confirmedText, groupTurn: turn.groupTurn,
          })
        }
`;

export function patchCanonDelivery(source, { revert = false } = {}) {
  const [old, next] = [anchor, anchor + added];
  const [from, to] = revert ? [next, old] : [old, next];
  if (source.split(old).length !== 2) throw new Error("未识别到 Aurabot 1.2.1 的 QQ 确认接线");
  const patched = source.includes(next);
  if (patched === !revert) return source;
  return source.replace(from, () => to);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { revert: { type: "boolean" } } });
  const [root] = positionals;
  if (positionals.length !== 1 || JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version !== "1.2.1") {
    throw new Error("用法：node scripts/patch-aurabot-canon-delivery.mjs [--revert] <Aurabot 1.2.1 目录>");
  }
  const file = join(root, "src/chat/hub.js");
  const before = readFileSync(file, "utf8");
  const after = patchCanonDelivery(before, values);
  if (before !== after) {
    const dir = mkdtempSync(join(dirname(file), ".canon-delivery-"));
    try {
      const next = join(dir, "hub.js");
      writeFileSync(next, after, { mode: statSync(file).mode & 0o777 });
      renameSync(next, file);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
