import { Agent, request } from 'node:http'
import { diagnostic as describe } from './diagnostics.mjs'
import type { Batch, Commands, Parallel, Plan, Scenario, ToolName } from './commands.mjs'
export type * from './commands.mjs'
import { randomUUID } from 'node:crypto'
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import {
  catalog as tools,
  validateArgs,
  collectArgs,
  planNames,
  planLimits,
  parallelLimits
} from './catalog.mjs'
export const catalog: ReadonlyArray<{
  name: ToolName
  group: string
  description: string
  inputSchema: Record<string, unknown>
}> = tools
export function diagnostic(err: Error): { error: string; code: string; hint?: string } {
  return describe(err)
}

const here = dirname(fileURLToPath(import.meta.url))
export const version: string = JSON.parse(
  readFileSync(
    join(here, existsSync(join(here, 'mcp-version.json')) ? 'mcp-version.json' : 'package.json'),
    'utf8'
  )
).version

const APP_NAME_CANDIDATES = [
  'Personae',
  'personae',
  'MultiIdentityBrowser',
  'multi-identity-browser',
  'el-test'
]

function userDataBase(): string {
  return process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Application Support')
    : process.platform === 'win32'
      ? process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
      : process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
}

// 环境变量覆盖。PERSONAE_* 是当前前缀，MIB_* 是改名前的旧前缀，
// 保留是为了不破坏已经写好的配置。
function envOverride(name: string): string | undefined {
  return process.env[`PERSONAE_${name}`] || process.env[`MIB_${name}`]
}

function findBridge(): string {
  const explicit = envOverride('BRIDGE_FILE')
  if (explicit) return explicit

  const base = userDataBase()
  const custom = envOverride('APP_NAME')
  const names = custom ? [custom, ...APP_NAME_CANDIDATES] : APP_NAME_CANDIDATES

  const found = []
  for (const n of names) {
    const f = join(base, n, 'agent-bridge.json')
    if (existsSync(f)) found.push(f)
  }

  // 优先选进程仍存活的那个。
  //
  // 为什么需要这一步：改过 productName / package.json name 之后，旧目录名下的
  // 发现文件不会被自动清掉。若只按固定顺序取第一个存在的，就可能连到一个
  // 已退出的 app（bridge 端口早已释放），表现为工具全部超时或返回空。
  // 发现文件里记了 pid，用 kill(pid, 0) 做零成本存活探测。
  for (const f of found) {
    try {
      const { pid } = JSON.parse(readFileSync(f, 'utf8'))
      if (typeof pid === 'number') {
        process.kill(pid, 0) // 不发信号，只探测进程是否存在
        return f
      }
    } catch {
      /* 进程已退出或文件损坏，试下一个 */
    }
  }

  // 都不存活时返回第一个存在的（让 readBridge 报出带上下文的错误），
  // 一个都没有则返回首选路径
  return found[0] ?? join(base, names[0], 'agent-bridge.json')
}

function readBridge(file = findBridge()): { bridgeUrl: string; token: string } {
  let info
  try {
    info = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    throw new Error('NO_BRIDGE: Discovery file unavailable.')
  }
  if (
    !info ||
    typeof info.bridgeUrl !== 'string' ||
    !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(info.bridgeUrl) ||
    Number(info.bridgeUrl.split(':').at(-1)) > 65535 ||
    typeof info.token !== 'string' ||
    !info.token ||
    /[\r\n]/.test(info.token)
  ) {
    throw new Error('INVALID_BRIDGE: Start Personae v0.3 or later.')
  }
  return info
}

