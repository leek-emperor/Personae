import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ToolResults } from '../packages/personae-harness/dist/tool-results.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { PersonaeClient, Snapshot } from '../packages/personae-mcp/client.mjs'
import { bindAgent } from '../packages/personae-harness/dist/agent.mjs'
import {
  DEFAULT_MAX_CONTEXT_TOKENS,
  PromptCacheThread,
  createModel,
  isHighRiskPlan,
  replaySkill,
  type ChatMessage,
  type Decision,
  type PriorTurn,
  type TaskContext
} from '../packages/personae-harness/dist/index.mjs'
import { decisionMessages, parseDecision } from '../packages/personae-harness/dist/model.mjs'
import { delegations } from '../packages/personae-harness/dist/live/delegation.mjs'
import { connectMiniCPM } from '../packages/personae-harness/dist/live/minicpm.mjs'

type Observed = Snapshot & { reviewId?: string }

function mockClient(options: {
  views: Observed[]
  plan?: (input: { runId?: string; commands: unknown[] }) => Promise<unknown>
  receipt?: (runId: string) => Promise<unknown>
  navigate?: (url: string) => Promise<string>
  watchPage?: (args: unknown, opts: { signal: AbortSignal }) => Promise<unknown>
  observeErrorOnce?: Error
}): { client: PersonaeClient; dispatched: unknown[][]; navigated: string[]; created: string[] } {
  let index = 0
  let threwObserve = false
  const dispatched: unknown[][] = []
  const navigated: string[] = []
  const created: string[] = []
  const page = {
    async observe() {
      if (options.observeErrorOnce && !threwObserve && index >= 2) {
        threwObserve = true
        throw options.observeErrorOnce
      }
      const next = options.views[Math.min(index, options.views.length - 1)]
      index++
      return next
    },
    async navigate(input: { url: string }) {
      navigated.push(input.url)
      return options.navigate ? options.navigate(input.url) : input.url
    },
    watchPage(args: unknown, { signal }: { signal: AbortSignal }) {
      if (options.watchPage) return options.watchPage(args, { signal })
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      )
    },
    async plan(input: { runId?: string; commands: unknown[] }) {
      if (options.plan) return options.plan(input)
      dispatched.push(input.commands)
      return { state: 'done' }
    }
  }
  let tabId = 'tab-1'
  const session = {
    tab: () => page,
    async listTabs() {
      const view = options.views[Math.min(Math.max(0, index - 1), options.views.length - 1)]
      return [{ tabId, title: view.title, url: view.url, suspended: false }]
    },
    async createTab({ url }: { url: string }) {
      created.push(url)
      tabId = 'tab-2'
      return { tabId, url }
    },
    receipt: (runId: string) =>
      options.receipt ? options.receipt(runId) : Promise.resolve(undefined)
  }
  const client = {
    withSession: (_id: string, run: (s: unknown) => Promise<unknown>) => run(session)
  } as unknown as PersonaeClient
  return { client, dispatched, navigated, created }
}

test('createModel 与 parseDecision 校验模型端点和动作结构边界', () => {
  assert.throws(
    () => createModel({ model: 'm', baseUrl: 'http://example.com/v1', apiKey: 'sk-1' }),
    /INVALID_MODEL_URL/
  )
  assert.throws(
    () => createModel({ model: 'm', baseUrl: 'https://u:p@example.com/v1', apiKey: 'sk-1' }),
    /INVALID_MODEL_URL/
  )
  assert.throws(
    () => createModel({ model: 'm', baseUrl: 'https://example.com/v1' }),
    /MODEL_CONFIG_REQUIRED/
  )
  assert.throws(
    () => createModel({ model: 'm', baseUrl: 'https://example.com/v1', apiKey: 'bad\nkey' }),
    /MODEL_CONFIG_REQUIRED/
  )
  assert.ok(createModel({ model: 'local-llm', baseUrl: 'http://127.0.0.1:8000/v1' }))

  assert.deepEqual(parseDecision({ type: 'plan', actions: [{ name: 'click', ref: '@e1' }] }), {
    type: 'plan',
    actions: [{ name: 'click', ref: '@e1' }]
  })
  assert.deepEqual(
    parseDecision({ type: 'plan', actions: [{ name: 'navigate', url: 'https://www.baidu.com' }] }),
    {
      type: 'plan',
      actions: [{ name: 'navigate', url: 'https://www.baidu.com/' }]
    }
  )
  assert.throws(
    () =>
      parseDecision({ type: 'plan', actions: [{ name: 'navigate', url: 'javascript:alert(1)' }] }),
    /INVALID_DECISION/
  )
  assert.throws(() => parseDecision({ type: 'plan', actions: [] }), /INVALID_DECISION/)
  assert.throws(
    () => parseDecision({ type: 'plan', actions: [{ name: 'eval', code: '1' }] }),
    /INVALID_DECISION/
  )
})

