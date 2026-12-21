// Optional local fixture for PERSONAE_BENCH=1 node scripts/smoke.mjs.
// No models, network sites or real identities. Count payloads outside timed intervals.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { createRequire } from 'node:module'

const query = {
  name: 'collect',
  as: 'review',
  args: {
    rows: '#report > div',
    key: 'data-id',
    where: { field: 'data-state', equals: 'review' },
    reduce: 'countDistinct'
  }
}
const count = 300
const rows = Array.from({ length: count }, (_, i) => {
  const id = i % 250
  return `<div id="r${i}" data-id="${id}" data-state="${id % 2 ? 'draft' : 'review'}">article-${id}|${id % 2 ? 'draft' : 'review'}|标题${id % 5}</div>`
})
export const report = '<section id="report">' + rows.join('') + '</section>'

function summarize(lines) {
  assert.equal(lines.length, count)
  const statuses = new Map()
  for (const line of lines) {
    const [id, status] = line.split('|')
    assert.match(id, /^article-\d+$/)
    assert.match(status, /^(draft|review)$/)
    if (statuses.has(id)) assert.equal(statuses.get(id), status)
    statuses.set(id, status)
  }
  return { review: [...statuses.values()].filter((s) => s === 'review').length, complete: true }
}

export async function measure(agent, scope) {
  const commands = rows.map((_, i) => ({ name: 'get_text', args: { ref: '#r' + i } }))
  const variants = {
    async serial(call) {
      const lines = []
      for (const { name, args } of commands) lines.push(await call(name, args))
      return lines
    },
    async batch(call) {
      const lines = []
      for (let i = 0; i < commands.length; i += 200) {
        const result = await call('act', { commands: commands.slice(i, i + 200) })
        lines.push(...result.results)
      }
      return lines
    },
    async collect(call) {
      const plan = await call('act', {
        mode: 'plan',
        commands: [query]
      })
      assert.equal(plan.state, 'done', JSON.stringify(plan))
      return { review: plan.data.review.count, complete: plan.data.review.complete }
    },
    async region(call) {
      return (await call('get_text', { ref: '#report' })).split('\n')
    }
  }
  const timings = new Map()
  const payloads = new Map()
  const cases = Object.entries(variants)
  for (let round = 0; round < 23; round++) {
    for (const [name, read] of cases) {
      const responses = []
      const call = async (tool, args) => {
        const data = await agent.call(tool, { ...scope, ...args })
        responses.push(data)
        return data
      }
      const start = performance.now()
      const data = await read(call)
      const summary = Array.isArray(data) ? summarize(data) : data
      const ms = performance.now() - start
      assert.deepEqual(summary, { review: 125, complete: true })
      if (round < 3) continue
      if (!timings.has(name)) timings.set(name, [])
      timings.get(name).push(ms)
      payloads.set(name, responses)
      if (name === 'region') payloads.set('localSummary', [summary])
    }
    cases.push(cases.shift())
  }
  for (const [name, times] of timings) {
    times.sort((a, b) => a - b)
    console.log(name, { p50: (times[9] + times[10]) / 2, p95: times[18] })
  }
  return payloads
}

// Read the actual stdio response after the SDK releases the same tab.
// Keep process startup and tokenization outside all timed intervals.
export async function measureCompact(scope, payloads) {
  const server = spawn(process.execPath, ['scripts/mcp-server.mjs'], {
    env: { ...process.env, PERSONAE_MCP_PROFILE: 'compact' },
    stdio: ['pipe', 'pipe', 'inherit'],
    timeout: 15000
  })
  const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]()
  const rpc = async (id, name, args) => {
    const request = { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }
    server.stdin.write(JSON.stringify(request) + '\n')
    const response = JSON.parse((await lines.next()).value)
    assert.equal(response.id, id)
    assert.ok(response.result && !response.result.isError, JSON.stringify(response))
    return response.result.content[0].text
  }
  try {
    const reply = await rpc(1, 'act', { ...scope, mode: 'plan', commands: [query] })
    await rpc(2, 'release_session', { identity: scope.identity })
    assert.deepEqual(JSON.parse(reply), {
      state: 'done',
      data: { review: { complete: true, scope: 'dom', pages: 1, count: 125 } }
    })
    payloads.set('compactMcp', [reply])
  } finally {
    server.stdin.end()
    server.kill()
  }
  // Optional, installed outside the app. Text only, no prompts or tool definitions.
  if (process.env.PERSONAE_COUNT_TOKENS === '1') {
    const encoder = createRequire(import.meta.url)('js-tiktoken').getEncoding('o200k_base')
    for (const [name, replies] of payloads) {
      const tokens = replies.reduce(
        (sum, reply) =>
          sum + encoder.encode(typeof reply === 'string' ? reply : JSON.stringify(reply)).length,
        0
      )
      console.log(name, { replies: replies.length, responseTokens: tokens })
    }
  }
}