const guide = {
  agents:
    'Delegate independent tasks on explicit tabs. Keep the same lease. Check agent_status before release. Follow up with message_agent or interrupt_agent.',
  scenario:
    'Check doctor.capabilities.scenario=1. Call run_scenario with {"runId":"orders-1","scenario":{"name":"Orders","roles":{"shop":{"identity":"work","target":"tab-1"},"buyer":{"identity":"test","target":"tab-2"}},"steps":[{"id":"read","role":"shop","commands":[{"name":"get_text","args":{"ref":"#order"},"as":"number"}]},{"id":"verify","role":"buyer","dependsOn":["read"],"commands":[{"name":"wait_for","args":{"text":"${read.number}"}}]}]}}. Use distinct open IDs. Independent roles run concurrently. Step alternatives: commands or skillId with params. Use ${input.key} from scenario.inputs for form values. Omit inputs before saving. Use same client and runId for get_scenario and control_scenario. Check unverified actions on the page.',
  parallel:
    'Check doctor.capabilities.parallel=1. Try {"identities":["work","team"],"runId":"daily-1","commands":[{"name":"get_text","args":{"ref":"h1"},"as":"title"}]}. Use open IDs. Supply targets by ID for multiple tabs, interactions or pagination. Use a fresh runId. No snapshot refs. A templateId loads a saved query from identities[0] for same-origin pages. Check each result. Use parallel_status or parallel_cancel with the same client and runId. Optionally pass identities to cancel only a subset.',
  plan: 'Check doctor.capabilities.plan first. Call act with mode "plan", identity ID, target tabId, unique runId and commands. Reads need as. Attach expect:{ok:{selector:"#ready"}} to a trigger and immediately follow with {name:"get_text",when:"ok",args:{ref:"#status"},as:"status"}. Require a fresh, unique match. Inspect state and unverified steps. Use plan_receipt after interruption. Never replay uncertain writes.',
  collect:
    'In plan mode use {name:"collect",as:"review",args:{rows:"tr[data-id]",key:"data-id",where:{field:"data-state",equals:"review"},reduce:"countDistinct"}}. Counts visible DOM rows by unique key. For pages:{next,cursor,end,max}, supply version and total selectors (stable dataset version and unfiltered distinct count). Numeric cursors start at 1. Partial results are not totals.',
  queries:
    'Save read-only commands with save_query for this identity and origin. Only collect.where.equals may use "{{param}}". Run act in plan mode with templateId and params instead of commands. Do not persist secrets. Inspect list_queries or delete_query.',
  watch:
    'Use watch_page with the stable identity and target. Pass cursor back as since for changes. visual:true requests a JPEG. A stale cursor requires rechecking the target.',

  start:
    'doctor → list_identities → open_identity if closed → list_tabs → act → release_session. Pin the authorized identity ID and target tabId. Batch known steps. Use load_skill with section "personae" for setup.',
  snapshot:
    'Pass snapshotId with @eN. Use since for a diff. On stale references, re-observe and check the intended target before acting.',
  act: 'Use commands as [{"name":"wait_for","args":{"selector":"main"}},{"name":"get_text","args":{"ref":"main"}}]. Identity and target belong to the outer call. Use page actions only, without nested batches, files, or eval. Legacy strings need raw permission and support snapshot -i, click REF, fill REF VALUE, press KEY, open URL, get url and get text REF. Check state before retrying any failed batch.',
  sessions:
    'One writer per identity. Use acquire_session with waitMs for contention. Use request_takeover for sign-in, then check get_session_status. Always release_session when done.',
  workflows:
    'list_skills → get_skill → run_skill. Check the parameters and target. A person confirms the replay. After a failure verify completed actions before resuming from a one-based step.'
}

function loadSkill(section = ''): unknown {
  const q = section.trim().toLowerCase()
  if (q === 'browser' || q === 'agents') {
    const source = readFileSync(join(here, 'skills', 'personae', 'SKILL.md'), 'utf8')
    const rules = source.split('## Connect and run')[0]
    return q === 'browser'
      ? rules
      : {
          guide: source.split('## Delegate within a lease')[1].split('## Recovery')[0],
          tools: catalog
            .filter((t) => t.group === 'Agents')
            .map((t) => ({ name: t.name, ...t.inputSchema }))
        }
  }
  if (q === 'personae') return readFileSync(join(here, 'skills', 'personae', 'SKILL.md'), 'utf8')
  if (q === 'collect') return { guide: guide.collect, args: collectArgs }
  if (q === 'plan') return { guide: guide.plan, commands: planNames }
  if (q === 'parallel' || q === 'scenario') {
    // Reveal the full group together so a caller can cancel an active request.
    const tools = catalog
      .filter((t) =>
        q === 'scenario'
          ? t.name.endsWith('_scenario')
          : t.name === 'parallel' || t.name.startsWith('parallel_')
      )
      .map((t) => ({ name: t.name, ...t.inputSchema }))
    return { guide: guide[q], tools }
  }
  const exact = Object.hasOwn(guide, q) || catalog.some((t) => t.name === q)
  const entries = Object.entries(guide).filter(
    ([name, hint]) =>
      !q || (exact ? name === q : name.includes(q) || hint.toLowerCase().includes(q))
  )
  const tools = catalog
    .filter(
      (t) => q && ((exact ? t.name === q : t.name.includes(q)) || t.group.toLowerCase() === q)
    )
    .map((t) => ({ name: t.name, ...t.inputSchema }))
  return {
    sections: [...Object.keys(guide), 'browser', 'personae'],
    guide: Object.fromEntries(entries),
    tools
  }
}