test('未提供 approve 时仅允许只读验证，拦截写入并阻止访问密码控件', async () => {
  const baseView: Observed = {
    reviewId: 'r1',
    snapshotId: 's1',
    url: 'https://shop.example/orders?token=secret',
    title: 'Orders',
    text: 'Order #1024 Shipped',
    truncated: false,
    elements: [
      { ref: '@e1', role: 'button', name: 'Cancel order', disabled: false },
      { ref: '@e2', role: 'password', name: 'Password', disabled: false }
    ]
  }

  const seenUrls: string[] = []
  const readSetup = mockClient({ views: [baseView, baseView] })
  const reader = bindAgent(readSetup.client, {
    identity: 'work',
    target: 'tab-1',
    model: {
      async decide(ctx: TaskContext): Promise<Decision> {
        seenUrls.push(ctx.url)
        return { type: 'done', result: 'Shipped', evidence: 'Order #1024 Shipped' }
      }
    }
  })
  const readResult = await reader.run('Check status')
  assert.equal(readResult.state, 'done')
  assert.equal(readResult.verification, 'observed')
  assert.deepEqual(seenUrls, ['https://shop.example/orders'])

  const writeSetup = mockClient({ views: [baseView] })
  const blockedWriter = bindAgent(writeSetup.client, {
    identity: 'work',
    target: 'tab-1',
    model: {
      async decide(): Promise<Decision> {
        return { type: 'plan', actions: [{ name: 'click', ref: '@e1' }] }
      }
    }
  })
  const blocked = await blockedWriter.run('Cancel order')
  assert.equal(blocked.state, 'blocked')
  assert.equal(blocked.message, 'APPROVAL_REQUIRED')
  assert.equal(writeSetup.dispatched.length, 0)

  const pwdSetup = mockClient({ views: [baseView] })
  const pwdWriter = bindAgent(pwdSetup.client, {
    identity: 'work',
    target: 'tab-1',
    approve: async () => true,
    model: {
      async decide(): Promise<Decision> {
        return { type: 'plan', actions: [{ name: 'fill', ref: '@e2', text: '123456' }] }
      }
    }
  })
  const pwdResult = await pwdWriter.run('Enter password')
  assert.equal(pwdResult.state, 'blocked')
  assert.equal(pwdResult.message, 'USER_INPUT_REQUIRED')
})

test('审批期间表单变化（reviewId 改变）使旧审批失效且写入后要求出现新证据', async () => {
  const initial: Observed = {
    reviewId: 'rev-1',
    snapshotId: 's1',
    url: 'https://shop.example/address',
    title: 'Address',
    text: 'Current address',
    truncated: false,
    elements: [{ ref: '@e1', role: 'button', name: 'Save', disabled: false }]
  }
  const mutatedDuringApproval: Observed = { ...initial, reviewId: 'rev-2', snapshotId: 's2' }
  const afterSave: Observed = {
    ...mutatedDuringApproval,
    snapshotId: 's3',
    text: 'Current address · Address updated'
  }

  let approvals = 0
  let step = 0
  const { client, dispatched } = mockClient({
    views: [initial, mutatedDuringApproval, mutatedDuringApproval, mutatedDuringApproval, afterSave]
  })
  const agent = bindAgent(client, {
    identity: 'work',
    target: 'tab-1',
    approve: async () => {
      approvals++
      return true
    },
    model: {
      async decide(): Promise<Decision> {
        step++
        if (step <= 2) return { type: 'plan', actions: [{ name: 'click', ref: '@e1' }] }
        if (step === 3) {
          // 拿写入前已有的旧文本冒充证据应被拒绝
          return { type: 'done', result: 'Saved', evidence: 'Current address' }
        }
        return { type: 'done', result: 'Saved', evidence: 'Address updated' }
      }
    }
  })

  const res = await agent.run('Save address')
  assert.equal(res.state, 'done')
  assert.equal(res.verification, 'changed')
  assert.equal(approvals, 2)
  assert.equal(dispatched.length, 1, '旧审批失效后不应下发第一次计划，最终只应提交一次')
})

