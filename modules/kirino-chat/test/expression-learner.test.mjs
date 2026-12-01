import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { registerExpressionLearner } from '../expression-learner.mjs';
import { registerMemoryControls } from '../memory-ctl.mjs';
import { DAY, saveObject } from '../memory-scope.mjs';

const BASE = Date.parse('2026-12-01T12:00:00+08:00');
const A = 'group:401';
const B = 'group:402';
const OWNER = '300';
const MEMBER = '301';
const BOT = '302';
const row = (group, text, at = BASE, other = {}) => ({ chatId: group, text, t: at, uid: MEMBER, who: 'fixture', ...other });
const filler = (group, at = BASE, count = 10) => Array.from({ length: count }, (_, i) => row(group, `测试聊天第 ${i} 句`, at));
const item = (term, extra = {}) => ({ term, meaning: '测试释义', ...extra });

function harness(t, extract = async () => []) {
  const root = mkdtempSync(join(tmpdir(), 'kirino-expression-learner-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = (...parts) => join(root, 'modules-data/kirino-chat', ...parts);
  const file = dataDir('group-slang.json');
  const cfg = { ownerQQ: OWNER, botQQ: BOT, allow: { groups: ['401', '402'] }, ext: { 'kirino-chat': {} } };
  const hooks = new Map(), routes = new Map(), replies = [], sent = [], logs = [];
  let quoted;
  let clock = BASE;
  const api = {
    config: () => cfg, dataDir, use: () => null,
    later() {}, every() {}, on: (name, fn) => hooks.set(name, fn), route: (name, fn) => routes.set(name, fn),
    log: { info: (line) => logs.push(line), warn: (line) => logs.push(line) },
    onebot: async (action, args) => {
      assert.equal(action, 'get_msg');
      assert.equal(args.message_id, 82);
      return { data: quoted };
    },
    reply: async (_msg, body) => replies.push(body), sendText: async (scope, body) => sent.push({ scope, body }),
  };
  return {
    cfg, file, routes, replies, sent, logs,
    time: (value) => { clock = value; },
    store: () => JSON.parse(readFileSync(file, 'utf8')),
    seed: (groups) => saveObject(file, { groups }),
    logsWith(rows) {
      const dir = join(root, 'chatlog');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, '2026-12-01.jsonl'), ['{broken', ...rows.map((record) => JSON.stringify(record))].join('\n') + '\n');
    },
    quote: (group, uid, text) => {
      quoted = { message_type: 'group', group_id: group.slice(6), sender: { user_id: uid },
        message: [{ type: 'text', data: { text } }] };
    },
    start() {
      const slang = registerExpressionLearner(api, { clock: () => clock, extract });
      registerMemoryControls(api, { slang, now: () => clock });
      return slang;
    },
    command: (arg, uid = MEMBER, chatId = A) => hooks.get('message')({ chatId, userId: uid, replyId: '82', text: '/记忆 ' + arg }),
  };
}

test('legacy words start their lifetime at migration and stay on that clock after restart', async (t) => {
  const f = harness(t);
  f.seed({ '401': { items: [item('旧茶杯', { at: BASE - 100 * DAY })] },
    [B]: { items: [item('别群茶杯', { at: BASE - 100 * DAY })] } });
  let slang = f.start();
  const migrated = f.store();
  assert.deepEqual(Object.keys(migrated.groups).sort(), [A, B]);
  assert.equal(migrated.groups[A].items[0].lastUsedAt, BASE);
  assert.deepEqual(slang.query(A, '旧茶杯'), ['旧茶杯＝测试释义']);
  f.time(BASE + 32 * DAY);
  slang = f.start();
  assert.equal(f.store().groups[A].items[0].lastUsedAt, BASE);
  assert.deepEqual(slang.query(A, '旧茶杯'), ['旧茶杯＝测试释义']);
  f.time(BASE + 60 * DAY);
  assert.deepEqual(slang.query(A, '旧茶杯'), []);
  const result = await slang.learnAllGroups();
  assert.equal(result.removed, 2);
  assert.deepEqual(f.store().groups[A].items, []);
  assert.deepEqual(f.store().groups[B].items, []);
});

