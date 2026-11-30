#!/usr/bin/env bash
# 桐乃面板 SSH 隧道一键启动、自动保活 & 真假在线探针脚本
# 本地回环端口：SnowLuma WebUI 15099、QQNT noVNC 16081、Aurabot 16190

set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

SSH_CONF="${SSH_CONF:-$HOME/.ssh/your_bot_cloud.conf}"
SSH_HOST="${SSH_HOST:-your-bot-cloud}"
STATE_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/kirino-blueprint"
PID_FILE="$STATE_DIR/tunnel.pid"
LOG_FILE="$STATE_DIR/tunnel.log"

port_open() {
  nc -z 127.0.0.1 "$1" >/dev/null 2>&1
}

ports_open() {
  port_open 15099 && port_open 16081 && port_open 16190
}

daemon_alive() {
  [[ -r "$PID_FILE" ]] || return 1
  local pid
  pid="$(cat "$PID_FILE")"
  [[ "$pid" =~ ^[1-9][0-9]*$ ]] &&
    ps -ww -p "$pid" -o command= | grep -q 'kirino-blueprint-tunnel'
}

stop_tunnel() {
  if daemon_alive; then
    kill "$(cat "$PID_FILE")" 2>/dev/null || true
  fi
  rm -f "$PID_FILE"
}

start_daemon() {
  if [[ ! -r "$SSH_CONF" ]]; then
    echo "无法读取 SSH 配置 $SSH_CONF，请设置 SSH_CONF 和 SSH_HOST。" >&2
    return 1
  fi
  (umask 077; mkdir -p "$STATE_DIR")
  nohup bash -c '
    spid=""
    cleanup() {
      if [[ -n "$spid" ]]; then
        kill "$spid" 2>/dev/null || true
        wait "$spid" 2>/dev/null || true
      fi
      exit 0
    }
    trap cleanup TERM INT
    while true; do
      echo "[$(date "+%H:%M:%S")] 启动 SSH 隧道..."
      ssh -F "$1" \
        -o ControlMaster=no \
        -o BatchMode=yes \
        -o ExitOnForwardFailure=yes \
        -o ServerAliveInterval=20 \
        -o ServerAliveCountMax=3 \
        -o ConnectTimeout=8 \
        -N \
        -L 127.0.0.1:15099:127.0.0.1:15099 \
        -L 127.0.0.1:16081:127.0.0.1:16081 \
        -L 127.0.0.1:16190:127.0.0.1:16190 \
        -- "$2" &
      spid=$!
      wait "$spid" || true
      spid=""
      echo "[$(date "+%H:%M:%S")] 隧道断开，5 秒后自动重连..."
      sleep 5
    done
  ' kirino-blueprint-tunnel "$SSH_CONF" "$SSH_HOST" < /dev/null >> "$LOG_FILE" 2>&1 &
  echo $! > "$PID_FILE"
}

ensure_tunnel() {
  if ! daemon_alive; then
    start_daemon
  fi
  for _ in $(seq 1 20); do
    if ports_open && daemon_alive; then
      echo "TUNNEL_OK"
      return 0
    fi
    sleep 0.5
  done
  echo "TUNNEL_FAIL"
  echo "SSH 隧道日志：$LOG_FILE" >&2
  return 1
}

