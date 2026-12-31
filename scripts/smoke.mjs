// Run after npm run build on a desktop. Only temporary profiles and loopback pages.
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn, execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { createClient } from '../packages/personae-mcp/client.mjs'
import electron from 'electron'
const benchmark = process.env.PERSONAE_BENCH === '1' ? await import('./bench-browser.mjs') : null
const home = mkdtempSync(join(tmpdir(), 'personae-check-'))
const arrivals = []
const site = createServer((req, res) => {
  res.setHeader('content-type', 'text/html')
  // Neither plan can finish until both identities have clicked.
  if (req.url.startsWith('/gate/')) {
    arrivals.push({ id: req.url.at(-1), res })
    if (arrivals.length === 2) for (const hit of arrivals) hit.res.end(hit.id)
    return
  }
  if (req.url.startsWith('/parallel/'))
    return res.end(`<button id="submit" onclick="fetch('/gate/'+location.pathname.at(-1))
      .then(r=>r.text()).then(id=>{statusLine.textContent=id;statusLine.hidden=false})">Run</button>
      <div id="statusLine" hidden></div>`)
  if (req.url === '/plan')
    return res.end(`<button id="submit" onclick="count.textContent++ ;setTimeout(()=>statusLine.hidden=false,25)">Run</button>
    <div id="statusLine" hidden>Done</div><div id="count">0</div>`)
  if (benchmark && req.url === '/report') return res.end(benchmark.report)
  res.end(
    '<title>Demo</title><button onclick="confirm(1)">Ask</button><input aria-label="Search"><button onclick="this.textContent=123">Save</button><div id="note">ok</div><iframe srcdoc="<button>Child</button>"></iframe>' +
      Array.from({ length: 100 }, (_, i) => '<button>Action ' + i + '</button>').join('')
  )
}).listen(0, '127.0.0.1')
await once(site, 'listening')
const homeUrl = 'http://127.0.0.1:' + site.address().port + '/'
writeFileSync(
  join(home, 'identities.json'),
  JSON.stringify(['a', 'b'].map((id) => ({ id, name: id, homeUrl, createdAt: Date.now() })))
)
const bridge = join(home, 'agent-bridge.json')
process.env.PERSONAE_BRIDGE_FILE = bridge
const app = spawn(electron, [...process.argv.slice(2), '--user-data-dir=' + home, '.'], {
  stdio: 'inherit',
  env: { ...process.env, NO_PROXY: 'localhost,127.0.0.1', no_proxy: 'localhost,127.0.0.1' }
})
try {
  for (let i = 0; i < 150 && !existsSync(bridge); i++) await sleep(100)
  const info = JSON.parse(readFileSync(bridge))
  assert.equal((await fetch(info.bridgeUrl + '/info')).status, 403)
  const cli = execFileSync(
    process.execPath,
    ['packages/personae-mcp/cli.mjs', 'identity', 'list'],
    { encoding: 'utf8' }
  )
  assert.ok(cli.includes('isOpen'))
  const request = {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'list_identities', arguments: {} }
  }
  const rpc = JSON.parse(
    execFileSync(process.execPath, ['scripts/mcp-server.mjs'], {
      encoding: 'utf8',
      input: JSON.stringify(request) + '\n'
    })
  )
  assert.equal(JSON.parse(rpc.result.content[0].text).length, 2)
  // A paired remote node must not receive page URLs or invoke automation directly.
  const discovery = execFileSync(process.execPath, ['scripts/mcp-server.mjs', '--discovery-only'], {
    encoding: 'utf8',
    input:
      [
        request,
        { ...request, id: 2, params: { name: 'open_identity', arguments: { identity: 'a' } } }
      ]
        .map((packet) => JSON.stringify(packet))
        .join('\n') + '\n'
  })
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  assert.equal(discovery.find((packet) => packet.id === 2).error.code, -32602)
  const visible = JSON.parse(discovery.find((packet) => packet.id === 1).result.content[0].text)
  assert.deepEqual(Object.keys(visible[0]).sort(), ['id', 'isOpen', 'name'])
  const agent = createClient(),
    other = createClient()
  const call = (name, args = {}) => agent.call(name, { identity: 'a', ...args })
  await Promise.all([call('open_identity'), other.call('open_identity', { identity: 'b' })])
  assert.deepEqual(await call('agent_status'), [])
  await assert.rejects(other.agentStatus({ identity: 'a' }), /NOT_SESSION_OWNER/)
  await assert.rejects(other.call('snapshot', { identity: 'a' }), /SESSION_BUSY/)
  const abort = new AbortController()
  const cancelled = assert.rejects(
    other.withSession('a', () => assert.fail('cancelled waiter ran'), {
      waitMs: 5000,
      signal: abort.signal
    }),
    /cancelled/i
  )
  async function waitQueue(expected) {
    for (let i = 0; i < 100; i++) {
      if ((await call('get_session_status')).queue === expected) return
      await sleep(10)
    }
    assert.fail('Expected queue length ' + expected)
  }
  await waitQueue(1)
  abort.abort()
  await cancelled
  await waitQueue(0)
  await call('wait_for', { selector: '#note' })
  await assert.rejects(call('eval_js', { expression: '1' }), /RAW_PERMISSION/)
  const snap = await call('snapshot')
  const ref = snap.elements.find((e) => e.name === 'Save').ref
  const before = { snapshotId: snap.snapshotId, ref }
  await call('fill', { label: 'Search', text: 'a' })
  await call('click', before)
  await assert.rejects(call('click', before), /STALE_SNAPSHOT/)
  const diff = await call('snapshot', { since: snap.snapshotId })
  assert.equal(diff.changed.length, 1)
  const sub = await call('frame_snapshot', { frame: 'iframe' })
  assert.equal(sub.elements[0].name, 'Child')
  const batch = Array.from({ length: 100 }, () => ({ name: 'get_text', args: { ref: '#note' } }))
  const start = performance.now()
  for (const step of batch) assert.equal(await call(step.name, step.args), 'ok')
  const middle = performance.now()
  const r = await call('act', { commands: batch })
  assert.equal(r.results.filter((x) => x === 'ok').length, 100)
  console.log(
    'BENCH',
    JSON.stringify({
      serialMs: Math.round(middle - start),
      batchMs: Math.round(performance.now() - middle),
      snapshotBytes: Buffer.byteLength(JSON.stringify(snap)),
      diffBytes: Buffer.byteLength(JSON.stringify(diff))
    })
  )
  assert.equal((await call('click', { text: 'Ask' })).interrupted, true)
  assert.equal((await call('get_dialog')).type, 'confirm')
  await call('handle_dialog', { accept: false })
  const target = (await call('list_tabs')).find((tab) => tab.active).tabId
  await call('navigate', { target, url: homeUrl + 'plan' })
  const beforeWatch = await call('watch_page', { target })
  const plan = {
    target,
    mode: 'plan',
    runId: 'check',
    commands: [
      { name: 'click', args: { ref: '#submit' }, expect: { ok: { selector: '#statusLine' } } },
      { name: 'get_text', args: { ref: '#statusLine' }, when: 'ok', as: 'status' }
    ]
  }
  const executed = await call('act', plan)
  assert.equal(executed.state, 'done', JSON.stringify(executed))
  assert.deepEqual(executed.data, { status: 'Done' })
  assert.equal((await call('act', plan)).replayed, true)
  assert.equal((await call('plan_receipt', { runId: 'check' })).state, 'done')
  assert.equal((await call('watch_page', { target, since: beforeWatch.cursor })).changed, true)
  const stopped = await call('act', { ...plan, runId: 'again' })
  assert.equal(stopped.reason, 'EXPECT_ALREADY_MATCHED')
  assert.equal(await call('get_text', { target, ref: '#count' }), '1')
  const b = (await other.call('list_tabs', { identity: 'b' })).find((tab) => tab.active).tabId
  await call('navigate', { target, url: homeUrl + 'parallel/a' })
  await other.call('navigate', { identity: 'b', target: b, url: homeUrl + 'parallel/b' })
  await other.call('release_session', { identity: 'b' })
  const job = {
    identities: ['a', 'b'],
    targets: { a: target, b },
    runId: 'parallel-check',
    concurrency: 2,
    timeoutMs: 4000,
    commands: plan.commands
  }
  const group = await agent.parallel(job)
  assert.equal(group.state, 'done', JSON.stringify(group))
  assert.deepEqual(
    group.results.map((row) => row.data.status),
    job.identities
  )
  const replay = await agent.call('parallel', job)
  assert.ok(replay.replayed && replay.results.every((row) => !('data' in row)))
  assert.equal(arrivals.length, 2)
  assert.ok(await call('get_session_status'))
  assert.equal(await other.call('get_session_status', { identity: 'b' }), null)
  let payloads
  if (benchmark) {
    await call('navigate', { target, url: homeUrl + 'report' })
    payloads = await benchmark.measure(agent, { identity: 'a', target })
  }
  await call('release_session')
  if (benchmark) await benchmark.measureCompact({ identity: 'a', target }, payloads)
  const sdk = createClient({ bridgeFile: bridge })
  assert.equal((await sdk.doctor()).connected, true)
  assert.equal((await sdk.listIdentities()).length, 2)
  const tab = await sdk.withSession('a', async (session) => {
    const page = session.tab(target)
    assert.equal(page.identity, 'a')
    await assert.rejects(page.getUrl({ target: b }), { code: 'INVALID_ARGUMENT' })
    await assert.rejects(page.getText({ identity: 'b' }), { code: 'INVALID_ARGUMENT' })
    const url = await page.getUrl()
    const plan = await page.plan({ commands: [{ name: 'get_url', as: 'url' }] })
    assert.equal(plan.data.url, url)
    assert.deepEqual((await page.batch([{ name: 'get_url' }])).results, [url])
    return page
  })
  await assert.rejects(tab.getUrl(), { code: 'SESSION_ENDED' })
  await other.call('acquire_session', { identity: 'a' })
  console.log('PASS')
} finally {
  app.kill()
  await Promise.race([once(app, 'exit'), sleep(2000)])
  site.close()
  rmSync(home, { recursive: true, force: true })
}
