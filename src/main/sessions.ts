import { forgetQueries } from './saved-query'
import { dashboardChanged } from './events'
import { app, Notification } from 'electron'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Dashboard, Permissions, Trace } from '../shared/sessions'
import { accountList, checkAccount, forgetAccounts, markAccount, watchAccounts } from './accounts'
import { identityManager } from './identity'
import { Leases } from './leases'
import { onRecordingEnd } from './recorder'
import { remoteSessionChanged, disconnectRemote } from './remote'

type Args = Record<string, unknown>
type Execute = (guard: () => void, signal?: AbortSignal) => Promise<unknown>
const leases = new Leases((id, state) => {
  identityManager.setToolbar(id, state)
  remoteSessionChanged(id, state)
  dashboardChanged()
})
const permissions = new Map<string, Permissions>()
const trace: Trace[] = []
const recordingLocks = new Set<string>()
const settingsPath = (): string => join(app.getPath('userData'), 'agent-permissions.json')
const defaults: Permissions = { enabled: true, raw: false, files: false }
let invalidSettings = false

function readPolicy(value: Args): Permissions {
  if (
    typeof value.enabled !== 'boolean' ||
    typeof value.files !== 'boolean' ||
    typeof value.raw !== 'boolean'
  )
    throw Error('INVALID_PERMISSIONS')
  return { enabled: value.enabled, files: value.files, raw: value.raw }
}

function policy(id: string): Permissions {
  return permissions.get(id) ?? (invalidSettings ? { ...defaults, enabled: false } : defaults)
}

export function ownerSignal(id: string, client: string): AbortSignal {
  return leases.ownerSignal(id, client)
}

export function isAgentEnabled(id: string): boolean {
  return policy(id).enabled
}

function setPolicy(id: string, value: Permissions | null): void {
  if (invalidSettings) throw Error('CORRUPT_PERMISSIONS: ' + settingsPath())
  const next = new Map(permissions)
  if (value) next.set(id, value)
  else next.delete(id)
  const file = settingsPath()
  writeFileSync(file + '.tmp', JSON.stringify(Object.fromEntries(next)), { mode: 0o600 })
  renameSync(file + '.tmp', file)
  if (value) permissions.set(id, value)
  else permissions.delete(id)
  dashboardChanged()
  if (!value?.enabled) disconnectRemote(id)
  leases.cancelQueue(id)
  if (leases.state(id)?.status === 'running') leases.release(id, 'local')
}

// Permissions are checked before acquiring and again on grant (a request may
// have waited while the user revoked access). Batches cannot loosen policy.
function authorize(name: string, args: Args, p: Permissions): void {
  if (!p.enabled) throw Error('AGENT_DISABLED')
  if (name === 'eval_js' && !p.raw) throw Error('RAW_PERMISSION_REQUIRED')
  if (
    !p.files &&
    (name === 'upload_file' || name === 'download_file' || (name === 'screenshot' && args.path))
  )
    throw Error('FILE_PERMISSION_REQUIRED')
  if (name !== 'act') return
  if (args.mode === 'plan' && args.templateId && !args.commands) return // read-only templates validated on expansion
  if (!Array.isArray(args.commands)) throw Error('INVALID_COMMANDS')
  for (const item of args.commands) {
    if (typeof item === 'string') {
      if (!p.raw) throw Error('RAW_PERMISSION_REQUIRED')
      if (!p.files && /\b(?:upload|download|screenshot)\b/i.test(item))
        throw Error('FILE_PERMISSION_REQUIRED')
    } else {
      if (typeof item?.name !== 'string' || item.name === 'act') throw Error('INVALID_COMMAND')
      authorize(item.name, item.args ?? item, p)
    }
  }
}

function notify(id: string, body: string): void {
  if (!Notification.isSupported()) return
  const identity = identityManager.list().find((i) => i.id === id)
  if (!identity) return
  const note = new Notification({ title: 'Personae · ' + identity.name, body })
  note.on('click', () => {
    void identityManager.openWindow(id).catch(() => undefined)
  })
  note.show()
}

export function setupSessions(): void {
  try {
    if (existsSync(settingsPath())) {
      const saved = JSON.parse(readFileSync(settingsPath(), 'utf8'))
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw Error('INVALID_POLICY')
      for (const [id, p] of Object.entries(saved)) permissions.set(id, readPolicy(p as Args))
    }
  } catch {
    permissions.clear()
    invalidSettings = true
    console.error('Failed to load agent permissions. Automation disabled.', settingsPath())
  }
  onRecordingEnd(unlockRecording)
  setInterval(() => leases.expire(), 1000).unref()
  identityManager.onToolbar((id, action) => {
    void withSession(
      action + '_session',
      { identity: id },
      'local',
      'Personae',
      async () => null
    ).catch((err) => console.warn('Toolbar control failed', err.message))
  })
  watchAccounts((id) =>
    notify(
      id,
      app.getLocale().startsWith('zh')
        ? '登录状态发生变化，请检查账号。'
        : 'Sign-in changed. Check the account.'
    )
  )
}

export function forgetSession(id: string): void {
  forgetQueries(id)
  disconnectRemote(id)
  forgetAccounts(id)
  recordingLocks.delete(id)
  leases.cancelQueue(id)
  leases.release(id, 'local')
  clearTrace(id)
  if (permissions.has(id)) setPolicy(id, null)
}

