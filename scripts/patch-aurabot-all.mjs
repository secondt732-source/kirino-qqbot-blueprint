#!/usr/bin/env node
// Unified, version-locked patch orchestrator for Aurabot 1.2.1 host patches.
// Usage:
//   node scripts/patch-aurabot-all.mjs --list
//   node scripts/patch-aurabot-all.mjs --apply <aurabot-host-dir>
//   node scripts/patch-aurabot-all.mjs --revert <aurabot-host-dir>

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export const SUPPORTED_HOST_VERSION = "1.2.1";

const DEFAULT_SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));

/**
 * Canonical application order for all Aurabot 1.2.1 host patches.
 * Revert runs in reverse order for all reversible patches.
 */
export const AURABOT_PATCHES = [
  {
    id: "chat-effort",
    script: "patch-aurabot-chat-effort.mjs",
    files: ["src/chat/chat-model.js"],
    reversible: true,
    summary: "P0-1: allow explicit off reasoningEffort for group chats",
  },
  {
    id: "typing",
    script: "patch-aurabot-typing.mjs",
    files: ["src/chat/hub.js"],
    reversible: false,
    summary: "Single-shot typing status (revert via pre-patch backup)",
  },
  {
    id: "quiet",
    script: "patch-aurabot-quiet.mjs",
    files: ["src/chat/hub.js", "src/modules/speakup/index.js"],
    reversible: true,
    summary: "P0-4: group quiet switch & speakup gate",
  },
  {
    id: "time-windows",
    script: "patch-aurabot-time-windows.mjs",
    files: ["src/host.js", "src/chat/hub.js"],
    reversible: true,
    summary: "P0-6: deep-sleep time windows & mention pass-through",
  },
  {
    id: "voice-tail",
    script: "patch-aurabot-voice-tail.mjs",
    files: ["src/host.js", "src/chat/hub.js"],
    reversible: true,
    summary: "P0-7: 400ms silence tail hook for chat voice",
  },
  {
    id: "outbound-mode",
    script: "patch-aurabot-outbound-mode.mjs",
    files: ["src/chat/hub.js", "src/chat/reply.js"],
    reversible: true,
    summary: "P1-8: daily/guide/serious outbound modes & bubble delay",
  },
  {
    id: "group-rhythm",
    script: "patch-aurabot-group-rhythm.mjs",
    files: ["src/chat/hub.js", "src/chat/group-policy.js", "src/features/companion.js"],
    reversible: true,
    summary: "P1-9: adaptive group merge & follow-up rhythm",
  },
  {
    id: "private-reasoning",
    script: "patch-aurabot-private-reasoning.mjs",
    files: ["src/chat/hub.js", "src/host.js"],
    reversible: true,
    summary: "P1-10: private chat medium/high reasoning router",
  },
  {
    id: "group-pacing",
    script: "patch-aurabot-group-pacing.mjs",
    files: ["src/chat/hub.js"],
    reversible: true,
    summary: "P1-11: align owner and member group pacing",
  },
  {
    id: "profile-memory",
    script: "patch-aurabot-profile-memory.mjs",
    files: ["src/modules/memory/index.js", "src/chat/hub.js", "src/features/memory.js"],
    reversible: true,
    summary: "P1-12: unify group profile extraction & privacy gates",
  },
  {
    id: "fidelity-audit",
    script: "patch-aurabot-fidelity-audit.mjs",
    files: ["src/chat/hub.js"],
    reversible: true,
    summary: "P1-13: fidelity daily metrics & outbound audit hook",
  },
  {
    id: "canon-delivery",
    script: "patch-aurabot-canon-delivery.mjs",
    files: ["src/chat/hub.js"],
    reversible: true,
    summary: "P2-03: QQ-confirmed canon quote delivery counter",
  },
  {
    id: "reply-targeting",
    script: "patch-aurabot-reply-targeting.mjs",
    files: ["src/chat/hub.js", "src/chat/group-policy.js"],
    reversible: true,
    summary: "Prevent misattributed auto-quotes on interject/engaged turns, block media-only quote slips, and isolate queued turnState",
  },
  {
    id: "turn-continuity",
    script: "patch-aurabot-turn-continuity.mjs",
    files: ["src/chat/hub.js"],
    reversible: true,
    summary: "Pass multi-speaker single-target continuityConfirmedText and sentCount to hooks.send for stale-followup cancellation",
  },
];

