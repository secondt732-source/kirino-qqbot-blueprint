#!/usr/bin/env node
// Kirino Cloud 24/7 Fake-Online Watchdog (Safe Monitor Edition - runs every 15m via systemd timer)
// - Starts a stopped SnowLuma container.
// - Preserves the QR code if OneBot is unavailable and records NEEDS_QR_LOGIN.
// - If WS is up: runs real NTQQ probe (get_stranger_info no_cache:true) to detect zombie fake-online sessions
//   and records status cleanly in /tmp/kirino-watchdog-state.json + journalctl without recklessly wiping login sessions!

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const CONTAINER = "kirino-snowluma";
const CFG_PATH = join(process.env.DSH_HOME || join(homedir(), ".dsh"), "plugins-data/aurabot/config.json");
const STATE_PATH = "/tmp/kirino-watchdog-state.json";

function log(msg) {
  console.log(`[kirino-watchdog] ${new Date().toISOString()} ${msg}`);
}

function saveState(st) {
  try { writeFileSync(STATE_PATH, JSON.stringify(st, null, 2), "utf8"); } catch {}
}

async function probeWs() {
  const cfg = JSON.parse(readFileSync(CFG_PATH, "utf8"));
  const wsUrl = new URL(cfg?.snowluma?.wsUrl || "ws://127.0.0.1:16301");
  const token = cfg?.snowluma?.wsToken || "";
  const ownerQQ = Number(cfg?.ownerQQ || 0);
  if (!Number.isSafeInteger(ownerQQ) || ownerQQ <= 0) throw new Error("Set ownerQQ in Aurabot config.json");
  if (token) wsUrl.searchParams.set("access_token", token);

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
  const running = execFileSync("docker", ["inspect", "-f", "{{.State.Running}}", CONTAINER], { encoding: "utf8" }).trim();
  if (running !== "true") {
    log(`SnowLuma container stopped -> starting ${CONTAINER}`);
    execFileSync("docker", ["start", CONTAINER], { stdio: "inherit" });
    saveState({ status: "CONTAINER_STARTED", at: Date.now() });
    return;
  }

  let p = await probeWs();
  if (!p.upstreamOk && p.wsOk) {
    log(`First real probe failed (${p.reason}), retrying in 15s...`);
    await new Promise((r) => setTimeout(r, 15_000));
    p = await probeWs();
  }

  if (p.wsOk && p.upstreamOk) {
    saveState({ status: "HEALTHY", at: Date.now() });
    log("HEALTHY (real NTQQ probe OK)");
  } else if (!p.wsOk) {
    saveState({ status: "NEEDS_QR_LOGIN", reason: p.reason, at: Date.now() });
    log(`NEEDS_QR_LOGIN (${p.reason}) - preserving QR, no restart`);
  } else {
    saveState({ status: "FAKE_ONLINE_ALERT", reason: p.reason, at: Date.now() });
    log(`FAKE_ONLINE_ALERT (${p.reason}) - open launcher app to rescan/recover`);
  }
}

main().catch((e) => { log(`fatal: ${e.message}`); process.exit(1); });
