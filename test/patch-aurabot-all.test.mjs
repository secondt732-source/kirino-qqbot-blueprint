import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AURABOT_PATCHES,
  SUPPORTED_HOST_VERSION,
  applyAllPatches,
  revertAllPatches,
  verifyHostVersion,
} from "../scripts/patch-aurabot-all.mjs";

const scriptsDir = fileURLToPath(new URL("../scripts/", import.meta.url));

function makeHostDir(version = SUPPORTED_HOST_VERSION) {
  const dir = mkdtempSync(join(tmpdir(), "aurabot-patch-all-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "aurabot", version }), "utf8");
  return dir;
}

test("manifest covers every patch-aurabot-*.mjs script without gaps or duplicates", () => {
  const diskScripts = readdirSync(scriptsDir)
    .filter((f) => f.startsWith("patch-aurabot-") && f.endsWith(".mjs") && f !== "patch-aurabot-all.mjs")
    .sort();
  const manifestScripts = AURABOT_PATCHES.map((p) => p.script).sort();
  assert.deepEqual(manifestScripts, diskScripts);
  assert.equal(new Set(AURABOT_PATCHES.map((p) => p.id)).size, AURABOT_PATCHES.length);
});

test("verifyHostVersion rejects unsupported Aurabot versions", () => {
  const good = makeHostDir("1.2.1");
  const bad = makeHostDir("1.3.0");
  try {
    assert.equal(verifyHostVersion(good), "1.2.1");
    assert.throws(() => verifyHostVersion(bad), /Unsupported Aurabot version/);
  } finally {
    rmSync(good, { recursive: true, force: true });
    rmSync(bad, { recursive: true, force: true });
  }
});

test("applyAllPatches runs in canonical order and rolls back reversible patches on failure", () => {
  const host = makeHostDir();
  const calls = [];
  try {
    assert.throws(() => {
      applyAllPatches(host, {
        runner(scriptPath, args) {
          const name = scriptPath.split("/").at(-1);
          calls.push([name, ...args]);
          if (name === "patch-aurabot-time-windows.mjs" && !args.includes("--revert")) {
            throw new Error("simulated anchor mismatch");
          }
        },
      });
    }, (err) => {
      assert.equal(err.failedPatch, "time-windows");
      assert.deepEqual(err.rolledBack, ["quiet", "chat-effort"]);
      assert.deepEqual(err.rollbackErrors, []);
      return true;
    });
    assert.deepEqual(
      calls.map(([name, arg0]) => (arg0 === "--revert" ? `revert:${name}` : `apply:${name}`)),
      [
        "apply:patch-aurabot-chat-effort.mjs",
        "apply:patch-aurabot-typing.mjs",
        "apply:patch-aurabot-quiet.mjs",
        "apply:patch-aurabot-time-windows.mjs",
        "revert:patch-aurabot-quiet.mjs",
        "revert:patch-aurabot-chat-effort.mjs",
      ]
    );
  } finally {
    rmSync(host, { recursive: true, force: true });
  }
});

test("revertAllPatches runs in reverse order and flags non-reversible typing patch", () => {
  const host = makeHostDir();
  const calls = [];
  try {
    const result = revertAllPatches(host, {
      runner(scriptPath, args) {
        calls.push([scriptPath.split("/").at(-1), args[0]]);
      },
    });
    assert.equal(result.ok, true);
    assert.deepEqual(result.manualBackupRequired, ["typing"]);
    assert.equal(result.reverted[0], "reply-targeting");
    assert.equal(result.reverted.at(-1), "chat-effort");
    assert.equal(calls.length, AURABOT_PATCHES.length - 1);
  } finally {
    rmSync(host, { recursive: true, force: true });
  }
});