test('last human use refreshes before cleanup, even outside the last 100 extraction samples', async (t) => {
  const f = harness(t);
  f.seed({ [A]: { items: [item('旧茶杯', { lastUsedAt: BASE }), item('新茶杯', { lastUsedAt: BASE + 20 * DAY })] },
    [B]: { items: [item('旧茶杯', { lastUsedAt: BASE })] } });
  f.time(BASE + 30 * DAY);
  const slang = f.start();
  assert.deepEqual(slang.query(A, '旧茶杯 新茶杯'), ['新茶杯＝测试释义', '旧茶杯＝测试释义']);
  f.time(BASE + 60 * DAY);
  const used = BASE + 59 * DAY;
  f.logsWith([row(A, '再次提到旧茶杯', used), ...filler(A, used, 105), row(B, '旧茶杯 机器人说过', used, { uid: BOT })]);
  await slang.learnAllGroups();
  assert.equal(f.store().groups[A].items.find((value) => value.term === '旧茶杯').lastUsedAt, used);
  assert.deepEqual(slang.query(B, '旧茶杯'), []);
  f.cfg.ext['kirino-chat'].slangTTL = { decayDays: 1, expireDays: 2 };
  f.time(BASE + 61 * DAY);
  assert.deepEqual(slang.query(A, '旧茶杯'), []);
});

test('the per-group TTL report matches retrieval exactly at the decay and expiry boundaries', async (t) => {
  const f = harness(t);
  f.seed({
    [A]: {
      items: [item('旧茶杯', { lastUsedAt: BASE }), item('新茶杯', { lastUsedAt: BASE + 20 * DAY })],
      pending: [item('待审茶杯', { lastUsedAt: BASE })],
    },
    [B]: { items: [item('旧茶杯', { lastUsedAt: BASE + 45 * DAY })] },
  });
  const slang = f.start();
  const status = () => f.routes.get('/expr/status')().groups;
  f.time(BASE + 30 * DAY - 1);
  assert.deepEqual(status()[A].ttl, { active: 2, decayed: 0, expired: 0, pending: 1 });
  f.time(BASE + 30 * DAY);
  assert.deepEqual(status()[A].ttl, { active: 1, decayed: 1, expired: 0, pending: 1 });
  assert.deepEqual(slang.query(A, '旧茶杯 新茶杯'), ['新茶杯＝测试释义', '旧茶杯＝测试释义']);
  f.time(BASE + 60 * DAY);
  assert.deepEqual(status()[A].ttl, { active: 0, decayed: 1, expired: 2, pending: 0 });
  assert.deepEqual(status()[B].ttl, { active: 1, decayed: 0, expired: 0, pending: 0 });
  assert.deepEqual(slang.query(A, '旧茶杯'), []);
  assert.deepEqual(slang.pendingFor(A), []);
  await slang.learnAllGroups();
  assert.deepEqual(status()[A].ttl, { active: 0, decayed: 1, expired: 0, pending: 0 });
});

test('the hard blocklist filters evidence, every learned field, and pre-existing recall', async (t) => {
  let prompt;
  const f = harness(t, async (request) => {
    prompt = request.prompt;
    return [item('圆火花'), item('save'), item('乱编词'), item('机器人词'), item('机器人别名词'), item('已忘词'),
      item('蓝团子', { meaning: '外地人滚出去' }), item('紫汤圆', { vibe: '说成女的都该死' }), item('金盘子', { vibe: '裸聊' }),
      item('窄月亮', { meaning: '被叫傻\u200b逼' })];
  });
  f.seed({ [A]: { items: [item('旧违规词', { meaning: '黄片' })] } });
  f.logsWith([...filler(A), row(A, '圆火花 save 蓝团子 紫汤圆 金盘子 窄月亮'),
    row(A, '机器人词', BASE, { who: 'bot' }), row(A, '机器人别名词', BASE, { uid: BOT }),
    row(A, '已忘词', BASE, { forgottenAt: BASE }), row(A, '含黄片的整句'), row(A, '某人的名字', BASE, { who: '系统' }),
    row(B, '乱编词 别群证据')]);
  const slang = f.start();
  await slang.learnAllGroups();
  assert.match(prompt, /圆火花 save/);
  assert.doesNotMatch(prompt, /机器人词|机器人别名词|已忘词|黄片|某人的名字|别群证据|fixture/);
  assert.deepEqual(slang.query(A, '圆火花 save 乱编词 机器人词 机器人别名词 已忘词 蓝团子 紫汤圆 金盘子 窄月亮 旧违规词'),
    ['圆火花＝测试释义', 'save＝测试释义']);
  assert.deepEqual(slang.query(B, '圆火花'), []);
  assert.doesNotMatch(f.logs.join('\n'), /group:|圆火花|save/);
});

