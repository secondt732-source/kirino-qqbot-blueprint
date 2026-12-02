import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AURABOT_PATCHES } from "./patch-aurabot-all.mjs";

const root = new URL("../", import.meta.url);
const rootPath = fileURLToPath(root);
const readme = await readFile(new URL("README.md", root), "utf8");
const modules = [
  ["kirino-chat", /\bkirino-chat v([\d.]+)|核心大脑 v([\d.]+)/g],
  ["kirino-perception", /\bkirino-perception v([\d.]+)|\| `kirino-perception` \| `([\d.]+)`/g],
  ["kirino-ambient", /\bkirino-ambient v([\d.]+)|\| `kirino-ambient` \| `([\d.]+)`/g],
  ["group-daily", /\bgroup-daily v([\d.]+)|杂志级群聊深度日报 v([\d.]+)/g],
  ["meme-wiki", /\| `meme-wiki` \| `([\d.]+)`/g],
  ["memory", /\bmemory v([\d.]+)|\| `memory` \| `([\d.]+)`/g],
];

for (const [id, references] of modules) {
  const directory = new URL("modules/" + id + "/", root);
  const { version } = JSON.parse(await readFile(new URL("module.json", directory), "utf8"));
  const { default: definition } = await import(new URL("index.mjs", directory));
  const mentions = references ? [...readme.matchAll(references)].map((match) => match[1] || match[2]) : [];
  if (definition.version !== version || (references && (!mentions.length || mentions.some((mention) => mention !== version)))) {
    console.error(id + " manifest=" + version + " entry=" + definition.version + " README=" + mentions.join(","));
    process.exitCode = 1;
  } else {
    console.log(id + " " + version + " OK");
  }
}

// Check actual module directory count against README
const moduleEntries = await readdir(join(rootPath, "modules"), { withFileTypes: true });
const moduleCount = moduleEntries.filter((entry) => entry.isDirectory()).length;
const totalMentions = [...readme.matchAll(/(?:全部 |subgraph Core\["|部署全部 )(\d+) 个/g)].map((m) => Number(m[1]));
const restMentions = [...readme.matchAll(/其余 (\d+) 个独立扩展模块/g)].map((m) => Number(m[1]));
const countOk =
  totalMentions.length > 0 &&
  totalMentions.every((n) => n === moduleCount) &&
  restMentions.every((n) => n === moduleCount - 1);
if (!countOk) {
  console.error(`module-count actual=${moduleCount} README=${totalMentions.join(",")} rest=${restMentions.join(",")}`);
  process.exitCode = 1;
} else {
  console.log(`module-count ${moduleCount} OK`);
}

// Check patch-aurabot-all.mjs covers every patch-aurabot-*.mjs script
const scriptEntries = await readdir(join(rootPath, "scripts"));
const diskPatches = scriptEntries
  .filter((f) => f.startsWith("patch-aurabot-") && f.endsWith(".mjs") && f !== "patch-aurabot-all.mjs")
  .sort();
const manifestPatches = AURABOT_PATCHES.map((p) => p.script).sort();
if (JSON.stringify(diskPatches) !== JSON.stringify(manifestPatches)) {
  console.error(`patch-manifest mismatch disk=${diskPatches.join(",")} manifest=${manifestPatches.join(",")}`);
  process.exitCode = 1;
} else {
  console.log(`patch-manifest ${manifestPatches.length} OK`);
}

// Guard against hardcoded /home/ubuntu paths in runtime code & scripts
async function scanForHardcodedHome(dir) {
  const hits = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      hits.push(...await scanForHardcodedHome(full));
    } else if (/\.(?:mjs|js|sh|py)$/.test(entry.name)) {
      const content = await readFile(full, "utf8");
      if (content.includes("/home/ubuntu") && !full.endsWith("scripts/check-versions.mjs")) {
        hits.push(full.slice(rootPath.length));
      }
    }
  }
  return hits;
}

const hardcodedHits = [
  ...await scanForHardcodedHome(join(rootPath, "modules")),
  ...await scanForHardcodedHome(join(rootPath, "local")),
  ...await scanForHardcodedHome(join(rootPath, "scripts")),
];
if (hardcodedHits.length) {
  console.error("hardcoded /home/ubuntu found in: " + hardcodedHits.join(", "));
  process.exitCode = 1;
} else {
  console.log("hardcoded-paths 0 OK");
}
