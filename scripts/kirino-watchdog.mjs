#!/usr/bin/env node
// Kirino Cloud 24/7 Fake-Online Watchdog (Safe Monitor Edition - runs every 15m via systemd timer)
// - If NapCat container crashed/stopped: automatically starts it.
// - If NapCat is waiting for QR login: NEVER restarts (preserves QR code) and records NEEDS_QR_LOGIN.
// - If WS is up: runs real NTQQ probe (get_stranger_info no_cache:true) to detect zombie fake-online sessions
//   and records status cleanly in /tmp/kirino-watchdog-state.json + journalctl without recklessly wiping login sessions!

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const CFG_PATH = "/home/ubuntu/.dsh/plugins-data/aurabot/config.json";
const STATE_PATH = "/tmp/kirino-watchdog-state.json";

function log(msg) {
  console.log(`[kirino-watchdog] ${new Date().toISOString()} ${msg}`);
}

function saveState(st) {
  try { writeFileSync(STATE_PATH, JSON.stringify(st, null, 2), "utf8"); } catch {}
}

async function probeWs() {
  const cfg = JSON.parse(readFileSync(CFG_PATH, "utf8"));
  const wsUrl = cfg?.snowluma?.wsUrl || "ws://127.0.0.1:16301";
  const token = cfg?.snowluma?.wsToken || "";
  const ownerQQ = Number(cfg?.ownerQQ || 0);
  const fullUrl = token ? `${wsUrl}?access_token=${encodeURIComponent(token)}` : wsUrl;

  return await new Promise((resolve) => {
    let settled = false;
    const finish = (r) => {
      if (settled) return;
      settled = true;
      try { ws.close(); } catch {}
      resolve(r);
    };
    const timer = setTimeout(() => finish({ wsOk: false, upstreamOk: false, reason: "ws timeout (8s)" }), 8000);
    const ws = new WebSocket(fullUrl);
    ws.addEventListener("open", () => {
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
          clearTimeout(timer);
          if (d.status === "ok" && d.retcode === 0 && d.data?.user_id) {
            finish({ wsOk: true, upstreamOk: true, reason: "ok" });
          } else {
            finish({ wsOk: true, upstreamOk: false, reason: `retcode=${d.retcode} ${d.msg || d.wording || ""}` });
          }
        }
      } catch {}
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      finish({ wsOk: false, upstreamOk: false, reason: "ws not listening (likely waiting for QR login)" });
    });
  });
}

async function main() {
  const running = execFileSync("docker", ["inspect", "-f", "{{.State.Running}}", "kirino-napcat"], { encoding: "utf8" }).trim();
  if (running !== "true") {
    log("NapCat container stopped -> starting kirino-napcat");
    execFileSync("docker", ["start", "kirino-napcat"], { stdio: "inherit" });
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
