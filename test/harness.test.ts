import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { PersonaeClient, Snapshot } from '../packages/personae-mcp/client.mjs'
import { bindAgent } from '../packages/personae-harness/dist/agent.mjs'
import {
  createModel,
  replaySkill,
  type Decision,
  type TaskContext
} from '../packages/personae-harness/dist/index.mjs'
import { parseDecision } from '../packages/personae-harness/dist/model.mjs'
import { delegations } from '../packages/personae-harness/dist/live/delegation.mjs'
import { connectMiniCPM } from '../packages/personae-harness/dist/live/minicpm.mjs'

type Observed = Snapshot & { reviewId?: string }

function mockClient(options: {
  views: Observed[]
  plan?: (input: { runId?: string; commands: unknown[] }) => Promise<unknown>
  receipt?: (runId: string) => Promise<unknown>
}): { client: PersonaeClient; dispatched: unknown[][] } {
  let index = 0
  const dispatched: unknown[][] = []
  const page = {
    async observe() {
      const next = options.views[Math.min(index, options.views.length - 1)]
      index++
      return next
    },
    watchPage(_: unknown, { signal }: { signal: AbortSignal }) {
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
  const session = {
    tab: () => page,
    receipt: (runId: string) =>
      options.receipt ? options.receipt(runId) : Promise.resolve(undefined)
  }
  const client = {
    withSession: (_id: string, run: (s: unknown) => Promise<unknown>) => run(session)
  } as unknown as PersonaeClient
  return { client, dispatched }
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