function clearTrace(id: string): void {
  dashboardChanged()
  for (let i = trace.length - 1; i >= 0; i--) if (trace[i].identity === id) trace.splice(i, 1)
}

function dashboard(): Dashboard {
  return {
    sessions: leases.list(),
    trace,
    accounts: accountList(),
    permissions: Object.fromEntries(identityManager.list().map(({ id }) => [id, policy(id)]))
  }
}

function bounded(value: unknown, low: number, high: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < low || value > high)
    throw Error('INVALID_DURATION')
  return value
}

async function localCommand(
  name: string,
  id: string,
  args: Args,
  execute: Execute
): Promise<unknown> {
  switch (name) {
    case 'set_permissions':
      setPolicy(id, readPolicy(args))
      return policy(id)
    case 'clear_trace':
      clearTrace(id)
      return true
    case 'mark_account':
      return markAccount(id, args)
    case 'check_account':
      return checkAccount(id, identityManager.page(id, args.target as string | undefined))
    case 'pause_session':
      return leases.control(id, 'paused')
    case 'takeover_session':
      return leases.control(id, 'manual')
    case 'resume_session':
    case 'release_session':
      if (recordingLocks.has(id)) throw Error('RECORDING_IN_PROGRESS')
      if (name === 'release_session') return { released: leases.release(id, 'local') }
      return leases.control(id, 'running')
    case 'run_skill':
      return leases.localRun(id, name, execute)
    case 'record_start': {
      if (leases.isBusy(id)) throw Error('ACTION_IN_PROGRESS')
      if (recordingLocks.has(id)) throw Error('RECORDING_IN_PROGRESS')
      const previous = leases.state(id)
      if (!previous || previous.status === 'running') {
        recordingLocks.add(id)
        leases.control(id, 'manual')
      }
      try {
        return await execute(() => {})
      } catch (err) {
        unlockRecording(id)
        throw err
      }
    }
    default:
      return execute(() => {})
  }
}

function unlockRecording(id: string): void {
  if (recordingLocks.delete(id)) leases.control(id, 'running')
}

function succeeded(result: unknown): boolean {
  if (result && typeof result === 'object' && 'runId' in result && 'state' in result)
    return result.state === 'done'
  return !(result && typeof result === 'object' && 'ok' in result && result.ok === false)
}

export async function withSession(
  name: string,
  args: Args,
  clientId: string,
  clientName: string,
  execute: Execute,
  disconnect?: AbortSignal,
  temporary = false
): Promise<unknown> {
  const id = args.identity as string
  const local = clientId === 'local'
  const client =
    String(clientName || 'Agent')
      .replace(/[^\p{L}\p{N} ._-]/gu, '')
      .slice(0, 48) || 'Agent'
  const started = Date.now()
  let ok = false
  let scope: ReturnType<Leases['scope']>
  try {
    if (name === 'list_sessions')
      return leases.list().filter((s) => local || isAgentEnabled(s.identity))
    if (name === 'session_dashboard' && local) return dashboard()
    if (!id || typeof id !== 'string') throw Error('IDENTITY_REQUIRED')
    if (local) {
      const result = await localCommand(name, id, args, execute)
      ok = succeeded(result)
      return result
    }
    if (!clientId) throw Error('CLIENT_REQUIRED')
    authorize(name, args, policy(id))
    if (name === 'get_session_status') return leases.state(id)
    if (name === 'release_session') {
      const released = leases.release(id, clientId)
      ok = true
      return { released }
    }
    const acquire = name === 'acquire_session'
    const ttl = acquire && args.ttlMs !== undefined ? bounded(args.ttlMs, 10000, 300000) : undefined
    const wait = acquire && args.waitMs !== undefined ? bounded(args.waitMs, 0, 60000) : 0
    if (temporary) scope = leases.scope(id, clientId)
    const lease = await leases.acquire(id, scope?.owner ?? clientId, client, ttl, wait, disconnect)
    authorize(name, args, policy(id))
    leases.assertCurrent(lease)
    if (acquire) {
      ok = true
      return leases.state(id)
    }
    if (name === 'request_takeover') {
      const reason = typeof args.reason === 'string' ? args.reason.slice(0, 200) : undefined
      const state = leases.control(id, 'waiting_user', reason)
      notify(
        id,
        app.getLocale().startsWith('zh')
          ? 'Agent 请求你接管浏览器。'
          : 'An agent requested your help.'
      )
      ok = true
      return state
    }
    const result = await leases.run(lease, name, (guard, signal) =>
      name === 'check_account'
        ? checkAccount(id, identityManager.page(id, args.target as string | undefined))
        : execute(guard, signal)
    )
    ok = succeeded(result)
    return result
  } finally {
    scope?.finish()
    // In-memory metadata only. Never retain inputs, URLs, screenshots, output,
    // takeover reasons, thrown messages or session credentials.
    if (
      id &&
      /^[a-z_]{1,48}$/.test(name) &&
      ![
        'get_session_status',
        'list_sessions',
        'session_dashboard',
        'clear_trace',
        'record_status'
      ].includes(name) &&
      (!local || /_session$|^run_skill$|^record_|^set_permissions$/.test(name))
    ) {
      dashboardChanged()
      trace.unshift({
        identity: id,
        clientName: client,
        action: name,
        time: started,
        duration: Date.now() - started,
        ok
      })
      if (trace.length > 300) trace.pop()
    }
  }
}
