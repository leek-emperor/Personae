import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { PersonaeClient } from '../packages/personae-mcp/client.mjs'
import { bindAgent } from '../packages/personae-harness/dist/agent.mjs'
import { parseDecision } from '../packages/personae-harness/dist/model.mjs'
import type {
  Decision,
  RunResult,
  TaskContext
} from '../packages/personae-harness/dist/contracts.mjs'

type TestBrowser = {
  tabs: { tabId: string; title: string; url: string; suspended: boolean }[]
  events: string[]
  run: (
    decide: (ctx: TaskContext) => Decision,
    approve?: () => Promise<boolean>
  ) => Promise<RunResult>
}

function browser(count = 2): TestBrowser {
  const tabs = Array.from({ length: count }, (_, i) => ({
    tabId: 'tab-' + i,
    title: 'Site ' + i,
    active: i === 1,
    url: 'https://site' + i + '.example/page',
    suspended: false
  }))
  const events: string[] = []
  const session = {
    listTabs: async () => structuredClone(tabs),
    activateTab: async ({ target }: { target: string }) => {
      events.push('activate ' + target)
      return tabs.find((t) => t.tabId === target)!
    },
    createTab: async ({ url }: { url: string }) => {
      events.push('create ' + url)
      const tab = { tabId: 'tab-' + tabs.length, title: 'New', url, suspended: false }
      tabs.push(tab)
      return tab
    },
    tab: (id: string) => ({
      async observe() {
        const tab = tabs.find((t) => t.tabId === id)!
        return {
          ...tab,
          text: 'Content of ' + id,
          elements: [],
          snapshotId: 's-' + id,
          truncated: false
        }
      },
      watchPage(_: unknown, { signal }: { signal: AbortSignal }) {
        return new Promise((_, reject) =>
          signal.addEventListener(
            'abort',
            () => {
              events.push('stop ' + id)
              reject(signal.reason)
            },
            { once: true }
          )
        )
      }
    })
  }
  const client = {
    withSession: (_id: string, run: (s: unknown) => Promise<unknown>) => run(session)
  } as unknown as PersonaeClient
  function run(
    decide: (ctx: TaskContext) => Decision,
    approve = async () => true
  ): Promise<RunResult> {
    return bindAgent(client, {
      identity: 'demo',
      target: 'tab-0',
      maxSteps: 6,
      model: { decide: async (ctx) => decide(ctx) },
      approve,
      onTarget: (id) => events.push('bound ' + id)
    }).run('Compare three sites')
  }
  return { events, run, tabs }
}

test('Agent sees sanitized tabs, reuses matching sites and follows the right tab after every switch', async () => {
  const { events, run, tabs } = browser()
  tabs[0].url += '?token=secret#fragment'
  const seen: string[] = []
  const result = await run((ctx) => {
    assert.doesNotMatch(JSON.stringify(ctx.tabs), /secret|fragment/)
    if (!seen.length) assert.equal(ctx.tabs?.find((tab) => tab.active)?.id, 'tab-1')
    seen.push(ctx.currentTab!)
    assert.equal(ctx.text, 'Content of ' + ctx.currentTab)
    switch (seen.length) {
      case 1:
        return parseDecision({
          type: 'plan',
          actions: [{ name: 'navigate', url: ctx.tabs![1].url }]
        })
      case 2:
        return { type: 'plan', actions: [{ name: 'navigate', url: 'https://new.example/' }] }
      case 3:
        return parseDecision({ type: 'plan', actions: [{ name: 'switch_tab', target: 'tab-0' }] })
      default:
        return { type: 'done', result: 'Compared', evidence: 'Content of tab-0' }
    }
  })
  assert.equal(result.state, 'done')
  assert.deepEqual(seen, ['tab-0', 'tab-1', 'tab-2', 'tab-0'])
  assert.deepEqual(
    events.filter((e) => !e.startsWith('stop')),
    [
      'activate tab-1',
      'bound tab-1',
      'create https://new.example/',
      'bound tab-2',
      'activate tab-0',
      'bound tab-0'
    ]
  )
  assert.equal(tabs.length, 3)
  assert.equal(events.filter((e) => e.startsWith('stop')).length, 4)
})

test('ten tabs allow reuse but prevent creating an eleventh, including suspended tabs', async () => {
  const { tabs, run, events } = browser(10)
  tabs[9].suspended = true
  const result = await run((ctx) => ({
    type: 'plan',
    actions: [
      { name: 'navigate', url: ctx.currentTab === 'tab-0' ? tabs[1].url : 'https://new.example/' }
    ]
  }))
  assert.equal(result.message, 'TAB_LIMIT')
  assert.ok(events.includes('activate tab-1'))
  assert.equal(tabs.length, 10)
})

test('a changed or closed destination during approval never redirects to the active page', async () => {
  for (const close of [true, false]) {
    const { tabs, run, events } = browser()
    const result = await run(
      () => ({ type: 'plan', actions: [{ name: 'switch_tab', target: 'tab-1' }] }),
      async () => {
        if (close) tabs.pop()
        else tabs[1].url = 'https://changed.example/'
        return true
      }
    )
    assert.equal(result.message, 'TARGET_NOT_FOUND')
    assert.deepEqual(events, ['stop tab-0'])
  }
})

test('main agent delegates, waits and follows up with isolated worker history on the same tab', async () => {
  const { run } = browser()
  let parentStep = 0
  const result = await run((ctx) => {
    if (ctx.agentId) {
      assert.equal(ctx.currentTab, 'tab-1')
      assert.equal(ctx.agents, undefined)
      if (ctx.goal === 'confirm') assert.equal(ctx.conversation?.at(-1)?.message, 'first')
      return { type: 'done', result: ctx.goal, evidence: 'Content of tab-1' }
    }
    assert.equal(ctx.currentTab, 'tab-0')
    assert.equal(ctx.conversation, undefined)
    const id = 'agent-1'
    switch (++parentStep) {
      case 1:
        return parseDecision({ type: 'spawn_agent', target: 'tab-1', goal: 'first' })
      case 2:
      case 4:
        return { type: 'wait_agent', id }
      case 3:
        assert.equal(ctx.agents?.[0].message, 'first')
        return { type: 'message_agent', id, message: 'confirm' }
      default:
        assert.equal(ctx.agents?.[0].message, 'confirm')
        return { type: 'done', result: 'checked', evidence: 'Content of tab-0' }
    }
  })
  assert.equal(result.state, 'done')
  assert.equal(result.agents?.[0].state, 'done')
  assert.equal(result.usage?.requests, 7)
})

test('interrupt stops a pending child without stopping the parent or executing a stale reply', async () => {
  const { run, events } = browser()
  let step = 0
  const result = await run((ctx) => {
    if (ctx.agentId) return { type: 'wait' }
    if (++step === 1) return { type: 'spawn_agent', target: 'tab-1', goal: 'slow' }
    if (step === 2) return { type: 'agent_status', id: 'agent-1' }
    if (step === 3) return { type: 'interrupt_agent', id: 'agent-1' }
    assert.equal(ctx.agents?.[0].state, 'cancelled')
    return { type: 'done', result: 'ok', evidence: 'Content of tab-0' }
  })
  assert.equal(result.state, 'done')
  assert.deepEqual(events, ['stop tab-0'])
})