test('回执为首步 STALE_SNAPSHOT 时自动重观察，结果未知时停止防止重发', async () => {
  const v1: Observed = {
    reviewId: 'r1',
    snapshotId: 's1',
    url: 'https://shop.example/pay',
    title: 'Pay',
    text: 'Confirm payment',
    truncated: false,
    elements: [{ ref: '@e1', role: 'button', name: 'Pay now', disabled: false }]
  }
  const v2: Observed = { ...v1, snapshotId: 's2', text: 'Confirm payment · Paid' }

  let plans = 0
  const staleCase = mockClient({
    views: [v1, v1, v1, v1, v2],
    async plan() {
      plans++
      if (plans === 1) throw Error('BRIDGE_TIMEOUT')
      return { state: 'done' }
    },
    async receipt() {
      return { state: 'stopped', step: 1, reason: 'STALE_SNAPSHOT' }
    }
  })
  let calls = 0
  const recovered = await bindAgent(staleCase.client, {
    identity: 'work',
    target: 'tab-1',
    approve: async () => true,
    model: {
      async decide(): Promise<Decision> {
        calls++
        return calls <= 2
          ? { type: 'plan', actions: [{ name: 'click', ref: '@e1' }] }
          : { type: 'done', result: 'Paid', evidence: 'Paid' }
      }
    }
  }).run('Pay')
  assert.equal(recovered.state, 'done')
  assert.equal(plans, 2)

  const unknownCase = mockClient({
    views: [v1, v1],
    async plan() {
      throw Error('BRIDGE_DISCONNECTED')
    },
    async receipt() {
      return { state: 'unknown' }
    }
  })
  const halted = await bindAgent(unknownCase.client, {
    identity: 'work',
    target: 'tab-1',
    approve: async () => true,
    model: {
      async decide(): Promise<Decision> {
        return { type: 'plan', actions: [{ name: 'click', ref: '@e1' }] }
      }
    }
  }).run('Pay')
  assert.equal(halted.state, 'blocked')
  assert.equal(halted.message, 'ACTION_OUTCOME_UNKNOWN')
})