// A dedicated loopback connection never sends the discovery token via a proxy.
// Disallow redirects, which might otherwise disclose that token.
const localAgent = new Agent({ keepAlive: true, maxFreeSockets: 4 })
function bridgeRequest(
  file: string | undefined,
  body: string | undefined,
  signal: AbortSignal
): Promise<unknown> {
  const { bridgeUrl, token } = readBridge(file)
  return new Promise((resolve, reject) => {
    const unavailable = (cause: unknown): void =>
      reject(
        new Error(
          'BRIDGE_UNAVAILABLE: ' +
            (signal.aborted ? 'Request cancelled or timed out.' : 'Local connection failed.'),
          { cause }
        )
      )
    const req = request(
      bridgeUrl + (body ? '/command' : '/info'),
      {
        agent: localAgent,
        method: body ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        signal
      },
      async (response) => {
        try {
          response.setEncoding('utf8')
          let raw = ''
          for await (const chunk of response) raw += chunk
          const payload = JSON.parse(raw)
          if (response.statusCode !== 200 || payload.error) {
            reject(new Error(payload.error || 'BRIDGE_HTTP_' + response.statusCode))
            return
          }
          resolve(body ? (payload.result ?? null) : payload)
        } catch (err) {
          unavailable(err)
        }
      }
    )
    req.once('error', unavailable)
    req.end(body)
  })
}

async function doctor(
  file: string | undefined,
  signal: AbortSignal
): Promise<KnownOutputs['doctor']> {
  const started = performance.now()
  const desktop = (await bridgeRequest(file, undefined, signal)) as {
    version: string
    capabilities?: Record<string, unknown> & { commands?: string[] }
  }
  if (typeof desktop.version !== 'string') throw new Error('INVALID_BRIDGE')
  const { commands, ...capabilities } = desktop.capabilities ?? {}
  return {
    connected: true,
    clientVersion: version,
    desktopVersion: desktop.version,
    capabilities,
    commands: commands?.length ?? catalog.length,
    latencyMs: Math.round(performance.now() - started),
    next:
      version === desktop.version
        ? 'list_identities'
        : 'Versions differ. Use the client bundled with your desktop for a matching catalog.'
  }
}

export type PlanReceipt = {
  runId: string
  state: 'done' | 'stopped' | 'unknown' | 'partial' | 'running'
  outcome?: string
  step: number
  reason?: string
  unverified?: number[]
}
export type PlanResult = PlanReceipt & { data: Record<string, unknown>; replayed?: boolean }
export type ParallelItem = Partial<Omit<PlanReceipt, 'state'>> & {
  identity: string
  target?: string
  data?: Record<string, unknown>
  state: PlanReceipt['state'] | 'queued' | 'cancelled' | 'skipped'
}
export type ParallelResult = {
  runId: string
  state: 'running' | 'done' | 'partial' | 'cancelled' | 'stopped'
  results: ParallelItem[]
  completed: number
  total: number
  replayed?: boolean
}
export type ScenarioRun = Pick<Scenario, 'name' | 'roles'> & {
  runId: string
  state: 'running' | 'paused' | 'done' | 'failed' | 'cancelled'
  pausedRoles: string[]
  startedAt: number
  endedAt?: number
  steps: Array<{
    id: string
    role: string
    title?: string
    action?: string
    startedAt?: number
    endedAt?: number
    state: 'queued' | 'running' | 'done' | 'failed' | 'skipped' | 'cancelled'
    reason?: string
    outcome?: string
  }>
}
export type ScenarioSummary = Pick<Scenario, 'name' | 'roles'> & { steps: number }
export type SavedQuery = { templateId: string; origin: string; params: string[] }
export type PageUpdate = {
  cursor: string
  changed: boolean
  visual: boolean
  fields?: string[]
  truncated?: boolean
  base64?: string
  mimeType?: string
  width?: number
  height?: number
}

