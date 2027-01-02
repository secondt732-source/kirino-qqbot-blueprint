// Only the hosted channel retains opaque, server-issued receipts across a tab refresh.
// BYOK text and the provider address never enter sessionStorage.
const STORAGE_KEY = "kirino_talk_receipts";
const LIMIT = 6;

type ByokTurn = { id: string; user: string; assistant: string };

function newThread() {
  return {
    hosted: [] as string[],
    byok: [] as ByokTurn[],
    endpoint: "",
    pending: Promise.resolve(),
  };
}

let current = newThread();
try {
  const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || "[]");
  if (Array.isArray(saved)) current.hosted = saved.filter((id) => typeof id === "string").slice(-LIMIT);
} catch {} // unavailable outside the browser or if storage is disabled

export function chatThread() {
  return current;
}

export function resetChatThread() {
  current = newThread();
  try { sessionStorage.removeItem(STORAGE_KEY); } catch {}
}

export function rememberHosted(thread: typeof current, id: string | null) {
  if (thread !== current || !id) return;
  thread.hosted = [...thread.hosted, id].slice(-LIMIT);
  try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(thread.hosted)); } catch {}
}

export function rememberByok(thread: typeof current, endpoint: string, turn: ByokTurn) {
  if (thread !== current || thread.endpoint !== endpoint || !turn.id) return;
  thread.byok = [...thread.byok, turn].slice(-LIMIT);
}
