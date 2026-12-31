// Generated from sdk.mts by npm run sdk:build.
import { Agent, request } from 'node:http'
import { diagnostic as describe } from './diagnostics.mjs'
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
export const catalog = tools
export function diagnostic(err) {
  return describe(err)
}
const here = dirname(fileURLToPath(import.meta.url))
export const version = JSON.parse(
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
function userDataBase() {
  return process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Application Support')
    : process.platform === 'win32'
      ? process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
      : process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
}
// 环境变量覆盖。PERSONAE_* 是当前前缀，MIB_* 是改名前的旧前缀，
// 保留是为了不破坏已经写好的配置。
function envOverride(name) {
  return process.env[`PERSONAE_${name}`] || process.env[`MIB_${name}`]
}
function findBridge() {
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
function readBridge(file = findBridge()) {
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
function loadSkill(section = '') {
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
function bridgeRequest(file, body, signal) {
  const { bridgeUrl, token } = readBridge(file)
  return new Promise((resolve, reject) => {
    const unavailable = (cause) =>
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
async function doctor(file, signal) {
  const started = performance.now()
  const desktop = await bridgeRequest(file, undefined, signal)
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
export class PersonaeError extends Error {
  code
  hint
  constructor(error) {
    const cause = typeof error === 'string' ? new Error(error) : error
    super(cause.message, { cause })
    this.name = 'PersonaeError'
    const { code, hint } = diagnostic(cause)
    this.code = code
    this.hint = hint
  }
}
const controls = new Set(['acquire_session', 'release_session', 'request_takeover'])
const commands = catalog.map(({ name, inputSchema }) => {
  const fields = inputSchema.properties
  const scoped = Object.hasOwn(fields, 'identity') && !controls.has(name)
  return {
    name,
    method: name.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase()),
    scoped,
    tab: scoped && Object.hasOwn(fields, 'target')
  }
})
const sessionNames = new Set(commands.filter((c) => c.scoped).map((c) => c.name))
// The only dynamic mapping. Every shortcut still goes through catalog validation.
function methods(scope, invoke) {
  const entries = commands.filter(
    (c) => scope === 'client' || (scope === 'session' ? c.scoped : c.tab)
  )
  return Object.fromEntries(
    entries.map(({ name, method }) => [method, (args, options) => invoke(name, args, options)])
  )
}
function bindTab(session, target) {
  if (typeof target !== 'string' || !target.trim())
    throw new PersonaeError('INVALID_ARGUMENT: target required')
  const call = async (name, args = {}, options) => {
    if (Object.hasOwn(args, 'target'))
      throw new PersonaeError('INVALID_ARGUMENT: tab target is already bound')
    return session.call(name, { ...args, target }, options)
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
export function sessionFromTransport(identity, call) {
  const session = {
    ...methods('session', call),
    identity,
    call: call,
    tab: (target) => bindTab(session, target),
    // A receipt belongs to this owner, even after cancellation or release.
    receipt: (runId, options) => call('plan_receipt', { runId }, options),
    async *watch({ target, visual = false, timeoutMs = 5000, signal, limit = 60 }) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
        throw new PersonaeError('INVALID_WATCH_LIMIT')
      let since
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
async function scoped(config, identity, work, options = {}) {
  // A new owner prevents accidentally releasing an existing caller's lease.
  const owner = createClient({ clientName: config.clientName, bridgeFile: config.bridgeFile })
  const { signal, waitMs, ttlMs } = options
  let acquired = false
  let active = true
  let result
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
    const call = async (name, args = {}, options) => {
      if (!active) throw new PersonaeError('SESSION_ENDED')
      if (!sessionNames.has(name) || Object.hasOwn(args, 'identity'))
        throw new PersonaeError(
          'INVALID_ARGUMENT: session control and identity belong to withSession'
        )
      const requestSignal =
        signal && options?.signal
          ? AbortSignal.any([signal, options.signal])
          : (signal ?? options?.signal)
      return owner.call(name, { ...args, identity }, { signal: requestSignal })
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
function requestTimeout(name, args) {
  if (name === 'doctor') return 4000
  if (name === 'run_scenario') return 16 * 60_000
  if (name !== 'parallel') return 120000
  const input = args
  const slots = input.concurrency ?? parallelLimits.defaultConcurrency
  const waves = Math.ceil(input.identities.length / slots)
  return Math.max(120000, waves * (input.timeoutMs ?? planLimits.timeoutMs) + 30000)
}
/** Use one client per independent task. Calls never retry failed mutations. */
export function createClient({
  clientId = randomUUID(),
  clientName = 'Personae SDK',
  bridgeFile
} = {}) {
  if (typeof clientId !== 'string' || !clientId.trim() || clientId.length > 160)
    throw new PersonaeError('INVALID_ARGUMENT: clientId must be 1–160 characters')
  if (bridgeFile !== undefined && (typeof bridgeFile !== 'string' || !bridgeFile.trim()))
    throw new PersonaeError('INVALID_ARGUMENT: bridgeFile must be a local discovery file path')
  const call = async (name, args = {}, options = {}) => {
    try {
      validateArgs(name, args)
      if (name === 'load_skill') return loadSkill(args.section)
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
    call: call,
    withSession: (identity, work, options) =>
      scoped({ clientName, bridgeFile }, identity, work, options)
  }
}
