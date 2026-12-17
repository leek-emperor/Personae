import { randomBytes, randomUUID } from 'node:crypto'
import { app, dialog } from 'electron'
import { connect, type Channel } from '../../scripts/remote/channel.mjs'
import { identityManager } from './identity'

type Args = Record<string, unknown>
type Dispatch = (name: string, args: Args, clientId: string, clientName: string) => Promise<unknown>

interface Link {
  identity: string
  code: string
  clientId: string
  lang: 'zh' | 'en'
  expiresAt: number
  timer: NodeJS.Timeout
  channel?: Channel
  paired: boolean
  monitor: boolean
  controller: string
  sequence: number
  action?: string
  noticeTimer?: NodeJS.Timeout
}
let dispatch: Dispatch
const links = new Map<string, Link>()

export function setupRemote(execute: Dispatch): void {
  dispatch = execute
  app.once('before-quit', () => {
    for (const link of links.values()) end(link)
  })
}

export function disconnectRemote(identity: string): void {
  const link = links.get(identity)
  if (link) end(link)
}

function end(link: Link): void {
  if (links.get(link.identity) !== link) return
  links.delete(link.identity)
  clearTimeout(link.timer)
  clearTimeout(link.noticeTimer)
  link.channel?.close()
  if (link.paired) {
    void dispatch('release_session', { identity: link.identity }, link.clientId, 'Remote').catch(
      () => {}
    )
  }
}

function state(link?: Link): Args {
  if (!link) return { status: 'off' }
  return {
    status: link.paired ? 'paired' : 'waiting',
    expiresAt: link.expiresAt,
    code: link.paired ? undefined : link.code,
    controller: link.controller,
    monitor: link.monitor,
    action: link.action
  }
}

const actions = new Map([
  [
    'snapshot',
    ['Share page structure and possibly private fields', '分享页面结构，可能包含隐私字段']
  ],
  ['get_url', ['Share current URL including query parameters', '分享当前网址，包含查询参数']],
  ['get_text', ['Share page text including private content', '分享页面文字，可能包含隐私内容']],
  ['click', ['Click on this page', '在当前页面点击']],
  ['request_takeover', ['Request local takeover', '请求本地接管']],
  ['release_session', ['Release control', '释放控制权']]
])

async function receive(link: Link, message: Args): Promise<void> {
  const { channel, identity, clientId } = link
  function valid(): boolean {
    return links.get(identity) === link && Date.now() < link.expiresAt
  }
  if (!channel || !valid()) return end(link)
  if (!link.paired && message.hello === true) {
    link.paired = true
    link.code = ''
    await channel.send({ ready: true, expiresAt: link.expiresAt })
    return
  }
  const { seq, name, text } = message
  if (!link.paired || seq !== ++link.sequence || typeof name !== 'string') return end(link)
  const labels = actions.get(name)
  if (
    !labels ||
    (name === 'click' &&
      (typeof text !== 'string' ||
        !text.trim() ||
        text.length > 120 ||
        /[\p{Cc}\p{Cf}]/u.test(text)))
  )
    return end(link)
  const zh = link.lang === 'zh'
  const args: Args = { identity }
  if (name === 'click') args.text = text
  if (name === 'snapshot') args.compact = true
  link.action = name
  try {
    if (name !== 'release_session') {
      const account = identityManager.list().find((item) => item.id === identity)
      if (!account) return end(link)
      args.target = account.tabs.find((tab) => tab.active)?.tabId
      if (!args.target) throw new Error('No active tab')
      const page = identityManager.page(identity)
      const url = page.getURL()
      if (!/^https?:\/\//.test(url)) throw new Error('Open an HTTP(S) page first')
      await channel.send({ seq, pending: true })
      const { response } = await dialog.showMessageBox({
        type: 'warning',
        title: zh ? '远程控制' : 'Remote control',
        message: labels[zh ? 1 : 0] + (name === 'click' ? ' · ' + text : ''),
        detail: [
          account.name,
          new URL(url).origin,
          zh
            ? '仅在你认识配对设备并了解此操作时允许。'
            : 'Only approve requests you expect from the paired device.'
        ].join('\n'),
        buttons: zh ? ['拒绝', '允许一次'] : ['Deny', 'Allow once'],
        cancelId: 0,
        defaultId: 0,
        noLink: true
      })
      if (!valid()) return end(link)
      if (response !== 1) return channel.send({ seq, error: 'DECLINED' })
      if (identityManager.page(identity) !== page || page.getURL() !== url)
        return channel.send({ seq, error: 'PAGE_CHANGED' })
    }
    const result = await dispatch(name, args, clientId, 'Remote')
    if (!valid()) return
    const json = JSON.stringify(result) ?? 'null'
    await channel.send(
      json.length > 48000 ? { seq, result: json.slice(0, 48000), truncated: true } : { seq, result }
    )
  } catch {
    if (valid()) await channel.send({ seq, error: 'ACTION_FAILED' })
  } finally {
    link.action = undefined
  }
}

// Only the trusted dashboard may call these three commands. No relay message can
// choose a different identity, forward arbitrary arguments or change permissions.
export async function remoteCommand(name: string, args: Args): Promise<unknown> {
  if (typeof args.identity !== 'string') throw new Error('Expected identity id')
  const identity = args.identity
  const current = links.get(identity)
  if (name === 'remote_status') return state(current)
  if (name === 'remote_stop') {
    if (current) end(current)
    return state()
  }
  if (name !== 'remote_start' || typeof args.url !== 'string') throw new Error('Bad remote request')
  if (current) throw new Error('Already active')
  if (!identityManager.list().some((i) => i.id === identity)) throw new Error('Unknown identity')
  const site = new URL(args.url)
  if (site.pathname !== '/relay') throw new Error('Expected wss://host/relay')
  site.protocol = 'https:'
  site.pathname = '/'
  const link: Link = {
    monitor: args.monitor === true,
    controller: site.href,
    identity,
    code: randomBytes(16).toString('hex'),
    clientId: 'remote-' + randomUUID(),
    expiresAt: Date.now() + 900000,
    lang: args.lang === 'zh' ? 'zh' : 'en',
    timer: setTimeout(() => end(link), 900000),
    paired: false,
    sequence: 0
  }
  links.set(identity, link)
  try {
    link.channel = await connect(
      args.url,
      link.code,
      'host',
      (msg) => receive(link, msg),
      () => end(link)
    )
    if (links.get(identity) !== link) {
      link.channel.close()
      return state()
    }
    return state(link)
  } catch (error) {
    end(link)
    throw error
  }
}

// Never put URLs, page content, agent-provided reasons or lease IDs in notifications.
export function remoteSessionChanged(
  identity: string,
  session: { status: string; action?: string } | null
): void {
  const link = links.get(identity)
  if (!link?.paired || !link.channel || !link.monitor) return
  const status = session?.status || 'idle'
  const action = session?.action && /^[a-z_]{1,40}$/.test(session.action) ? session.action : ''
  clearTimeout(link.noticeTimer)
  // Coalesce bursts from rapid local batches. Send interventions immediately.
  link.noticeTimer = setTimeout(
    () => {
      if (Date.now() >= link.expiresAt) return end(link)
      void link.channel?.send({ event: 'session', status, action }).catch(() => end(link))
    },
    status === 'running' && !action ? 300 : 0
  )
}