# 真假在线检测：绕过网页缓存，直连云端 OneBot 实测 get_stranger_info(no_cache:true) + get_friend_list
true_online_probe() {
  ssh -F "$SSH_CONF" -o ControlMaster=no -o BatchMode=yes -o ConnectTimeout=8 -- "$SSH_HOST" '
node --input-type=module - <<'\''JS'\''
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
const base = join(process.env.DSH_HOME || join(homedir(), ".dsh"), "plugins-data/aurabot");
const cfg = JSON.parse(readFileSync(join(base, "config.json"), "utf8"));
const url = new URL(cfg.snowluma?.wsUrl || "ws://127.0.0.1:16301");
const token = cfg.snowluma?.wsToken;
const ownerQQ = Number(cfg.ownerQQ);
if (!Number.isSafeInteger(ownerQQ) || ownerQQ <= 0) throw new Error("Set ownerQQ in Aurabot config.json");
if (token) url.searchParams.set("access_token", token);

const t0 = Date.now();
const res = { wsOk: false, online: false, friends: -1, upstreamOk: false, latencyMs: 0, lastMsgAgeMin: -1, err: "" };

// Also check latest chatlog timestamp age
try {
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const f = join(base, "chatlog", today + ".jsonl");
  const lines = readFileSync(f, "utf8").trim().split("\n").filter(Boolean);
  if (lines.length) {
    const last = JSON.parse(lines[lines.length - 1]);
    if (last.t) res.lastMsgAgeMin = Math.round((Date.now() - last.t) / 60000);
  }
} catch {}

let ws;
try { ws = new WebSocket(url); } catch (e) { res.err = "ws_config_invalid"; console.log(JSON.stringify(res)); process.exit(0); }

let got = 0;
const finish = () => {
  res.latencyMs = Date.now() - t0;
  try { ws.close(); } catch {}
  console.log(JSON.stringify(res));
  process.exit(0);
};

ws.onopen = () => {
  res.wsOk = true;
  ws.send(JSON.stringify({ action: "get_status", params: {}, echo: "st" }));
  ws.send(JSON.stringify({ action: "get_friend_list", params: {}, echo: "fl" }));
  ws.send(JSON.stringify({ action: "get_stranger_info", params: { user_id: ownerQQ, no_cache: true }, echo: "up" }));
};
ws.onerror = () => { res.err = "ws_connect_failed"; finish(); };
ws.onmessage = (ev) => {
  try {
    const d = JSON.parse(ev.data);
    if (d.echo === "st") {
      res.online = Boolean(d.data && d.data.online);
      got++;
    } else if (d.echo === "fl") {
      res.friends = d.status === "ok" && Array.isArray(d.data) ? d.data.length : -1;
      got++;
    } else if (d.echo === "up") {
      res.upstreamOk = d.status === "ok" && Boolean(d.data && (d.data.nickname || d.data.user_id));
      got++;
    }
    if (got >= 3) finish();
  } catch {}
};
setTimeout(() => { if (!res.err) res.err = "upstream_timeout"; finish(); }, 5500);
JS
' 2>/dev/null || echo '{"wsOk":false,"err":"ssh_failed"}'
}

check_status() {
  local tunnel_st="未连接"
  if ports_open && daemon_alive; then
    tunnel_st="已连通（自动保活中）"
  fi
  local aura_st="未响应"
  if port_open 16190 && curl -s -m 3 http://127.0.0.1:16190/aurabot/api/state >/dev/null 2>&1; then
    aura_st="运行中"
  fi

  local probe_json
  probe_json="$(true_online_probe)"
  python3 - "$tunnel_st" "$aura_st" "$probe_json" <<'PY'
import json, sys
tunnel_st, aura_st, raw = sys.argv[1], sys.argv[2], sys.argv[3]
try:
    p = json.loads(raw)
except Exception:
    p = {}

ws_ok = p.get("wsOk", False)
online = p.get("online", False)
friends = p.get("friends", -1)
upstream_ok = p.get("upstreamOk", False)
lat = p.get("latencyMs", 0)
age = p.get("lastMsgAgeMin", -1)
err = p.get("err", "")

if not ws_ok:
    verdict = "🔴 QQ 离线 / 待扫码（OneBot 未连上）"
    code = "OFFLINE"
elif upstream_ok and friends >= 0:
    verdict = f"🟢 QQ 真在线（腾讯上游实测连通 {lat}ms，好友 {friends}）"
    code = "TRUE_ONLINE"
elif online:
    verdict = f"🟠 检测到假掉线！（网页显示在线，但腾讯上游超时/好友列表探测失败）"
    code = "FAKE_ONLINE"
else:
    verdict = f"🔴 QQ 已掉线（{err or '待重新扫码'}）"
    code = "OFFLINE"

age_str = f"{age} 分钟前" if age >= 0 else "今日暂无"
print(f"STATUS_CODE={code}")
print(f"隧道：{tunnel_st}")
print(f"Aurabot：{aura_st}")
print(f"真实状态：{verdict}")
print(f"最近消息：{age_str}")
PY
}

restart_snowluma() {
  ssh -F "$SSH_CONF" -o ControlMaster=no -o BatchMode=yes -o ConnectTimeout=10 -- "$SSH_HOST" "docker restart kirino-snowluma" >/dev/null
  sleep 8
  ensure_tunnel >/dev/null
  echo "SNOWLUMA_RESTARTED"
}

case "${1:-ensure}" in
  ensure) ensure_tunnel ;;
  status) check_status ;;
  status-clean) check_status | sed '/^STATUS_CODE=/d' ;;
  restart-snowluma) restart_snowluma ;;
  stop) stop_tunnel; echo "TUNNEL_STOPPED" ;;
  *) echo "Usage: $0 {ensure|status|status-clean|restart-snowluma|stop}" >&2; exit 2 ;;
esac
