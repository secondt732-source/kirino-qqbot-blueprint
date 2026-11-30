import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import memeWiki, { casualMemeHint } from '../index.mjs'

test('only memes outside her interests use the configurable miss probability', () => {
  const stray = [{ title: '陌生梗', tags: '体育' }]
  assert.match(casualMemeHint(stray, 0.2, () => 0.19), /没听懂/)
  assert.equal(casualMemeHint(stray, 0.2, () => 0.20), '')
  assert.equal(casualMemeHint(stray, 0, () => 0), '')
  assert.equal(casualMemeHint([{ title: '熟悉梗', tags: '动画' }], 1, () => 0), '')
  assert.match(casualMemeHint([{ title: '夹具梗', tags: 'BL' }], 0), /没看懂/)
})

test('casual BL hits avoid lookup details and explicit questions still get the explanation prompt', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'kirino-meme-test-'))
  const hooks = new Map()
  t.after(() => {
    hooks.get('dispose')?.()
    rmSync(dir, { recursive: true, force: true })
  })
  await memeWiki.setup({
    dir, dataDir: () => dir, settings: () => ({ autoSync: false, unfamiliarMemeChance: 1 }),
    on: (name, fn) => hooks.set(name, fn), onDispose: (fn) => hooks.set('dispose', fn),
    log: { info() {}, debug() {} }, tool() {}, rule() {}, route() {}, command() {},
  })
  const db = new DatabaseSync(join(dir, 'memes.db'))
  db.prepare('INSERT INTO memes (title, tags, usage) VALUES (?, ?, ?)').run('虚构夹具梗', 'BL', '解释内容测试标记')
  db.close()
  const chat = { kind: 'group', chatId: 'group:101' }
  const prompt = (queryText) => hooks.get('prompt')([], { chat, queryText })[0]?.text || ''
  assert.match(prompt('有人用了虚构夹具梗'), /没看懂/)
  assert.doesNotMatch(prompt('有人用了虚构夹具梗'), /解释内容测试标记/)
  assert.match(prompt('虚构夹具梗是什么意思'), /明确问.*解释内容测试标记/)
})
