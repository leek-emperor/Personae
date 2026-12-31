import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Leases } from '../src/main/leases.ts'

test('worker scope ends on takeover, release and expiry even if the same client returns', async () => {
  const leases = new Leases(() => {})
  await leases.acquire('work', 'owner', 'test')
  assert.throws(() => leases.ownerSignal('work', 'other'), /NOT_SESSION_OWNER/)
  const first = leases.ownerSignal('work', 'owner')
  leases.control('work', 'manual')
  assert.equal(first.aborted, true)
  assert.throws(() => leases.ownerSignal('work', 'owner'), /SESSION_INTERRUPTED/)
  leases.control('work', 'running')
  const next = leases.ownerSignal('work', 'owner')
  assert.notEqual(next, first)
  leases.release('work', 'owner')
  assert.equal(next.aborted, true)
  const last = await leases.acquire('work', 'owner', 'test')
  last.expiresAt = 0
  leases.expire()
  assert.equal(last.lifetime.signal.aborted, true)
})