test('SkillRecorder 脱敏录制与 replaySkill 参数化回放及上下文变更阻断', async () => {
  const before: Observed = {
    reviewId: 'r1',
    snapshotId: 's1',
    url: 'https://crm.example/profile?user=alice',
    title: 'Profile',
    text: 'Edit shipping address',
    truncated: false,
    elements: [
      { ref: '@e1', role: 'textbox', name: 'Recipient address', disabled: false },
      { ref: '@e2', role: 'button', name: 'Update profile', disabled: false }
    ]
  }
  const afterFirst: Observed = { ...before, snapshotId: 's2', text: 'Saved: Secret Road 1' }

  let turn = 0
  const recordSetup = mockClient({ views: [before, before, afterFirst] })
  const recorded = await bindAgent(recordSetup.client, {
    identity: 'work',
    target: 'tab-1',
    recordSkill: true,
    approve: async () => true,
    model: {
      async decide(): Promise<Decision> {
        turn++
        return turn === 1
          ? {
              type: 'plan',
              actions: [
                { name: 'fill', ref: '@e1', text: 'Secret Road 1' },
                { name: 'click', ref: '@e2' }
              ]
            }
          : { type: 'done', result: 'Updated', evidence: 'Saved: Secret Road 1' }
      }
    }
  }).run('Update address')

  assert.equal(recorded.state, 'done')
  assert.ok(recorded.skill)
  const serialized = JSON.stringify(recorded.skill)
  assert.ok(!serialized.includes('Secret Road 1'), '不得保留原始输入值')
  assert.ok(!serialized.includes('Recipient address'), '不得保留控件明文标签')
  assert.ok(!serialized.includes('/profile'), '不得保留路径明文')
  assert.ok(!serialized.includes('alice'), '不得保留查询参数')

  // 在元素引用编号改变的新页面上换参回放
  const renumbered: Observed = {
    ...before,
    snapshotId: 's10',
    elements: [
      { ref: '@e9', role: 'textbox', name: 'Recipient address', disabled: false },
      { ref: '@e10', role: 'button', name: 'Update profile', disabled: false }
    ]
  }
  const afterReplay: Observed = { ...renumbered, snapshotId: 's11', text: 'Saved: New Ave 99' }
  const replaySetup = mockClient({
    views: [renumbered, renumbered, renumbered, renumbered, afterReplay, afterReplay]
  })
  const replayed = await bindAgent(replaySetup.client, {
    identity: 'work',
    target: 'tab-1',
    origin: recorded.skill.origin,
    approve: async () => true,
    model: replaySkill(recorded.skill, ['New Ave 99'], 'Saved: New Ave 99')
  }).run('Replay address update')
  assert.equal(replayed.state, 'done')
  assert.deepEqual(replaySetup.dispatched, [
    [{ name: 'fill', args: { ref: '@e9', snapshotId: 's10', text: 'New Ave 99' } }],
    [{ name: 'click', args: { ref: '@e10', snapshotId: 's10' } }]
  ])

  // 页面路径变化时拒绝盲目回放
  const wrongPath: Observed = { ...renumbered, url: 'https://crm.example/billing' }
  const blockedSetup = mockClient({ views: [wrongPath] })
  const blockedReplay = await bindAgent(blockedSetup.client, {
    identity: 'work',
    target: 'tab-1',
    origin: recorded.skill.origin,
    approve: async () => true,
    model: replaySkill(recorded.skill, ['New Ave 99'], 'Saved: New Ave 99')
  }).run('Replay on wrong page')
  assert.equal(blockedReplay.state, 'blocked')
  assert.equal(blockedReplay.message, 'SKILL_CONTEXT_CHANGED')
  assert.equal(blockedSetup.dispatched.length, 0)
})

test('delegations 仅消费最新用户转写并在修改目标前先暂停任务', async () => {
  const packets: Record<string, unknown>[] = []
  const events: string[] = []
  let finishTask!: (summary: string) => void
  const router = delegations(
    'openai',
    {
      confirm: async (goal) => {
        events.push('confirm:' + goal)
        return true
      },
      start: (goal) => {
        events.push('start:' + goal)
        return new Promise<string>((resolve) => {
          finishTask = resolve
        })
      },
      update: (goal) => {
        events.push('update:' + goal)
      },
      pause: () => {
        events.push('pause')
      },
      cancel: () => {
        events.push('cancel')
      }
    },
    (packet) => packets.push(packet)
  )

  router.receive({ type: 'session.input_transcript.delta', delta: '查看订单', end_ms: 100 })
  router.receive({
    type: 'session.delegation.created',
    offset_ms: 100,
    delegation: { id: 'del-1', target: 'client' }
  })
  await new Promise((r) => setImmediate(r))
  assert.deepEqual(events, ['confirm:查看订单', 'start:查看订单'])

  router.receive({ type: 'session.input_transcript.delta', delta: '只看最近一笔', end_ms: 250 })
  router.receive({
    type: 'session.delegation.created',
    offset_ms: 250,
    delegation: { id: 'del-2', target: 'client' }
  })
  await new Promise((r) => setImmediate(r))
  assert.deepEqual(events, [
    'confirm:查看订单',
    'start:查看订单',
    'pause',
    'confirm:只看最近一笔',
    'update:只看最近一笔'
  ])

  finishTask('Task status: done')
  await new Promise((r) => setImmediate(r))
  assert.equal(packets.at(-1)?.delegation_id, 'del-2')
  assert.equal(packets.at(-1)?.content, 'Task status: done')
})

