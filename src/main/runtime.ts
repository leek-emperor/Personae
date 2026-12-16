import { identityManager } from './identity'
import { withSession, isAgentEnabled } from './sessions'
import { recorderCommand, isRecording } from './recorder'
import { remoteCommand } from './remote'
import { pageCommand } from './page-actions'
import { chatCommand } from './chat'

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
  clientName: string
): Promise<unknown> {
  if (typeof name !== 'string' || !args || Array.isArray(args) || typeof args !== 'object')
    throw Error('INVALID_REQUEST')
  const local = clientId === 'local'
  if (!local && (localControls.has(name) || /^(record|remote|chat)_/.test(name)))
    throw Error('LOCAL_ONLY')
  if (name.startsWith('remote_')) return remoteCommand(name, args)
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
  args = { ...args, identity: hit.id }
  if (name.startsWith('chat_')) return chatCommand(name, args, dispatch)
  return withSession(name, args, clientId, clientName, async (guard) => {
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
    if (tabs.has(name)) return identityManager.command(name, args)
    if (skills.has(name) || name.startsWith('record_')) return recorderCommand(name, args, guard)
    return pageCommand(name, args, guard)
  })
}