export interface Identity {
  id: string
  name: string
  url: string | null
  isOpen: boolean
  targetId: string | null
  children: Array<{ targetId: string | null; openerTabId?: string; url: string; title: string }>
}
export interface Tab {
  tabId: string
  targetId: string | null
  title: string
  url: string
  active: boolean
  suspended: boolean
  loading?: boolean
}
export type WorkerStatus = {
  id: string
  goal: string
  target: string
  state: 'running' | 'done' | 'blocked' | 'cancelled' | 'timeout' | 'budget'
  step: number
  message?: string
  fullResultPath?: string
}
export interface SessionStatus {
  identity: string
  clientName: string
  status: 'running' | 'paused' | 'waiting_user' | 'manual'
  action: string
  startedAt: number
  expiresAt: number
  queue: number
  reason?: string
}
export interface ElementRef {
  ref: string
  role: string
  name: string
  disabled: boolean
  checked?: boolean
}
type Header = { snapshotId: string; url: string; title: string; truncated: boolean }
export type Snapshot = Header & { elements: ElementRef[]; text?: string }
export type SnapshotDiff = Header & {
  added: ElementRef[]
  removed: string[]
  changed: ElementRef[]
}
export type BrowserDialog = { type: string; message: string }
export type Interrupted = { interrupted: true; dialog: BrowserDialog }
type Action = { ok: true; dialog?: BrowserDialog } | Interrupted
export type BatchResult = { results: unknown[]; dialog?: BrowserDialog } | Interrupted

export interface KnownOutputs {
  doctor: {
    connected: true
    clientVersion: string
    desktopVersion: string
    latencyMs: number
    commands: number
    next: string
    capabilities: Record<string, unknown>
  }
  list_identities: Identity[]
  open_identity: { id: string; isOpen: true }
  identity_stats: {
    memoryKB: number
    cpu: number
    tabs: number
    suspended: number
    processes: number
  }
  check_account: {
    host: string
    status: 'signed_in' | 'signed_out' | 'unknown'
    checkedAt: number
    name?: string
    avatar?: string
  }
  spawn_agent: WorkerStatus
  agent_status: WorkerStatus[]
  message_agent: WorkerStatus
  wait_agent: WorkerStatus
  interrupt_agent: WorkerStatus
  list_tabs: Tab[]
  create_tab: Tab
  activate_tab: Tab
  close_tab: { closed: string }
  list_sessions: SessionStatus[]
  get_session_status: SessionStatus | null
  acquire_session: SessionStatus
  release_session: { released: boolean }
  request_takeover: SessionStatus
  watch_page: PageUpdate
  observe:
    | (Snapshot & {
        reviewId?: string
        readyState: string
        frames: Array<{ title: string | null; selector: string | null }>
      })
    | Interrupted
  snapshot: Snapshot | SnapshotDiff | Interrupted
  frame_snapshot: KnownOutputs['snapshot']
  get_text: string
  get_url: string
  screenshot: { base64: string; mimeType: 'image/png' } | { path: string } | Interrupted
  get_dialog: BrowserDialog | null
  handle_dialog: unknown
  navigate: string | Interrupted
  wait_for: { matched: true } | Interrupted
  click: Action
  fill: Action
  select: Action
  hover: Action
  press: Action
  scroll: { x: number; y: number } | Interrupted
  upload_file: Action
  download_file: { ok: boolean; state: string; path: string } | Interrupted
  list_skills: Array<{
    skillId: string
    title: string
    description: string
    params: string[]
    count: number
  }>
  get_skill: {
    skillId: string
    title: string
    description: string
    startUrl: string
    steps: Record<string, unknown>[]
    markdown: string
  }
  run_skill: { ok: boolean; completed: number; failedAt?: number; reason?: string }
  load_skill: string | Record<string, unknown>
  act: BatchResult | PlanResult
  plan_receipt: PlanReceipt
  parallel: ParallelResult
  parallel_status: ParallelResult
  parallel_cancel: ParallelResult
  run_scenario: ScenarioRun
  control_scenario: ScenarioRun
  save_scenario: { name: string }
  get_scenario: ScenarioRun | Scenario | ScenarioSummary[]
  save_query: SavedQuery
  list_queries: SavedQuery[]
  delete_query: { deleted: true }
  eval_js: unknown
}

