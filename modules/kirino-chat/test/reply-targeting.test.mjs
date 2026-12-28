import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { isMediaOnlyMessage, registerRhythm } from "../behavior.mjs";
import { patchReplyTargetingFile } from "../../../scripts/patch-aurabot-reply-targeting.mjs";

const T = Date.parse("2026-12-28T18:14:27+08:00");
const CHAT = "group:101", ALICE = "201", BOB = "202", CAROL = "203";

function makeRhythm(t) {
  const dir = mkdtempSync(join(tmpdir(), "kirino-reply-targeting-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let now = T;
  const hooks = new Map();
  const api = {
    config: () => ({ allow: { groups: ["101"] }, ext: { "kirino-chat": {} } }),
    dataDir: () => join(dir, "modules-data", "kirino-chat"),
    ask: async () => "否",
    route() {},
    log: { debug() {} },
    on: (name, fn) => hooks.set(name, fn),
  };
  registerRhythm(api, () => now);
  return {
    decide: (msg, { explicit = false, baseMode = "interject", history = [] } = {}) =>
      hooks.get("group/decide")(
        { reply: true, mode: baseMode, reason: "话题相关，插一句" },
        {
          msg: { chatId: CHAT, userId: CAROL, messageId: "50", ...msg },
          explicit,
          now,
          capped: false,
          history,
          timeWindowsHour: 18,
          policy: { wakeWords: [], interjectChance: 0.2, engagedMax: 10 },
        }
      ),
  };
}

const SAMPLE_POLICY = `
export function pickDirectRequester(fresh) {
  const direct = fresh.filter((x) => x.direct && x.uid && x.mid && String(x.mid) !== '0')
  if (new Set(direct.map((x) => String(x.uid))).size !== 1) return null
  const target = direct.at(-1)
  return { mid: String(target.mid), uid: String(target.uid) }
}
/** 只有近期多人发言时允许引用，且自动引用只在目标唯一时发生。 */
export function groupQuotePlan(fresh, triggers, cfg) {
  const configured = cfg?.ext?.['kirino-chat']?.groupQuoteWindowSec
  const window = Number.isFinite(configured) ? Math.max(5, Math.min(120, configured)) * 1000 : 30_000
  const latest = Math.max(0, ...fresh.map((row) => Number(row.t) || 0))
  const recent = fresh.filter((row) => row.uid && Number.isFinite(row.t) && latest - row.t <= window)
  const speakers = new Set(recent.map((row) => String(row.uid)))
  if (speakers.size <= 1) return { allowed: false, target: null }
  const direct = recent.filter((row) => row.direct && row.mid && String(row.mid) !== '0')
  if (direct.length) return { allowed: true, target: pickDirectRequester(direct) }
  const candidates = triggers.filter((row) => row.mid && String(row.mid) !== '0' && speakers.has(String(row.uid)) && latest - row.t <= window)
  const target = new Set(candidates.map((row) => String(row.uid))).size === 1 ? candidates.at(-1) : null
  return { allowed: true, target: target && { mid: String(target.mid), uid: String(target.uid) } }
}
`;

const SAMPLE_HUB = `import { decideGroupReply, engagedHint, groupMergePlan, groupQuotePlan, groupRhythmEnabled, pickAutoReply, pickDirectRequester, policyFor, sameNameNote, topicRelevance } from './group-policy.js'
function deliverPart(items, refs, explicit, firstSendable, opts, log, chatId) {
  const out = []
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
        const selected = it.replyTo ? refs[it.replyTo] : (!explicit && i === firstSendable ? opts.autoReply : null)
    out.push(selected)
  }
  return out
}
function turnEnd(st) {
      const autoReply = st.autoReply
      const groupTurn = st.groupTurn
      st.autoReply = null
      st.groupTurn = null
      return { autoReply, groupTurn }
}
function promptSnippet(fresh, triggers, mode, tunedRhythm, getConfig) {
    const quotePlan = tunedRhythm ? groupQuotePlan(fresh, triggers, getConfig()) : null
    const refs = {}
    const numbered = fresh.map((x, i) => {
      if ((!quotePlan || quotePlan.allowed) && x.mid && x.mid !== '0') refs[i + 1] = { mid: x.mid, uid: x.uid, direct: Boolean(x.direct) }
      return i + 1
    })
    const hint = (!quotePlan
      ? 'old'
      : quotePlan.allowed
          ? '多人同时聊天时，只有能确认要接谁的话才用 <reply:编号>；一次最多引用一条。\\n'
          : '这一段直接回复，不使用引用标签。\\n')
    return { quotePlan, refs, numbered, hint }
}
function enqueueTurn(st, opts, chat, senderId, queuedNextTurn) {
    if (!opts.steer) {
      st.autoReply = opts.autoReply || null
      st.groupTurn = opts.groupTurn || (opts.source === 'speakup' ? { source: 'speakup' }
        : chat.kind === 'private' && senderId ? { source: 'private-reply' } : null)
    }
    if (!opts.steer && chat.kind === 'group' && opts.source === 'speakup' && !st.groupTurn) st.groupTurn = { source: 'speakup' }
}
`;

test("isMediaOnlyMessage blocks animated stickers, videos, custom market stickers, and raw media segments while keeping text+image", () => {
  assert.equal(isMediaOnlyMessage({ wakeText: "[动画表情]" }), true);
  assert.equal(isMediaOnlyMessage({ wakeText: "[图片] [动画表情]" }), true);
  assert.equal(isMediaOnlyMessage({ wakeText: "[视频]" }), true);
  assert.equal(isMediaOnlyMessage({ wakeText: "[拍桌]", stickers: [{ id: "1" }] }), true);
  assert.equal(isMediaOnlyMessage({ wakeText: "[哈哈]", raw: { message: [{ type: "mface", data: { summary: "[哈哈]" } }] } }), true);
  assert.equal(isMediaOnlyMessage({ wakeText: "快看这个 [图片]", images: [{ url: "x" }] }), false);
  assert.equal(isMediaOnlyMessage({ wakeText: "物价飞涨工资不动" }), false);
});

test("behavior group/decide vetoes animated sticker interjections but still replies when explicitly called", async (t) => {
  const f = makeRhythm(t);
  const res = await f.decide({ wakeText: "[动画表情]", stickers: [{ id: "m1" }] });
  assert.equal(res.reply, false);
  assert.equal(res.blockKirinoInterject, true);
  assert.match(res.reason, /单独媒体/);

  const explicitRes = await f.decide({ wakeText: "[动画表情]", stickers: [{ id: "m1" }] }, { explicit: true });
  assert.equal(explicitRes.reply, true);
  assert.equal(explicitRes.mode, "must");
});

test("patchReplyTargetingFile applies idempotently and reverts byte-for-byte", () => {
  const patchedPolicy = patchReplyTargetingFile("src/chat/group-policy.js", SAMPLE_POLICY);
  assert.equal(patchReplyTargetingFile("src/chat/group-policy.js", patchedPolicy), patchedPolicy);
  assert.equal(patchReplyTargetingFile("src/chat/group-policy.js", patchedPolicy, true), SAMPLE_POLICY);

  const patchedHub = patchReplyTargetingFile("src/chat/hub.js", SAMPLE_HUB);
  assert.equal(patchReplyTargetingFile("src/chat/hub.js", patchedHub), patchedHub);
  assert.equal(patchReplyTargetingFile("src/chat/hub.js", patchedHub, true), SAMPLE_HUB);
});

test("patched groupQuotePlan never forces autoReply on interject or engaged turns, and prefers non-media targets on must turns", () => {
  const patchedPolicy = patchReplyTargetingFile("src/chat/group-policy.js", SAMPLE_POLICY)
    .replaceAll("export function ", "function ");
  const { groupQuotePlan, isMediaOnlyEntry } = new Function(`${patchedPolicy}\nreturn { groupQuotePlan, isMediaOnlyEntry };`)();

  const aliceMsg = { uid: ALICE, mid: "10", t: T - 10_000, text: "物价飞涨工资不动", direct: false };
  const bobMsg = { uid: BOB, mid: "11", t: T - 5_000, text: "确实太难了", direct: false };
  const carolSticker = { uid: CAROL, mid: "12", t: T, text: "[动画表情]", stickers: [{ id: "s1" }], direct: false };

  // Reproduces the exact bug: interject triggered by Carol's sticker in a multi-speaker chat
  const interjectPlan = groupQuotePlan([aliceMsg, bobMsg, carolSticker], [carolSticker], {}, "interject");
  assert.deepEqual(interjectPlan, { allowed: true, target: null });

  // Engaged follow-up in multi-speaker chat also must not force autoReply
  const engagedPlan = groupQuotePlan([aliceMsg, bobMsg], [bobMsg], {}, "engaged");
  assert.deepEqual(engagedPlan, { allowed: true, target: null });

  // Explicit must turn with wake word (no @) targeting single non-media speaker keeps autoReply
  const mustPlan = groupQuotePlan([aliceMsg, bobMsg], [bobMsg], {}, "must");
  assert.deepEqual(mustPlan, { allowed: true, target: { mid: "11", uid: BOB } });

  // Direct @ / quote still targets unique direct requester
  const directAlice = { ...aliceMsg, direct: true };
  assert.deepEqual(groupQuotePlan([directAlice, bobMsg], [directAlice], {}, "must"), {
    allowed: true,
    target: { mid: "10", uid: ALICE },
  });

  // Two simultaneous direct requesters never guess
  assert.deepEqual(groupQuotePlan([directAlice, { ...bobMsg, direct: true }], [directAlice, bobMsg], {}, "must"), {
    allowed: true,
    target: null,
  });

  assert.equal(isMediaOnlyEntry(carolSticker), true);
  assert.equal(isMediaOnlyEntry(aliceMsg), false);
});

test("patched hub strips accidental interject quote of media-only entry and isolates queued turnState", () => {
  const patchedPolicy = patchReplyTargetingFile("src/chat/group-policy.js", SAMPLE_POLICY)
    .replaceAll("export function ", "function ");
  const patchedHub = patchReplyTargetingFile("src/chat/hub.js", SAMPLE_HUB)
    .replace(/^import [^\n]+\n/, "");
  const fn = new Function(`${patchedPolicy}\n${patchedHub}\nreturn { deliverPart, turnEnd, promptSnippet, enqueueTurn };`);
  const { deliverPart, turnEnd, promptSnippet, enqueueTurn } = fn();

  const fresh = [
    { uid: ALICE, mid: "10", t: T - 10_000, text: "物价飞涨工资不动", direct: false },
    { uid: CAROL, mid: "12", t: T, text: "[动画表情]", stickers: [{ id: "s1" }], direct: false },
  ];
  const { quotePlan, refs } = promptSnippet(fresh, [fresh[1]], "interject", true, () => ({}));
  assert.equal(quotePlan.target, null);
  assert.equal(refs[1].mediaOnly, false);
  assert.equal(refs[2].mediaOnly, true);

  // Interject accidentally quoting media-only ref [2] is stripped to null (plain send)
  const debugLogs = [];
  const log = { debug: (m) => debugLogs.push(m) };
  const [selectedMedia] = deliverPart(
    [{ kind: "text", value: "这组合太欺负人了", replyTo: "2" }],
    refs,
    true,
    0,
    { autoReply: null, groupTurn: { mode: "interject" } },
    log,
    CHAT
  );
  assert.equal(selectedMedia, null);
  assert.equal(debugLogs.length, 1);

  // Interject intentionally quoting text ref [1] is preserved
  const [selectedText] = deliverPart(
    [{ kind: "text", value: "这组合太欺负人了", replyTo: "1" }],
    refs,
    true,
    0,
    { autoReply: null, groupTurn: { mode: "interject" } },
    log,
    CHAT
  );
  assert.equal(selectedText.mid, "10");

  // Queued next turn (e.g. speakup or queued group turn) must not overwrite active turnState
  const st = {};
  const turn1 = { mode: "must", replyRefs: { 1: { mid: "10", uid: ALICE } } };
  const turn2 = { source: "speakup" };
  enqueueTurn(st, { autoReply: { mid: "10", uid: ALICE }, groupTurn: turn1 }, { kind: "group" }, ALICE, false);
  enqueueTurn(st, { autoReply: null, groupTurn: turn2, source: "speakup" }, { kind: "group" }, "", true);
  assert.equal(st.groupTurn, turn1);
  assert.deepEqual(st.autoReply, { mid: "10", uid: ALICE });

  const ended1 = turnEnd(st);
  assert.equal(ended1.groupTurn, turn1);
  assert.equal(st.groupTurn, turn2);
  assert.equal(st.autoReply, null);
});
