import { app, dialog } from 'electron'
import { join } from 'node:path'
import { loadBrowserSdk } from './browser-sdk'
import { Team, serial, sharedBrowser } from '../../packages/personae-harness/src/team.mjs'
import { configuredModel } from '../../packages/personae-harness/src/model.mjs'
import { describeActions } from '../../packages/personae-harness/src/approval.mjs'
import { validateArgs } from '../../packages/personae-mcp/catalog.mjs'
import { ownerSignal } from './sessions'
import type { dispatch } from './runtime'
import type { BrowserSession } from '../../packages/personae-mcp/client.mjs'

const teams = new WeakMap<AbortSignal, { team: Team; browser: BrowserSession; model: string }>()
const prompt = serial()
async function confirm(message: string, detail: string, signal: AbortSignal): Promise<boolean> {
  return prompt(async () => {
    signal.throwIfAborted()
    const zh = app.getLocale().startsWith('zh')
    const answer = await dialog.showMessageBox({
      type: 'question',
      message,
      detail,
      buttons: zh ? ['取消', '允许'] : ['Cancel', 'Allow'],
      defaultId: 0,
      cancelId: 0,
      signal
    })
    return !signal.aborted && answer.response === 1
  })
}

export async function workerCommand(
  name: string,
  args: Record<string, unknown>,
  client: string,
  clientName: string,
  send: typeof dispatch,
  disconnect?: AbortSignal
): Promise<unknown> {
  const identity = String(args.identity)
  const lease = ownerSignal(identity, client)
  const signal = disconnect ? AbortSignal.any([lease, disconnect]) : lease
  const id = String(args.id)
  if (name === 'spawn_agent') {
    const model = String(args.model)
    const provider = configuredModel(model)
    const sdk = await loadBrowserSdk()
    signal.throwIfAborted()
    let entry = teams.get(lease)
    if (!entry) {
      const browser = sharedBrowser(
        sdk.sessionFromTransport(identity, async (command, params, options) => {
          lease.throwIfAborted()
          const input = { ...params, identity }
          validateArgs(command, input)
          return send(
            command,
            input,
            client,
            clientName,
            options?.signal ? AbortSignal.any([lease, options.signal]) : lease
          )
        })
      )
      const team = new Team(browser, {
        target: String(args.target),
        model: provider,
        maxActions: 5,
        toolResultDir: join(app.getPath('userData'), 'tool-results', 'external'),
        approve: (actions, ctx, sig) =>
          confirm(
            'Personae · ' + ctx.agentId + ' · ' + ctx.currentTab,
            describeActions(actions, ctx).join('\n'),
            sig
          )
      })
      entry = { team, browser, model }
      teams.set(lease, entry)
      lease.addEventListener(
        'abort',
        () => {
          teams.delete(lease)
          void team.close()
        },
        { once: true }
      )
    }
    if (entry.model !== model) throw Error('AGENT_MODEL_MISMATCH')
    const tabs = await entry.browser.listTabs({}, { signal })
    const tab = tabs.find((t) => t.tabId === args.target)
    if (!tab || !/^https?:\/\//.test(tab.url)) throw Error('TARGET_NOT_FOUND')
    const zh = app.getLocale().startsWith('zh')
    if (
      !(await confirm(
        zh
          ? '允许外部子 Agent 将网页内容和标签页信息发送给模型？'
          : 'Allow external worker to send page content and tab information to the model?',
        [model, identity, tab.tabId, new URL(tab.url).origin, String(args.goal)].join('\n'),
        signal
      ))
    )
      throw Error('APPROVAL_REQUIRED')
    signal.throwIfAborted()
    return (
      await entry.team.command(
        { type: 'spawn_agent', goal: String(args.goal), target: tab.tabId },
        tabs
      )
    )[0]
  }
  const team = teams.get(lease)?.team
  if (!team) {
    if (name === 'agent_status' && !args.id) return []
    throw Error('UNKNOWN_AGENT')
  }
  if (name === 'agent_status')
    return team.command({ type: name, id: args.id as string | undefined })
  if (name === 'message_agent') {
    if (!(await confirm('Personae · ' + id + ' · ' + identity, String(args.message), signal)))
      throw Error('APPROVAL_REQUIRED')
    return (await team.command({ type: name, id, message: String(args.message) }))[0]
  }
  if (name === 'wait_agent' || name === 'interrupt_agent')
    return (await team.command({ type: name, id }))[0]
  throw Error('UNKNOWN_COMMAND')
}