export type ClientOptions = { clientName?: string; clientId?: string; bridgeFile?: string }
export type CallOptions = { signal?: AbortSignal }
export type SessionOptions = CallOptions & { waitMs?: number; ttlMs?: number }
export type WatchOptions = CallOptions & { visual?: boolean; timeoutMs?: number; limit?: number }
type Scope = 'client' | 'session' | 'tab'
type Camel<S extends string> = S extends `${infer Head}_${infer Tail}`
  ? `${Head}${Capitalize<Camel<Tail>>}`
  : S
type SessionControl = 'acquire_session' | 'release_session' | 'request_takeover'
type ScopedName = Exclude<
  { [K in ToolName]: Commands[K] extends { identity: string } ? K : never }[ToolName],
  SessionControl
>
type TabName = { [K in ScopedName]: 'target' extends keyof Commands[K] ? K : never }[ScopedName]
type Key<S extends Scope> = S extends 'client'
  ? ToolName
  : S extends 'session'
    ? ScopedName
    : TabName
type RemoveKeys<T, K extends string> = T extends unknown ? Omit<T, K> : never
type Args<S extends Scope, T> = S extends 'client'
  ? T
  : RemoveKeys<T, S extends 'session' ? 'identity' : 'identity' | 'target'>
type Input<T> =
  Record<never, never> extends T
    ? [args?: keyof T extends never ? Record<string, never> : T, options?: CallOptions]
    : [args: T, options?: CallOptions]
type ScenarioGetter = {
  (args: { runId: string }, options?: CallOptions): Promise<ScenarioRun>
  (args: { name: string }, options?: CallOptions): Promise<Scenario>
  (args?: Record<string, never>, options?: CallOptions): Promise<ScenarioSummary[]>
}
type Act<S extends Scope> = {
  (args: Args<S, Plan>, options?: CallOptions): Promise<PlanResult>
  (args: Args<S, Batch>, options?: CallOptions): Promise<BatchResult>
}
type SnapshotMethod<T> = {
  (args: T & { since: string }, options?: CallOptions): Promise<SnapshotDiff | Interrupted>
  (...input: Input<T & { since?: never }>): Promise<Snapshot | Interrupted>
  (...input: Input<T>): Promise<Snapshot | SnapshotDiff | Interrupted>
}
type Methods<S extends Scope> = {
  [K in Key<S> as Camel<K>]: K extends 'get_scenario'
    ? ScenarioGetter
    : K extends 'act'
      ? Act<S>
      : K extends 'snapshot' | 'frame_snapshot'
        ? SnapshotMethod<Args<S, Commands[K]>>
        : (...input: Input<Args<S, Commands[K]>>) => Promise<KnownOutputs[K]>
}
type Call<S extends Scope> = {
  (name: 'act', args: Args<S, Plan>, options?: CallOptions): Promise<PlanResult>
  (name: 'act', args: Args<S, Batch>, options?: CallOptions): Promise<BatchResult>
  <K extends Key<S>>(name: K, ...input: Input<Args<S, Commands[K]>>): Promise<KnownOutputs[K]>
}
export type BrowserTab = Methods<'tab'> & {
  readonly identity: string
  readonly target: string
  batch(commands: Batch['commands'], options?: CallOptions): Promise<BatchResult>
  plan(
    input: RemoveKeys<Plan, 'identity' | 'target' | 'mode'>,
    options?: CallOptions
  ): Promise<PlanResult>
  watch(options?: WatchOptions): AsyncGenerator<PageUpdate>
}
export type BrowserSession = Methods<'session'> & {
  readonly identity: string
  call: Call<'session'>
  tab(target: string): BrowserTab
  batch(
    commands: Batch['commands'],
    scope?: { target?: string; frame?: string }
  ): Promise<BatchResult>
  receipt(runId: string, options?: CallOptions): Promise<PlanReceipt>
  watch(options: WatchOptions & { target: string }): AsyncGenerator<PageUpdate>
}
export type PersonaeClient = Methods<'client'> & {
  readonly clientId: string
  withSession<T>(
    identity: string,
    work: (browser: BrowserSession) => T | Promise<T>,
    options?: SessionOptions
  ): Promise<T>
  call: {
    (name: 'get_scenario', args: { runId: string }, options?: CallOptions): Promise<ScenarioRun>
    (name: 'get_scenario', args: { name: string }, options?: CallOptions): Promise<Scenario>
    (
      name: 'get_scenario',
      args?: Record<string, never>,
      options?: CallOptions
    ): Promise<ScenarioSummary[]>
  } & Call<'client'>
}