test('connectMiniCPM 拦截非回环地址并安全编码完整 16kHz Float32 音频块而不栈溢出', async () => {
  const chunks: unknown[] = []
  assert.throws(
    () =>
      connectMiniCPM({
        origin: 'wss://remote.example:8443',
        onResult: (chunk) => chunks.push(chunk)
      }),
    /INVALID_LOCAL_ORIGIN/
  )

  const originalWebSocket = globalThis.WebSocket
  const sentFrames: string[] = []
  let socketClosed = false
  class FakeWebSocket {
    static readonly OPEN = 1
    readyState = FakeWebSocket.OPEN
    bufferedAmount = 0
    url: URL
    onclose: (() => void) | null = null
    onerror: (() => void) | null = null
    onmessage: ((ev: { data: string }) => void) | null = null
    constructor(url: URL) {
      this.url = url
      queueMicrotask(() => {
        this.onmessage?.({ data: JSON.stringify({ type: 'queue_done' }) })
      })
    }
    send(payload: string): void {
      sentFrames.push(payload)
      const parsed = JSON.parse(payload) as { type: string }
      if (parsed.type === 'prepare') {
        queueMicrotask(() => {
          this.onmessage?.({ data: JSON.stringify({ type: 'prepared' }) })
        })
      } else if (parsed.type === 'stop') {
        queueMicrotask(() => {
          this.onmessage?.({ data: JSON.stringify({ type: 'stopped' }) })
        })
      }
    }
    close(): void {
      socketClosed = true
    }
  }

  globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket
  try {
    const session = connectMiniCPM({
      origin: 'ws://127.0.0.1:8080',
      onResult: (chunk) => chunks.push(chunk)
    })
    await session.ready

    const samples = new Float32Array(16000)
    for (let i = 0; i < samples.length; i++) samples[i] = Math.sin(i / 25)
    session.send(samples)

    const chunkMsg = JSON.parse(sentFrames.at(-1)!) as { type: string; audio: string }
    assert.equal(chunkMsg.type, 'audio_chunk')
    const expected = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).toString(
      'base64'
    )
    assert.equal(chunkMsg.audio, expected)

    session.close()
    assert.equal(await session.closed, true)
    assert.equal(socketClosed, true)
  } finally {
    globalThis.WebSocket = originalWebSocket
  }
})

test('多轮会话 conversation 自动保留最近 8 轮并透传至模型决策消息', async () => {
  const view: Observed = {
    reviewId: 'r1',
    snapshotId: 's1',
    url: 'https://shop.example/orders',
    title: 'Orders',
    text: 'Order #9001 Air ¥1299',
    truncated: false,
    elements: []
  }
  const historyTurns: PriorTurn[] = Array.from({ length: 10 }, (_, idx) => ({
    goal: `第 ${idx + 1} 轮提问`,
    state: 'done',
    message: `第 ${idx + 1} 轮回答`
  }))

  let captured: TaskContext | undefined
  const progresses: Array<{ type: string; detail?: string }> = []
  const { client } = mockClient({ views: [view, view] })
  const agent = bindAgent(client, {
    identity: 'work',
    target: 'tab-1',
    conversation: historyTurns,
    onProgress: (event) => progresses.push({ type: event.type, detail: event.detail }),
    model: {
      async decide(ctx: TaskContext): Promise<Decision> {
        captured = ctx
        return { type: 'done', result: '¥1299', evidence: 'Order #9001 Air ¥1299' }
      }
    }
  })

  const res = await agent.run('那这笔订单多少钱？')
  assert.equal(res.state, 'done')
  assert.deepEqual(progresses, [
    { type: 'observe', detail: undefined },
    { type: 'decision', detail: '/orders · 0' }
  ])
  assert.ok(captured?.conversation)
  assert.equal(captured.conversation.length, 8)
  assert.equal(captured.conversation[0].goal, '第 3 轮提问')
  assert.equal(captured.conversation[7].goal, '第 10 轮提问')

  const [, userMsg] = decisionMessages(captured)
  const payload = JSON.parse(userMsg.content) as { conversation?: PriorTurn[]; goal: string }
  assert.equal(payload.conversation?.length, 8)
  assert.equal(payload.goal, '那这笔订单多少钱？')
})

