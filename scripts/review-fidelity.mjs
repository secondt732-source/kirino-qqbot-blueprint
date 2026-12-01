import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const MODES = ["daily", "serious"];

function validate({ day, samples }) {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      new Date(day).toISOString().slice(0, 10) !== day || !Array.isArray(samples)) {
    throw new Error("需要北京时间日期和样本数组");
  }
  const ids = new Set();
  for (const sample of samples) {
    if (!sample || !MODES.includes(sample.mode) || !/^(?=[a-f0-9]*[a-f])[a-f0-9]{16,64}$/.test(sample.id) ||
        ids.has(sample.id) || typeof sample.flagged !== "boolean") throw new Error("样本编号、模式或规则结果异常");
    ids.add(sample.id);
  }
}

export function selectReview(input) {
  validate(input);
  const { day, samples } = input;
  const order = (id) => createHash("sha256").update(day + ":" + id).digest("hex");
  const groups = MODES.map((mode) => samples.filter((row) => row.mode === mode)
    .map(({ id, flagged }) => ({ id, mode, flagged, order: order(id) }))
    .sort((a, b) => a.order.localeCompare(b.order)));
  const selected = [...groups[0].slice(0, 10), ...groups[1].slice(0, 10)];
  for (const group of groups) selected.push(...group.slice(10, 10 + 20 - selected.length));
  return { day, eligible: Object.fromEntries(MODES.map((mode, i) => [mode, groups[i].length])),
    samples: selected.map(({ id, mode, flagged }) => ({ id, mode, flagged })) };
}

export function summarizeReview(input) {
  validate(input);
  const { day, samples } = input;
  if (samples.length > 20 || samples.some((sample) => typeof sample.damaged !== "boolean" || typeof sample.inCharacter !== "boolean")) {
    throw new Error("每天最多 20 条，每条需要语义与语气判断");
  }
  const modes = Object.fromEntries(MODES.map((mode) => [mode,
    { reviewed: 0, inCharacter: 0, damaged: 0, flagged: 0, falsePositives: 0, missed: 0 }]));
  for (const { mode, flagged, damaged, inCharacter } of samples) {
    const row = modes[mode];
    row.reviewed++;
    row.inCharacter += Number(inCharacter);
    row.damaged += Number(damaged);
    row.flagged += Number(flagged);
    row.falsePositives += Number(flagged && !damaged);
    row.missed += Number(!flagged && damaged);
  }
  return { day, reviewed: samples.length, modes };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [operation, filename] = process.argv.slice(2);
  if (!filename || !["sample", "report"].includes(operation)) {
    console.error("用法：node scripts/review-fidelity.mjs sample|report INPUT.json");
    process.exitCode = 1;
  } else {
    try {
      const input = JSON.parse(readFileSync(filename, "utf8"));
      console.log(JSON.stringify(operation === "sample" ? selectReview(input) : summarizeReview(input), null, 2));
    } catch {
      console.error("复核输入无效，请检查格式");
      process.exitCode = 1;
    }
  }
}