export class PersonaeError extends Error {
  readonly code: string
  readonly hint?: string
  constructor(error: Error | string) {
    const cause = typeof error === 'string' ? new Error(error) : error
    super(cause.message, { cause })
    this.name = 'PersonaeError'
    const { code, hint } = diagnostic(cause)
    this.code = code
    this.hint = hint
  }
}

type Invoke = (
  name: ToolName,
  args?: Record<string, unknown>,
  options?: CallOptions
) => Promise<unknown>
const controls: ReadonlySet<string> = new Set<SessionControl>([
  'acquire_session',
  'release_session',
  'request_takeover'
])
const commands = catalog.map(({ name, inputSchema }) => {
  const fields = inputSchema.properties as Record<string, unknown>
  const scoped = Object.hasOwn(fields, 'identity') && !controls.has(name)
  return {
    name,
    method: name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()),
    scoped,
    tab: scoped && Object.hasOwn(fields, 'target')
  }
})
const sessionNames = new Set(commands.filter((c) => c.scoped).map((c) => c.name))

// The only dynamic mapping. Every shortcut still goes through catalog validation.
function methods<S extends Scope>(scope: S, invoke: Invoke): Methods<S> {
  const entries = commands.filter(
    (c) => scope === 'client' || (scope === 'session' ? c.scoped : c.tab)
  )
  return Object.fromEntries(
    entries.map(({ name, method }) => [
      method,
      (args?: Record<string, unknown>, options?: CallOptions) => invoke(name, args, options)
    ])
  ) as Methods<S>
}

function bindTab(session: BrowserSession, target: string): BrowserTab {
  if (typeof target !== 'string' || !target.trim())
    throw new PersonaeError('INVALID_ARGUMENT: target required')
  const call: Invoke = async (name, args = {}, options) => {
    if (Object.hasOwn(args, 'target'))
      throw new PersonaeError('INVALID_ARGUMENT: tab target is already bound')
    return (session.call as Invoke)(name, { ...args, target }, options)
  }
  const page = methods('tab', call)
  return {
    ...page,
    identity: session.identity,
    target,
    batch: (commands, options) => page.act({ commands }, options),
    plan: (input, options) => page.act({ ...input, mode: 'plan' }, options),
    watch: (options = {}) => session.watch({ ...options, target })
  }
}

// The desktop can bind a checked transport to an already-owned lease.
export function sessionFromTransport(identity: string, call: Invoke): BrowserSession {
  const session: BrowserSession = {
    ...methods('session', call),
    identity,
    call: call as Call<'session'>,
    tab: (target) => bindTab(session, target),
    // A receipt belongs to this owner, even after cancellation or release.
    receipt: (runId, options) =>
      call('plan_receipt', { runId }, options) as ReturnType<BrowserSession['receipt']>,
    async *watch({ target, visual = false, timeoutMs = 5000, signal, limit = 60 }) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
        throw new PersonaeError('INVALID_WATCH_LIMIT')
      let since: string | undefined
      for (let i = 0; i < limit; i++) {
        const update = await session.watchPage(
          { target, visual, timeoutMs, ...(since ? { since } : {}) },
          { signal }
        )
        since = update.cursor
        if (update.changed) yield update
      }
    },
    batch: (commands, scope = {}) => session.act({ ...scope, commands })
  }
  return session
}

