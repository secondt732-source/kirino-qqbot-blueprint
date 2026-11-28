#!/usr/bin/env bash
# 桐乃面板 SSH 隧道一键启动、自动保活 & 真假在线探针脚本
# 转发端口：127.0.0.1:16099 -> NapCat WebUI (6099) | 127.0.0.1:16190 -> Aurabot (16190)

set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

SSH_CONF="$HOME/.ssh/your_bot_cloud.conf"
PID_FILE="/tmp/kirino-tunnel-daemon.pid"
SSH_PID_FILE="/tmp/kirino-tunnel-ssh.pid"
LOG_FILE="/tmp/kirino-tunnel.log"

port_open() {
  nc -z 127.0.0.1 "$1" >/dev/null 2>&1
}

daemon_alive() {
  [[ -f "$PID_FILE" ]] || return 1
  local pid
  pid="$(cat "$PID_FILE" 2>/dev/null || true)"
  [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null
}

stop_tunnel() {
  if [[ -f "$PID_FILE" ]]; then
    local dpid
    dpid="$(cat "$PID_FILE" 2>/dev/null || true)"
    [[ -n "$dpid" ]] && kill "$dpid" 2>/dev/null || true
    rm -f "$PID_FILE"
  fi
  if [[ -f "$SSH_PID_FILE" ]]; then
    local spid
    spid="$(cat "$SSH_PID_FILE" 2>/dev/null || true)"
    [[ -n "$spid" ]] && kill "$spid" 2>/dev/null || true
    rm -f "$SSH_PID_FILE"
  fi
  pkill -f "127\.0\.0\.1:16099:127\.0\.0\.1:6099" 2>/dev/null || true
}

start_daemon() {
  stop_tunnel
  nohup bash -c '
    trap "if [[ -f \"'"$SSH_PID_FILE"'\" ]]; then kill \$(cat \"'"$SSH_PID_FILE"'\") 2>/dev/null || true; fi; rm -f \"'"$PID_FILE"'\" \"'"$SSH_PID_FILE"'\"; exit 0" TERM INT
    while true; do
      echo "[$(date "+%H:%M:%S")] 启动 SSH 隧道..." >> "'"$LOG_FILE"'"
      ssh -F "'"$SSH_CONF"'" \
        -o ControlMaster=no \
        -o ExitOnForwardFailure=yes \
        -o ServerAliveInterval=20 \
        -o ServerAliveCountMax=3 \
        -o ConnectTimeout=8 \
        -N \
        -L 127.0.0.1:16099:127.0.0.1:6099 \
        -L 127.0.0.1:16190:127.0.0.1:16190 \
        <YOUR_SSH_HOST_ALIAS> >> "'"$LOG_FILE"'" 2>&1 &
      spid=$!
      echo "$spid" > "'"$SSH_PID_FILE"'"
      wait "$spid" || true
      echo "[$(date "+%H:%M:%S")] 隧道断开，5秒后自动重连..." >> "'"$LOG_FILE"'"
      sleep 5
    done
  ' >/dev/null 2>&1 &
  echo $! > "$PID_FILE"
}

ensure_tunnel() {
  if ! (port_open 16099 && port_open 16190 && daemon_alive); then
    start_daemon
  fi
  for _ in $(seq 1 20); do
    if port_open 16099 && port_open 16190; then
      echo "TUNNEL_OK"
      return 0
    fi
    sleep 0.5
  done
  echo "TUNNEL_FAIL"
  return 1
}

# 真假在线检测：绕过网页缓存，直连云端 OneBot 实测 get_stranger_info(no_cache:true) + get_friend_list
true_online_probe() {
  ssh -F "$SSH_CONF" -o ControlMaster=no -o ConnectTimeout=8 <YOUR_SSH_HOST_ALIAS> '
node --input-type=module - <<'\''JS'\''
import { readFileSync } from "node:fs";
const cfg = JSON.parse(readFileSync("/home/ubuntu/.dsh/plugins-data/aurabot/config.json", "utf8"));
const wsUrl = (cfg.snowluma && cfg.snowluma.wsUrl) || "ws://127.0.0.1:16301";
const token = (cfg.snowluma && cfg.snowluma.wsToken) || "";
const ownerQQ = Number(cfg.ownerQQ || <YOUR_OWNER_QQ>);
const url = token ? `${wsUrl}?access_token=${encodeURIComponent(token)}` : wsUrl;

const t0 = Date.now();
const res = { wsOk: false, online: false, friends: -1, upstreamOk: false, latencyMs: 0, lastMsgAgeMin: -1, err: "" };

// Also check latest chatlog timestamp age
try {
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const f = `/home/ubuntu/.dsh/plugins-data/aurabot/chatlog/${today}.jsonl`;
  const lines = readFileSync(f, "utf8").trim().split("\n").filter(Boolean);
  if (lines.length) {
    const last = JSON.parse(lines[lines.length - 1]);
    if (last.t) res.lastMsgAgeMin = Math.round((Date.now() - last.t) / 60000);
  }
} catch {}

let ws;
try { ws = new WebSocket(url); } catch (e) { res.err = e.message; console.log(JSON.stringify(res)); process.exit(0); }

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
      res.friends = Array.isArray(d.data) ? d.data.length : 0;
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
  if port_open 16099 && port_open 16190; then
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
elif upstream_ok and friends > 0:
    verdict = f"🟢 QQ 真在线（腾讯上游实测连通 {lat}ms，好友 {friends}）"
    code = "TRUE_ONLINE"
elif online and (not upstream_ok or friends == 0):
    verdict = f"🟠 检测到假掉线！（网页显示在线，但腾讯上游超时/好友={friends}）"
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

restart_napcat() {
  ssh -F "$SSH_CONF" -o ControlMaster=no -o ConnectTimeout=10 <YOUR_SSH_HOST_ALIAS> "docker restart kirino-napcat" >/dev/null 2>&1
  sleep 8
  ensure_tunnel >/dev/null
  echo "NAPCAT_RESTARTED"
}

case "${1:-ensure}" in
  ensure) ensure_tunnel ;;
  status) check_status ;;
  status-clean) check_status | grep -v '^STATUS_CODE=' || true ;;
  restart-napcat) restart_napcat ;;
  stop) stop_tunnel; echo "TUNNEL_STOPPED" ;;
  *) echo "Usage: $0 {ensure|status|status-clean|restart-napcat|stop}" >&2; exit 2 ;;
esac
