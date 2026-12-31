import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, existsSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ChatHistoryStore } from '../src/main/chat-history.ts'
import { resolveTarget, snapshotHistory } from '../src/renderer/src/chatHistory.ts'

test('chat history survives restart without restoring a reusable Electron tab ID', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'personae-history-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const store = new ChatHistoryStore(home)
  assert.equal(store.read(), undefined)
  const target = { identity: 'a', origin: 'https://example.org', target: 'tab-1' }
  const first = {
    id: 'a',
    title: 'Summary',
    target,
    draft: '',
    turns: [
      {
        id: '1',
        goal: 'Summarize',
        identity: 'a',
        origin: target.origin,
        state: 'done' as const,
        message: 'Result',
        steps: 1,
        elapsedMs: 120,
        trace: []
      }
    ]
  }
  const second = { ...first, id: 'b', draft: 'Next', model: 'custom' as const }
  const pending = store.save(snapshotHistory([first, second], 'b', 'a', 'Interrupted'))
  store.flush()
  await pending
  const restored = new ChatHistoryStore(home).read()!
  assert.equal(restored.activeId, 'b')
  assert.deepEqual(restored.sessions[0].turns, first.turns)
  assert.equal(restored.sessions[0].draft, 'Interrupted')
  assert.equal(restored.sessions[1].draft, 'Next')
  assert.equal(restored.sessions[1].model, 'custom')
  assert.equal(resolveTarget(restored.sessions[0].target, [target], target), undefined)
  assert.equal(resolveTarget(target, [target], target), target)
  assert.throws(() => store.toolResultDir('../other'))
  const dir = store.toolResultDir(first.id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'observation.json'), '{}')
  await store.save(snapshotHistory([{ ...first, archived: true }, second], 'b', '', ''))
  assert.equal(new ChatHistoryStore(home).read()?.sessions[0].archived, true)
  assert.equal(existsSync(join(dir, 'observation.json')), true)
  await Promise.all([
    store.save(snapshotHistory([first, second], 'a', '', '')),
    store.save(snapshotHistory([second], 'b', '', ''))
  ])
  assert.deepEqual(
    new ChatHistoryStore(home).read()?.sessions.map((item) => item.id),
    ['b']
  )
  assert.equal(existsSync(dir), false)
  const file = join(home, 'chat-history.json')
  writeFileSync(file, '{')
  assert.throws(() => store.read())
  assert.equal(readFileSync(file, 'utf8'), '{')
})
