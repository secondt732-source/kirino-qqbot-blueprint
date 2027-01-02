import { randomUUID } from "node:crypto";
import { db } from "./kirinoDb";
import { strictProfileText } from "./kirinoMemory";

type Channel = "chat" | "byok-chat";
type Session = { qq: string; scope: string };

export function issueReceipt(channel: Channel, session: Session) {
  const id = randomUUID();
  return { id, receipt: `${channel}:${session.scope}:${id}` };
}

// Client supplies only opaque receipts. Never promote browser-supplied assistant messages to history.
// Both the authenticated account and the current session/channel must match, in database order.
export function confirmedHistory(session: Session, channel: Channel, ids: unknown, now = Date.now()) {
  const history: Array<{ id: string; user: string; assistant: string }> = [];
  if (!Array.isArray(ids)) return history;
  const prefix = `${channel}:${session.scope}:`;
  const keys = ids.slice(-6)
    .filter((id) => typeof id === "string" && /^[a-f0-9-]{36}$/.test(id))
    .map((id) => prefix + id);
  if (!keys.length) return history;

  const rows = db.prepare(`
    SELECT receipt, user_text, assistant_text FROM kirino_chat_turns
    WHERE qq = ? AND receipt IN (${keys.map(() => "?").join(",")})
      AND created_at BETWEEN ? AND ?
    ORDER BY id ASC
  `).all(session.qq, ...keys, now - 10 * 60_000, now);
  for (const row of rows) {
    const user = strictProfileText(row.user_text, 240);
    const assistant = strictProfileText(row.assistant_text, 400);
    // A gap in the actual conversation can change the meaning of a follow-up.
    if (!user || !assistant) history.length = 0;
    else history.push({ id: row.receipt.slice(prefix.length), user, assistant });
  }
  return history;
}