test('HITL ask 问答恢复与受审批保护的跨站 navigate 导航闭环', async () => {
  const ianaView: Observed = {
    reviewId: 'r-iana',
    snapshotId: 's-iana',
    url: 'https://www.iana.org/domains/reserved',
    title: 'Example Domains',
    text: 'IANA Example Domains',
    truncated: false,
    elements: []
  }
  const baiduView: Observed = {
    reviewId: 'r-baidu',
    snapshotId: 's-baidu',
    url: 'https://www.baidu.com/',
    title: '百度一下',
    text: '今日热点：AI Agent 桌面浏览器体验升级',
    truncated: false,
    elements: [{ ref: '@e1', role: 'textbox', name: '搜索框', disabled: false }]
  }

  let watchCalls = 0
  const loadingErr = Object.assign(new Error('PAGE_LOADING'), { code: 'PAGE_LOADING' })
  const staleErr = Object.assign(new Error('STALE_CURSOR'), { code: 'STALE_CURSOR' })
  const setup = mockClient({
    views: [ianaView, ianaView, baiduView, baiduView],
    observeErrorOnce: loadingErr,
    watchPage(_args, { signal }) {
      watchCalls++
      if (watchCalls === 1) return Promise.reject(staleErr)
      if (watchCalls === 2) return Promise.reject(loadingErr)
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      )
    }
  })
  const approvedActions: unknown[] = []
  const askedQuestions: string[] = []
  let turn = 0

  const agent = bindAgent(setup.client, {
    identity: 'demo-user',
    target: 'tab-1',
    origin: 'https://www.iana.org',
    ask: async (question) => {
      askedQuestions.push(question)
      return '确认，请跳转到百度继续'
    },
    approve: async (actions) => {
      approvedActions.push(actions)
      return true
    },
    model: {
      async decide(ctx: TaskContext): Promise<Decision> {
        turn++
        if (turn === 1) {
          return { type: 'ask', question: '当前是 IANA 页面，确认跳转到百度吗？' }
        }
        if (turn === 2) {
          assert.ok(ctx.history.some((h) => h.includes('确认，请跳转到百度继续')))
          return { type: 'plan', actions: [{ name: 'navigate', url: 'https://www.baidu.com' }] }
        }
        return {
          type: 'done',
          result: '已跳转到百度并获取今日热点',
          evidence: '今日热点：AI Agent 桌面浏览器体验升级'
        }
      }
    }
  })

  const res = await agent.run('去百度，搜索一下今日热点')
  assert.equal(res.state, 'done')
  assert.equal(res.verification, 'observed')
  assert.deepEqual(askedQuestions, ['当前是 IANA 页面，确认跳转到百度吗？'])
  assert.deepEqual(setup.navigated, [])
  assert.deepEqual(setup.created, ['https://www.baidu.com/'])
  assert.equal(approvedActions.length, 1)
})

