#!/usr/bin/env node
// Kirino Cloud 24/7 Fake-Online Watchdog (Safe Monitor Edition - runs every 15m via systemd timer)
// - Starts the configured gateway container if it is stopped.
// - Preserves the QR code if OneBot is unavailable and records NEEDS_QR_LOGIN.
// - If WS is up: runs real NTQQ probe (get_stranger_info no_cache:true) to detect zombie fake-online sessions
//   and records status without clearing login data.

import { execFileSync } from "node:child_process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const CFG_PATH = join(process.env.AURABOT_DATA_DIR || join(process.env.DSH_HOME || join(homedir(), ".dsh"), "plugins-data", "aurabot"), "config.json");
const STATE_PATH = process.env.AURABOT_WATCHDOG_STATE || join(tmpdir(), "kirino-watchdog-state.json");

function log(msg) {
  console.log(`[kirino-watchdog] ${new Date().toISOString()} ${msg}`);
}

function saveState(st) {
  const temporary = STATE_PATH + "." + process.pid + ".tmp";
  writeFileSync(temporary, JSON.stringify(st, null, 2), { mode: 0o600 });
  renameSync(temporary, STATE_PATH);
}

export function gatewaySettings(cfg) {
  const container = cfg?.ext?.["kirino-chat"]?.gatewayContainer || "kirino-snowluma";
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(container)) throw new Error("无效的 gatewayContainer");
  const wsUrl = new URL(cfg?.snowluma?.wsUrl || "ws://127.0.0.1:16301");
  const token = cfg?.snowluma?.wsToken || "";
  const ownerQQ = Number(cfg?.ownerQQ || 0);
  if (!Number.isSafeInteger(ownerQQ) || ownerQQ <= 0) throw new Error("Set ownerQQ in Aurabot config.json");
  if (token) wsUrl.searchParams.set("access_token", token);
  return { container, wsUrl, ownerQQ };
}

async function probeWs({ wsUrl, ownerQQ }) {
  return await new Promise((resolve) => {
    const ws = new WebSocket(wsUrl);
    let settled = false;
    let wsOk = false;
    const finish = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      resolve(r);
    };
    const timer = setTimeout(() => finish({ wsOk, upstreamOk: false, reason: "OneBot probe timeout (8s)" }), 8000);
    ws.addEventListener("open", () => {
      wsOk = true;
      ws.send(JSON.stringify({
        action: "get_stranger_info",
        params: { user_id: ownerQQ, no_cache: true },
        echo: "wd_probe_1",
      }));
    });
    ws.addEventListener("message", (ev) => {
      try {
        const d = JSON.parse(String(ev.data || ""));
        if (d.echo === "wd_probe_1") {
          if (d.status === "ok" && d.retcode === 0 && d.data?.user_id) {
            finish({ wsOk: true, upstreamOk: true, reason: "ok" });
          } else {
            finish({ wsOk: true, upstreamOk: false, reason: `retcode=${d.retcode}` });
          }
        }
      } catch {}
    });
    ws.addEventListener("error", () => {
      finish({ wsOk, upstreamOk: false, reason: "OneBot WebSocket error" });
    });
  });
}

async function main() {
  let cfg;
  try { cfg = JSON.parse(readFileSync(CFG_PATH, "utf8")); }
  catch { throw new Error("无法读取 Aurabot config.json"); }
  const settings = gatewaySettings(cfg);
  const { container } = settings;
  if (process.argv.includes("--probe-only")) {
    const result = await probeWs(settings);
    console.log(JSON.stringify({ container, ...result }));
    if (!result.upstreamOk) process.exitCode = 1;
    return;
  }
  const record = (status, reason) => saveState({ status, container, reason, at: Date.now() });
  let running;
  try {
    running = execFileSync("docker", ["inspect", "-f", "{{.State.Running}}", container], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch {
    record("GATEWAY_UNAVAILABLE", "Docker 无法检查所配置的网关容器");
    throw new Error("Docker 无法检查网关 " + container);
  }
  if (running !== "true") {
    log("Gateway stopped -> starting " + container);
    execFileSync("docker", ["start", container], { stdio: "inherit" });
    record("CONTAINER_STARTED");
    return;
  }

  let p = await probeWs(settings);
  if (!p.upstreamOk && p.wsOk) {
    log(`First real probe failed (${p.reason}), retrying in 15s...`);
    await new Promise((r) => setTimeout(r, 15_000));
    p = await probeWs(settings);
  }

  if (p.wsOk && p.upstreamOk) {
    record("HEALTHY");
    log("HEALTHY (real NTQQ probe OK)");
  } else if (!p.wsOk) {
    record("NEEDS_QR_LOGIN", p.reason);
    log(`NEEDS_QR_LOGIN (${p.reason}) - preserving QR, no restart`);
  } else {
    record("FAKE_ONLINE_ALERT", p.reason);
    log(`FAKE_ONLINE_ALERT (${p.reason}) - open launcher app to rescan/recover`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { log("fatal: " + error.message); process.exitCode = 1; });
}