test('only the verified owner reviews words and approvals remain in the current group', async (t) => {
  const f = harness(t, async () => [item('新术语'), item('另一个梗')]);
  f.cfg.ext['kirino-chat'].slangRequireOwnerApproval = true;
  f.logsWith([...filler(A), row(A, '新术语 另一个梗'), ...filler(B), row(B, '新术语 另一个梗')]);
  const slang = f.start();
  await slang.learnAllGroups();
  assert.equal(f.routes.get('/expr/status')().pendingCount, 4);
  assert.deepEqual(slang.query(A, '新术语'), []);
  await f.command('通过黑话 新术语', MEMBER);
  assert.match(f.replies.at(-1), /主人/);
  assert.deepEqual(slang.query(A, '新术语'), []);
  await f.command('黑话待审', OWNER);
  assert.deepEqual(f.sent.map(({ scope }) => scope), ['private:' + OWNER]);
  assert.match(f.sent[0].body, /新术语/);
  assert.doesNotMatch(f.replies.at(-1), /新术语/);
  await f.command('通过黑话 新术语', OWNER);
  await f.command('拒绝黑话 另一个梗', OWNER);
  await slang.learnAllGroups();
  assert.deepEqual(slang.query(A, '新术语 另一个梗'), ['新术语＝测试释义']);
  assert.deepEqual(slang.query(B, '新术语 另一个梗'), []);
  assert.deepEqual(slang.pendingFor(A), []);
  assert.equal(slang.pendingFor(B).length, 2);
  f.cfg.ext['kirino-chat'].slangRequireOwnerApproval = false;
  await slang.learnAllGroups();
  assert.deepEqual(slang.query(B, '新术语 另一个梗'), []);
});

test('quote opt-out validates authorship and group, persists hashes, and stops relearning only there', async (t) => {
  const f = harness(t, async () => [item('雨棚代号')]);
  const originalText = '雨棚代号是我的话，请把这句排除';
  f.logsWith([...filler(A), row(A, originalText), row(A, '别人也发了雨棚代号'), ...filler(B), row(B, '雨棚代号')]);
  let slang = f.start();
  await slang.learnAllGroups();
  assert(slang.query(A, '雨棚代号').length);
  f.quote(B, MEMBER, originalText);
  await f.command('别学这个');
  assert.match(f.replies.at(-1), /只能引用/);
  f.quote(A, OWNER, originalText);
  await f.command('别学这个');
  assert.match(f.replies.at(-1), /只能引用/);
  f.quote(A, MEMBER, originalText);
  await f.command('别学这个');
  assert.match(f.replies.at(-1), /已标记/);
  const record = f.store().groups[A];
  assert.equal(record.blockedEvidence.length, 1);
  assert.equal(record.blockedTerms.length, 1);
  assert.match(record.blockedEvidence[0], /^[0-9a-f]{64}$/u);
  assert.doesNotMatch(JSON.stringify(record), /雨棚代号|请把这句排除/);
  slang = f.start();
  await slang.learnAllGroups();
  assert.deepEqual(slang.query(A, '雨棚代号'), []);
  assert.deepEqual(slang.query(B, '雨棚代号'), ['雨棚代号＝测试释义']);
});

test('an opt-out issued during model extraction invalidates the in-flight evidence', async (t) => {
  const captured = Promise.withResolvers();
  const model = Promise.withResolvers();
  const f = harness(t, async () => { captured.resolve(); return model.promise; });
  const originalText = '今天提到了秘密雪堆，但我想把整句从学习里排除';
  f.logsWith([...filler(A), row(A, originalText)]);
  const slang = f.start();
  const running = slang.learnAllGroups();
  await captured.promise;
  f.quote(A, MEMBER, originalText);
  await f.command('别学这个');
  model.resolve([item('秘密雪堆')]);
  await running;
  assert.deepEqual(slang.query(A, '秘密雪堆'), []);
});

test('a corrupted store fails registration without replacing its bytes', (t) => {
  const f = harness(t);
  f.seed({});
  writeFileSync(f.file, '{corrupted');
  assert.throws(f.start, SyntaxError);
  assert.equal(readFileSync(f.file, 'utf8'), '{corrupted');
});