test('PromptCacheThread 保持前缀字节级不可变，并在超出上下文上限时触发分代压缩且不卡 20 步', async () => {
  assert.equal(DEFAULT_MAX_CONTEXT_TOKENS, 200_000)

  const thread = new PromptCacheThread({
    systemPrompt: 'SYSTEM_CONST',
    maxContextTokens: 4_096,
    keepRecentPairs: 2
  })

  const stat1 = thread.appendObservation({
    step: 1,
    revision: 0,
    goal: '探索热点',
    url: 'https://www.baidu.com/',
    text: '热点A '.repeat(120),
    elements: [{ ref: '@e1', role: 'link', name: '热点A', disabled: false }],
    changes: [],
    events: [],
    maxActions: 5
  })
  assert.equal(stat1.compacted, false)
  thread.appendAssistantDecision('{"type":"scroll","y":480}')
  const snapshotAfterStep1 = JSON.stringify(thread.buildMessages())

  const stat2 = thread.appendObservation({
    step: 2,
    revision: 0,
    goal: '探索热点',
    url: 'https://www.baidu.com/',
    text: '热点B '.repeat(120),
    elements: [{ ref: '@e2', role: 'link', name: '热点B', disabled: false }],
    changes: ['page'],
    events: ['Dispatched scroll'],
    maxActions: 5
  })
  assert.equal(stat2.compacted, false)
  // Prefix messages [0..2] MUST remain byte-for-byte identical for Prompt Cache hits
  const msgsStep2 = thread.buildMessages()
  assert.equal(JSON.stringify(msgsStep2.slice(0, 3)), snapshotAfterStep1)
  thread.appendAssistantDecision('{"type":"scroll","y":480}')

  // Push large observations until exceeding the 4096-token budget -> triggers cache-safe epoch compaction
  let compactedOnce = false
  for (let s = 3; s <= 10; s++) {
    const st = thread.appendObservation({
      step: s,
      revision: 0,
      goal: '探索热点',
      url: `https://www.baidu.com/p${s}`,
      text: `第 ${s} 页长内容 `.repeat(350),
      elements: [],
      changes: ['document'],
      events: [`Visited page ${s}`],
      maxActions: 5
    })
    thread.appendAssistantDecision('{"type":"wait"}')
    if (st.compacted) {
      compactedOnce = true
      assert.ok(st.afterTokens < st.beforeTokens, '压缩后 token 数显著下降')
    }
  }
  assert.equal(compactedOnce, true)
  assert.ok(thread.epoch >= 1)
  assert.ok(thread.summary?.includes('Visited:'))

  // Verify bindAgent runs past the old 20-step ceiling without hitting STEP_LIMIT
  const view: Observed = {
    reviewId: 'r-explore',
    snapshotId: 's-explore',
    url: 'https://www.baidu.com/',
    title: '百度热搜',
    text: '1. 2026科技创新突破  2. 新能源出海增长',
    truncated: false,
    elements: [
      { ref: '@e1', role: 'textbox', name: '搜索输入框', disabled: false },
      { ref: '@e2', role: 'button', name: '百度一下', disabled: false },
      { ref: '@e3', role: 'button', name: '确认支付 ¥199', disabled: false }
    ]
  }

  const sampleCtx: TaskContext = {
    completedPlans: 0,
    revision: 0,
    recoveries: 0,
    goal: '搜索',
    url: 'https://www.baidu.com/',
    text: view.text ?? '',
    elements: view.elements,
    history: [],
    changes: []
  }
  assert.equal(
    isHighRiskPlan(
      [
        { name: 'fill', ref: '@e1', text: '今日热点' },
        { name: 'click', ref: '@e2' }
      ],
      sampleCtx
    ),
    false,
    '常规搜索输入与点击在替我批准模式下应判定为低风险自动放行'
  )
  assert.equal(
    isHighRiskPlan([{ name: 'click', ref: '@e3' }], sampleCtx),
    true,
    '支付按钮点击在替我批准模式下应识别为高风险并要求人工确认'
  )

  const setup = mockClient({ views: [view] })
  let count = 0
  const seenPrefixes: string[] = []
  const agent = bindAgent(setup.client, {
    identity: 'demo-user',
    target: 'tab-1',
    approve: async () => true,
    model: {
      async decide(): Promise<Decision> {
        throw Error('should call decideMessages when present')
      },
      async decideMessages(messages: ChatMessage[]) {
        count++
        seenPrefixes.push(JSON.stringify(messages.slice(0, 3)))
        if (count < 25) {
          return {
            decision: { type: 'plan', actions: [{ name: 'scroll', y: 320 }] },
            rawContent: '{"type":"plan","actions":[{"name":"scroll","y":320}]}',
            promptTokens: 1000 + count * 100,
            completionTokens: 24,
            cacheHitTokens: count === 1 ? 0 : 900 + (count - 1) * 100
          }
        }
        return {
          decision: {
            type: 'done',
            result: '今日热点：1. 2026科技创新突破；2. 新能源出海增长',
            evidence: '2026科技创新突破...新能源出海增长'
          },
          rawContent: '{"type":"done","result":"ok","evidence":"2026科技创新突破"}',
          promptTokens: 3600,
          completionTokens: 40,
          cacheHitTokens: 3400
        }
      }
    }
  })
  const res = await agent.run('你自己探索一下，今日有什么热点')
  assert.equal(res.state, 'done')
  assert.equal(count, 25, '能够顺畅超过原 20 步限制完成多步探索')
  assert.ok(res.usage)
  assert.equal(res.usage.requests, 25)
  assert.equal(res.usage.maxContextTokens, 200_000)
  assert.equal(res.usage.contextTokens, 3640)
  assert.ok(res.usage.cacheHitTokens > res.usage.cacheMissTokens, '多步探索缓存命中率高')
  assert.ok(
    seenPrefixes.slice(1).every((p) => p === seenPrefixes[1]),
    '同一缓存世代内前缀消息完全保持字节一致'
  )
})

