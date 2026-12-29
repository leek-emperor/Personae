// Local scheduler only. Real task control/engine, in-memory SDK, no browser, IPC or model service.
import assert from 'node:assert/strict'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { bindAgent } from '../packages/personae-harness/dist/agent.mjs'

const samples = Number(process.argv[2] ?? 100)
assert(Number.isSafeInteger(samples) && samples > 0 && samples <= 10000, 'Expected 1–10000 samples')

async function measure(phase, cancel) {
  const ready = Promise.withResolvers()
  const late = Promise.withResolvers()
  let writes = 0
  let nextDecision
  const page = {
    observe: async () => ({
      snapshotId: 'snapshot',
      url: 'https://example.test/',
      text: 'Ready',
      elements: [{ ref: '@e1', role: 'button', name: 'Save', disabled: false }]
    }),
    watchPage: (_, { signal }) =>
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
    async plan() {
      writes++
      return { state: 'done' }
    }
  }
  const client = { withSession: (_, run) => run({ tab: () => page }) }
  const agent = bindAgent(client, {
    identity: 'bench',
    target: 'tab',
    timeoutMs: 2000,
    model: {
      async decide({ goal }) {
        if (goal === 'read') {
          nextDecision = performance.now()
          return { type: 'done', result: 'Ready', evidence: 'Ready' }
        }
        if (phase === 'wait') return { type: 'wait' }
        if (phase === 'decision') {
          ready.resolve()
          await late.promise
        }
        return { type: 'plan', actions: [{ name: 'click', ref: '@e1' }] }
      }
    },
    async approve() {
      if (phase === 'approval') {
        ready.resolve()
        await late.promise
      }
      return true
    },
    onProgress({ type }) {
      if (type === 'wait') ready.resolve()
    }
  })

  const run = agent.run('write')
  const premature = await Promise.race([ready.promise, run])
  assert.equal(premature, undefined, 'Task ended before interruption')
  await nextTurn() // Allow the pending decision, approval or wait to install its abort listener.
  const start = performance.now()
  if (cancel) agent.cancel()
  else agent.update('read')
  const result = await run
  const end = performance.now()
  // The obsolete model or approval can still reply after the task has ended.
  late.resolve()
  await nextTurn()
  assert.equal(writes, 0, 'Stale action dispatched')
  assert.equal(result.state, cancel ? 'cancelled' : 'done')
  assert.equal(result.revision, cancel ? 1 : 2)
  assert.equal(result.steps, cancel ? 1 : 2)
  assert.equal(nextDecision !== undefined, !cancel)
  return (cancel ? end : nextDecision) - start
}

const measurements = []
for (const phase of ['decision', 'approval', 'wait']) {
  for (const cancel of [false, true]) {
    await measure(phase, cancel) // Warm up each path separately.
    const times = []
    for (let i = 0; i < samples; i++) times.push(await measure(phase, cancel))
    times.sort((a, b) => a - b)
    const percentile = (q) => Number(times[Math.ceil(q * samples) - 1].toFixed(3))
    const interval = cancel ? 'cancel → settled' : 'update → next decision'
    measurements.push({ phase, interval, p50_ms: percentile(0.5), p95_ms: percentile(0.95) })
  }
}
console.log(
  JSON.stringify(
    {
      scope: 'local scheduler, in-memory SDK and model',
      node: process.version,
      samples,
      measurements
    },
    null,
    2
  )
)
