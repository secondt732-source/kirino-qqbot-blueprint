import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const readme = await readFile(new URL("README.md", root), "utf8");
const modules = [
  ["kirino-chat", /\bkirino-chat v([\d.]+)|核心大脑 v([\d.]+)/g],
  ["group-daily", /\bgroup-daily v([\d.]+)|杂志级群聊深度日报 v([\d.]+)/g],
  ["meme-wiki", /\| `meme-wiki` \| `([\d.]+)`/g],
  ["memory", null],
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