async function scoped<T>(
  config: ClientOptions,
  identity: string,
  work: (browser: BrowserSession) => T | Promise<T>,
  options: SessionOptions = {}
): Promise<T> {
  // A new owner prevents accidentally releasing an existing caller's lease.
  const owner = createClient({ clientName: config.clientName, bridgeFile: config.bridgeFile })
  const { signal, waitMs, ttlMs } = options
  let acquired = false
  let active = true
  let result: T
  try {
    const lease = await owner.acquireSession(
      {
        identity,
        ...(waitMs !== undefined ? { waitMs } : {}),
        ...(ttlMs !== undefined ? { ttlMs } : {})
      },
      { signal }
    )
    acquired = true
    identity = lease.identity
    signal?.throwIfAborted()
    const call: Invoke = async (name, args = {}, options) => {
      if (!active) throw new PersonaeError('SESSION_ENDED')
      if (!sessionNames.has(name) || Object.hasOwn(args, 'identity'))
        throw new PersonaeError(
          'INVALID_ARGUMENT: session control and identity belong to withSession'
        )
      const requestSignal =
        signal && options?.signal
          ? AbortSignal.any([signal, options.signal])
          : (signal ?? options?.signal)
      return (owner.call as Invoke)(name, { ...args, identity }, { signal: requestSignal })
    }
    const session = sessionFromTransport(identity, call)
    session.receipt = (runId, options) => owner.planReceipt({ identity, runId }, options)
    result = await work(session)
  } catch (err) {
    active = false
    if (acquired || signal?.aborted) await owner.releaseSession({ identity }).catch(() => {})
    throw err
  }
  active = false
  try {
    await owner.releaseSession({ identity })
  } catch (err) {
    throw new PersonaeError(
      'SESSION_CLEANUP_FAILED: Task finished. Check session status before retrying. ' + String(err)
    )
  }
  return result
}

function requestTimeout(name: ToolName, args: Record<string, unknown>): number {
  if (name === 'doctor') return 4000
  if (name === 'run_scenario') return 16 * 60_000
  if (name !== 'parallel') return 120000
  const input = args as Parallel
  const slots = input.concurrency ?? parallelLimits.defaultConcurrency
  const waves = Math.ceil(input.identities.length / slots)
  return Math.max(120000, waves * (input.timeoutMs ?? planLimits.timeoutMs) + 30000)
}

/** Use one client per independent task. Calls never retry failed mutations. */
export function createClient({
  clientId = randomUUID(),
  clientName = 'Personae SDK',
  bridgeFile
}: ClientOptions = {}): PersonaeClient {
  if (typeof clientId !== 'string' || !clientId.trim() || clientId.length > 160)
    throw new PersonaeError('INVALID_ARGUMENT: clientId must be 1–160 characters')
  if (bridgeFile !== undefined && (typeof bridgeFile !== 'string' || !bridgeFile.trim()))
    throw new PersonaeError('INVALID_ARGUMENT: bridgeFile must be a local discovery file path')
  const call: Invoke = async (name, args = {}, options = {}) => {
    try {
      validateArgs(name, args)
      if (name === 'load_skill') return loadSkill(args.section as string | undefined)
      const limit = AbortSignal.timeout(requestTimeout(name, args))
      const signal = options.signal ? AbortSignal.any([limit, options.signal]) : limit
      if (name === 'doctor') return await doctor(bridgeFile, signal)
      return await bridgeRequest(
        bridgeFile,
        JSON.stringify({ name, args, clientId, clientName }),
        signal
      )
    } catch (err) {
      throw new PersonaeError(err instanceof Error ? err : String(err))
    }
  }
  return {
    ...methods('client', call),
    clientId,
    call: call as PersonaeClient['call'],
    withSession: (identity, work, options) =>
      scoped({ clientName, bridgeFile }, identity, work, options)
  }
}