test('tool previews include the file location, preserve Unicode and bound serialized results', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'personae-results-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const results = new ToolResults(dir)
  const input = { url: 'https://example.org', text: '', elements: [] }
  input.text = 'a'.repeat(3000 - JSON.stringify(input).length)
  assert.deepEqual(await results.preview(input), input)
  assert.deepEqual(readdirSync(dir), [])
  const large = {
    ...input,
    text: input.text + '😀"\n'.repeat(1600),
    elements: Array.from({ length: 135 }, (_, i) => ({
      ref: '@e' + i,
      name: 'entry ' + i,
      role: 'button',
      disabled: false
    }))
  }
  const pages = []
  for (;;) {
    const page = await results.preview(large)
    assert.ok(JSON.stringify(page).length <= 3000)
    assert.ok(page.fullResultPath?.startsWith(dir))
    assert.equal(page.text, page.text.toWellFormed())
    pages.push(page)
    if (!page.hasMore) break
    results.readNext()
  }
  assert.equal(pages.map((page) => page.text).join(''), large.text)
  assert.deepEqual(
    pages.flatMap((page) => page.elements),
    large.elements
  )
  assert.equal(readdirSync(dir).length, 1)
  assert.deepEqual(JSON.parse(readFileSync(pages[0].fullResultPath!, 'utf8')), large)
  assert.throws(() => results.readNext(), /INVALID_DECISION/)
})

test('a model can read the next result page without requesting a filesystem path', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'personae-agent-results-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const view = {
    snapshotId: 's1',
    url: 'https://example.org/page?private=test',
    title: 'Demo',
    text: 'A'.repeat(4000) + 'Visible proof',
    elements: [],
    truncated: false
  }
  const setup = mockClient({ views: [view] })
  let count = 0
  const agent = bindAgent(setup.client, {
    toolResultDir: dir,
    identity: 'a',
    target: 'tab-1',
    maxSteps: 3,
    model: {
      async decide(): Promise<Decision> {
        throw Error('unexpected')
      },
      async decideMessages(messages) {
        const data = JSON.parse(String(messages.at(-1)?.content))
        assert.ok(data.fullResultPath.startsWith(dir))
        assert.ok(!readFileSync(data.fullResultPath, 'utf8').includes('private=test'))
        const decision =
          ++count === 1
            ? parseDecision({ type: 'read' })
            : parseDecision({ type: 'done', result: 'Done', evidence: 'Visible proof' })
        if (count === 1) assert.equal(data.hasMore, true)
        else assert.ok(data.text.endsWith('Visible proof'))
        return { decision, rawContent: JSON.stringify(decision) }
      }
    }
  })
  assert.equal((await agent.run('Find proof')).state, 'done')
  assert.equal(count, 2)
  assert.equal(setup.dispatched.length, 0)
})
