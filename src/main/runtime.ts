import { workerCommand } from './workers'
import { identityManager } from './identity'
import { withSession, isAgentEnabled } from './sessions'
import { recorderCommand, isRecording } from './recorder'
import { remoteCommand } from './remote'
import { planReceipt } from './browser-plan'
import { queryCommand } from './saved-query'
import { parallelCommand } from './parallel'
import { scenarioCommand } from './scenario'
import { pageCommand } from './page-actions'

type Args = Record<string, unknown>
const localControls = new Set([
  'session_dashboard',
  'pause_session',
  'resume_session',
  'takeover_session',
  'set_permissions',
  'clear_trace',
  'mark_account',
  'update_identity'
])
const tabs = new Set([
  'list_tabs',
  'create_tab',
  'activate_tab',
  'close_tab',
  'identity_stats',
  'update_identity'
])
const skills = new Set(['list_skills', 'get_skill', 'run_skill'])

export async function dispatch(
  name: string,
  args: Args,
  clientId: string,
  clientName: string,
  disconnect?: AbortSignal
): Promise<unknown> {
  if (typeof name !== 'string' || !args || Array.isArray(args) || typeof args !== 'object')
    throw Error('INVALID_REQUEST')
  const local = clientId === 'local'
  if (!local && (localControls.has(name) || /^(record|remote)_/.test(name)))
    throw Error('LOCAL_ONLY')
  if (name.startsWith('remote_')) return remoteCommand(name, args)
  if (name.endsWith('_scenario')) {
    if (local) throw Error('EXTERNAL_CLIENT_REQUIRED')
    return scenarioCommand(name, args, clientId, clientName, disconnect)
  }
  if (name === 'parallel' || name === 'parallel_status' || name === 'parallel_cancel') {
    if (local) throw Error('EXTERNAL_CLIENT_REQUIRED')
    return parallelCommand(name, args, clientId, clientName, disconnect)
  }
  const identities = identityManager.mapping().filter((i) => local || isAgentEnabled(i.id))
  if (name === 'list_identities')
    return identities.map(({ id, name, isOpen, url, children, targetId }) => ({
      id,
      name,
      isOpen,
      url,
      children,
      targetId
    }))
  if (name === 'list_sessions' || name === 'session_dashboard')
    return withSession(name, {}, clientId, clientName, async () => {
      throw Error('UNKNOWN_COMMAND')
    })
  const matches = identities.filter(
    (i) => i.id === args.identity || i.name === args.identity || i.partition === args.identity
  )
  const hit =
    matches.find((i) => i.id === args.identity) ?? (matches.length === 1 ? matches[0] : null)
  if (!hit) throw Error(matches.length ? 'AMBIGUOUS_IDENTITY: use id' : 'UNKNOWN_IDENTITY')
  if (
    (args.mode === 'plan' ||
      ['watch_page', 'plan_receipt', 'save_query', 'delete_query', 'list_queries'].includes(
        name
      )) &&
    hit.id !== args.identity
  )
    throw Error('IDENTITY_ID_REQUIRED')
  args = { ...args, identity: hit.id }
  if (
    ['spawn_agent', 'agent_status', 'interrupt_agent', 'message_agent', 'wait_agent'].includes(name)
  ) {
    if (local) throw Error('EXTERNAL_CLIENT_REQUIRED')
    return workerCommand(name, args, clientId, clientName, dispatch, disconnect)
  }
  // A read-only status check must also work during execution and manual takeover.
  if (name === 'plan_receipt') return planReceipt(clientId, hit.id, String(args.runId))
  return withSession(
    name,
    args,
    clientId,
    clientName,
    async (leaseGuard, leaseSignal) => {
      const signal = AbortSignal.any([
        ...(disconnect ? [disconnect] : []),
        ...(leaseSignal ? [leaseSignal] : [])
      ])
      const guard = (): void => {
        leaseGuard()
        signal.throwIfAborted()
      }
      guard()
      if (
        isRecording(hit.id) &&
        !name.startsWith('record_') &&
        !['list_tabs', 'identity_stats', 'list_skills', 'get_skill'].includes(name)
      )
        throw Error('RECORDING_ACTIVE')
      if (name === 'open_identity') {
        await identityManager.openWindow(hit.id)
        return { id: hit.id, isOpen: true }
      }
      if (['save_query', 'list_queries', 'delete_query'].includes(name))
        return queryCommand(name, args)
      if (tabs.has(name)) return identityManager.command(name, args)
      if (skills.has(name) || name.startsWith('record_'))
        return recorderCommand(name, args, guard, signal)
      return pageCommand(name, args, guard, signal, clientId)
    },
    disconnect
  )
}