export function verifyHostVersion(hostDir, expected = SUPPORTED_HOST_VERSION) {
  const pkgPath = join(resolve(hostDir), "package.json");
  if (!existsSync(pkgPath)) {
    throw new Error(`Aurabot package.json not found at ${pkgPath}`);
  }
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  if (pkg.version !== expected) {
    throw new Error(`Unsupported Aurabot version: expected ${expected}, got ${pkg.version || "unknown"}`);
  }
  return pkg.version;
}

function defaultRunner(scriptPath, args) {
  execFileSync(process.execPath, [scriptPath, ...args], { stdio: "pipe", encoding: "utf8" });
}

export function applyAllPatches(hostDir, { scriptsDir = DEFAULT_SCRIPTS_DIR, runner = defaultRunner, only = null } = {}) {
  const root = resolve(hostDir);
  verifyHostVersion(root);
  const selected = only ? AURABOT_PATCHES.filter((p) => only.includes(p.id)) : AURABOT_PATCHES;
  const applied = [];

  for (const patch of selected) {
    const scriptPath = join(scriptsDir, patch.script);
    if (!existsSync(scriptPath)) {
      throw new Error(`Missing patch script: ${scriptPath}`);
    }
    try {
      runner(scriptPath, [root]);
      applied.push(patch);
    } catch (error) {
      const rolledBack = [];
      const rollbackErrors = [];
      for (const prev of [...applied].reverse()) {
        if (!prev.reversible) continue;
        try {
          runner(join(scriptsDir, prev.script), ["--revert", root]);
          rolledBack.push(prev.id);
        } catch (rbErr) {
          rollbackErrors.push({ id: prev.id, message: rbErr.message });
        }
      }
      const err = new Error(
        `Patch "${patch.id}" failed (${error.message}). Rolled back: [${rolledBack.join(", ")}]` +
          (rollbackErrors.length ? `; rollback errors: ${JSON.stringify(rollbackErrors)}` : "")
      );
      err.failedPatch = patch.id;
      err.rolledBack = rolledBack;
      err.rollbackErrors = rollbackErrors;
      throw err;
    }
  }
  return { ok: true, hostVersion: SUPPORTED_HOST_VERSION, applied: applied.map((p) => p.id) };
}

export function revertAllPatches(hostDir, { scriptsDir = DEFAULT_SCRIPTS_DIR, runner = defaultRunner, only = null } = {}) {
  const root = resolve(hostDir);
  verifyHostVersion(root);
  const selected = only ? AURABOT_PATCHES.filter((p) => only.includes(p.id)) : AURABOT_PATCHES;
  const reverted = [];
  const manualBackupRequired = [];

  for (const patch of [...selected].reverse()) {
    if (!patch.reversible) {
      manualBackupRequired.push(patch.id);
      continue;
    }
    const scriptPath = join(scriptsDir, patch.script);
    runner(scriptPath, ["--revert", root]);
    reverted.push(patch.id);
  }
  return { ok: true, hostVersion: SUPPORTED_HOST_VERSION, reverted, manualBackupRequired };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values, positionals } = parseArgs({
    options: {
      list: { type: "boolean", default: false },
      apply: { type: "boolean", default: false },
      revert: { type: "boolean", default: false },
    },
    allowPositionals: true,
  });

  if (values.list) {
    console.log(JSON.stringify({ hostVersion: SUPPORTED_HOST_VERSION, count: AURABOT_PATCHES.length, patches: AURABOT_PATCHES }, null, 2));
  } else if ((values.apply && !values.revert) || (values.revert && !values.apply)) {
    const [hostDir] = positionals;
    if (!hostDir) {
      console.error("Usage: node scripts/patch-aurabot-all.mjs [--list | --apply <dir> | --revert <dir>]");
      process.exitCode = 1;
    } else {
      const result = values.apply ? applyAllPatches(hostDir) : revertAllPatches(hostDir);
      console.log(JSON.stringify(result, null, 2));
    }
  } else {
    console.error("Usage: node scripts/patch-aurabot-all.mjs [--list | --apply <dir> | --revert <dir>]");
    process.exitCode = 1;
  }
}
