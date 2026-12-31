import assert from 'node:assert/strict'
import test from 'node:test'
import { chooseIdentity, chooseTab } from '../src/main/task-target.ts'

const a = { id: 'a', isOpen: false, lastUsedAt: 1 }
const b = { id: 'b', isOpen: false, lastUsedAt: 2 }
const bound = { identity: 'a', target: '', origin: 'https://example.org' }
const tab = {
  tabId: 'tab-1',
  targetId: null,
  title: 'Page',
  url: bound.origin + '/home',
  active: true,
  suspended: false
}

test('new chats prefer an open identity, then the most recently used one', () => {
  assert.equal(chooseIdentity([a, b]), b)
  assert.equal(chooseIdentity([{ ...a, isOpen: true }, b])?.id, 'a')
  assert.equal(chooseIdentity([a, b], bound), a)
  assert.equal(chooseIdentity([b], bound), undefined)
})

test('restoring a chat requires an unambiguous page in its own identity and origin', () => {
  const other = { ...tab, tabId: 'tab-2', active: false }
  assert.equal(chooseTab({ ...a, tabs: [tab] }, bound)?.target, tab.tabId)
  assert.equal(chooseTab({ ...b, tabs: [tab] }, bound), null)
  assert.equal(chooseTab({ ...a, tabs: [tab, other] }, bound), null)
  assert.equal(chooseTab({ ...a, tabs: [{ ...tab, suspended: true }] }, bound), null)
  assert.equal(chooseTab({ ...a, tabs: [{ ...tab, url: 'https://other.example' }] }, bound), null)
  assert.equal(chooseTab({ ...a, tabs: [other] }, { ...bound, target: tab.tabId }), null)
})
