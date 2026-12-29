import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, ipcMain, type WebContents } from 'electron'
import { bindAgent, type BrowserAgent } from '../../packages/personae-harness/src/agent.mjs'
import { describeActions } from '../../packages/personae-harness/src/approval.mjs'
import { exchangeOffer } from '../../packages/personae-harness/src/live/server.mjs'
import { configuredModel } from '../../packages/personae-harness/src/model.mjs'
import type { TaskApi, TaskEvent, TaskInput } from '../shared/tasks'
import { bridgeFilePath } from './agent-bridge'
import { identityManager } from './identity'

// Check the same configuration used at execution, without probing a provider
// or sharing credentials, model identifiers or private gateway URLs over IPC.
function configured(name: TaskInput['model']): boolean {
  try {
    configuredModel(name)
    return true
  } catch {
    return false
  }
}

function voiceKey(provider: 'openai' | 'gemini'): string | undefined {
  const key =
    provider === 'openai'
      ? process.env.OPENAI_API_KEY
      : provider === 'gemini'
        ? process.env.GEMINI_API_KEY
        : undefined
  return key && !/[^!-~]/.test(key) ? key : undefined
}

export function registerTasks(dashboard: () => WebContents | undefined): void {
  let exchange: { id: string; stop: AbortController } | undefined
  let active: BrowserAgent | undefined
  let approval: { id: string; respond: (allow: boolean) => void } | undefined
  let starting: AbortController | undefined
  const api: Omit<TaskApi, 'onEvent'> = {
    async availability() {
      return {
        models: {
          gpt: configured('gpt'),
          deepseek: configured('deepseek'),
          custom: configured('custom')
        },
        voice: { openai: !!voiceKey('openai'), gemini: !!voiceKey('gemini') }
      }
    },
    async run(input) {
      if (active || starting) throw Error('TASK_IN_PROGRESS')
      const { identity, target, origin, goal, model } = input
      if (
        !identity?.trim() ||
        !target?.trim() ||
        !/^https?:\/\//.test(origin) ||
        new URL(identityManager.page(identity, target).getURL()).origin !== origin
      )
        throw Error('INVALID_TASK_SCOPE')
      const sender = dashboard()!
      const send = (event: TaskEvent): void => {
        if (!sender.isDestroyed()) sender.send('task:event', event)
      }
      const stop = new AbortController()
      const cancel = (): void => stop.abort()
      sender.once('destroyed', cancel)
      sender.once('did-start-navigation', cancel)
      sender.once('render-process-gone', cancel)
      starting = stop
      try {
        const clientUrl = pathToFileURL(
          app.isPackaged
            ? join(process.resourcesPath, 'client.mjs')
            : join(app.getAppPath(), 'packages/personae-mcp/client.mjs')
        ).href
        const sdk: typeof import('../../packages/personae-mcp/client.mjs') = await import(
          /* @vite-ignore */ clientUrl
        )
        const client = sdk.createClient({
          bridgeFile: bridgeFilePath(),
          clientName: 'Personae Harness'
        })
        active = bindAgent(client, {
          identity,
          target,
          origin,
          model: configuredModel(model),
          onProgress: (progress) => send({ type: 'progress', progress }),
          approve: (actions, context, signal) =>
            new Promise((resolve) => {
              const id = randomUUID()
              const dismiss = (): void => respond(false)
              function respond(allow: boolean): void {
                signal.removeEventListener('abort', dismiss)
                approval = undefined
                send({ type: 'dismiss', id })
                resolve(allow)
              }
              approval = { id, respond }
              signal.addEventListener('abort', dismiss, { once: true })
              send({ type: 'approval', id, actions: describeActions(actions, context) })
            })
        })
        starting = undefined
        return await active.run(goal, stop.signal)
      } finally {
        starting = undefined
        active = undefined
        approval?.respond(false)
        sender.off('destroyed', cancel)
        sender.off('did-start-navigation', cancel)
        sender.off('render-process-gone', cancel)
      }
    },
    async control(action, goal) {
      if (action === 'cancel' && starting) return starting.abort()
      if (!active) throw Error('NO_ACTIVE_TASK')
      if (action === 'update') active.update(goal ?? '')
      else if (action === 'pause' || action === 'resume' || action === 'cancel') active[action]()
      else throw Error('INVALID_TASK_CONTROL')
    },
    async approve(id, allow) {
      if (approval?.id === id) approval?.respond(allow === true)
    },
    async cancelExchange(id) {
      if (exchange && id === exchange.id) exchange.stop.abort()
    },
    async exchange(provider, offer, id) {
      if (typeof id !== 'string' || !id || id.length > 64) throw Error('INVALID_LIVE_REQUEST')
      if (exchange && !exchange.stop.signal.aborted) throw Error('LIVE_CONNECTING')
      const key = voiceKey(provider)
      if (!key) throw Error('LIVE_KEY_REQUIRED')
      const sender = dashboard()!
      const stop = new AbortController()
      const cancel = (): void => stop.abort()
      sender.once('destroyed', cancel)
      sender.once('did-start-navigation', cancel)
      sender.once('render-process-gone', cancel)
      exchange = { id, stop }
      try {
        return await exchangeOffer(provider, offer, key, stop.signal)
      } finally {
        if (exchange?.stop === stop) exchange = undefined
        sender.off('render-process-gone', cancel)
        sender.off('destroyed', cancel)
        sender.off('did-start-navigation', cancel)
      }
    }
  }
  for (const [name, method] of Object.entries(api)) {
    ipcMain.handle('task:' + name, (event, ...args: unknown[]) => {
      if (event.sender !== dashboard() || event.senderFrame !== event.sender.mainFrame)
        throw Error('LOCAL_ONLY')
      return Reflect.apply(method, undefined, args)
    })
  }
}
