// 桐乃私聊真实「对方正在输入…」状态（克制防风控版：单次触发不轮询，群聊不发额外已读包）
import { gatewayExtensionsEnabled } from "./runtime.mjs";
export function registerTypingPresence(api) {
  const stats = { typingSent: 0, markedRead: 0, errors: 0 };

  api.on("message", (msg) => {
    if (!msg || msg.kind !== "private" || !msg.userId) return false;
    const cfg = api.config();
    if (!cfg.enabled || cfg.dryRun || !gatewayExtensionsEnabled(api)) return false;
    const uid = Number(msg.userId);

    // 输入状态由宿主发送，这里仅保留私聊已读回执。
    api.onebot("mark_msg_as_read", { user_id: uid }, { timeoutMs: 3000 })
      .then(() => { stats.markedRead++; })
      .catch(() => { stats.errors++; });

    return false;
  });

  api.route("/typing/status", () => ({ ok: true, mode: gatewayExtensionsEnabled(api) ? "host-single-shot" : "standard-only", ...stats }));
}
