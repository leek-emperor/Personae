import { ChatHistoryStore } from './chat-history'
import { randomUUID } from 'node:crypto'
import { loadBrowserSdk } from './browser-sdk'
import { app, ipcMain, type WebContents } from 'electron'
import { bindAgent, type BrowserAgent } from '../../packages/personae-harness/src/agent.mjs'
import { describeActions, isHighRiskPlan } from '../../packages/personae-harness/src/approval.mjs'
import { exchangeOffer } from '../../packages/personae-harness/src/live/server.mjs'
import { configuredModel } from '../../packages/personae-harness/src/model.mjs'
import type { ApprovalMode, TaskApi, TaskEvent, TaskInput } from '../shared/tasks'
import { bridgeFilePath } from './agent-bridge'
import { identityManager } from './identity'
import { chooseIdentity, chooseTab } from './task-target'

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

function validApprovalMode(mode: unknown): ApprovalMode {
  return mode === 'auto_safe' || mode === 'always' ? mode : 'ask'
}

export function registerTasks(dashboard: () => WebContents | undefined): void {
  let exchange: { id: string; stop: AbortController } | undefined
  let active: BrowserAgent | undefined
  let currentMode: ApprovalMode = 'ask'
  let approval: { id: string; highRisk: boolean; respond: (allow: boolean) => void } | undefined
  let question: { id: string; respond: (answer: string | null) => void } | undefined
  let starting: AbortController | undefined
  const history = new ChatHistoryStore(app.getPath('userData'))
  app.on('will-quit', () => history.flush())
  const api: Omit<TaskApi, 'onEvent'> = {
    async prepareTarget(bound, claimed = []) {
      const identities = identityManager.list()
      const identity = chooseIdentity(identities, bound)
      if (!identity && (bound || identities.length)) return null
      // A missing tab in a still-open identity must never switch to another tab.
      if (identity?.isOpen && (!bound || bound.target)) return null
      const id = identity?.id ?? (await identityManager.add('')).id
      const opened = await identityManager.openWindow(id, true)
      if (!bound) return chooseTab(opened)
      // Reopening a conversation should not silently claim another chat's live page.
      const freeTabs = opened.tabs.filter((tab) => !claimed.includes(tab.tabId))
      if (
        !bound.newTab &&
        freeTabs.some((tab) => URL.canParse(tab.url) && new URL(tab.url).origin === bound.origin)
      )
        return chooseTab({ id, tabs: freeTabs }, { ...bound, target: '' })
      // A restored chat can reopen its origin, never a previous form submission or query.
      if (
        !bound.newTab &&
        (!/^https?:\/\//.test(bound.origin) ||
          !URL.canParse(bound.origin) ||
          new URL(bound.origin).origin !== bound.origin)
      )
        return null
      const tab = await identityManager.createTaskTab(id, bound.newTab ? undefined : bound.origin)
      if (!/^https?:\/\//.test(tab.url)) return null
      const origin = new URL(tab.url).origin
      if (!bound.newTab && bound.origin !== origin) return null
      return { identity: id, target: tab.tabId, origin }
    },
    async readHistory() {
      return history.read()
    },
    saveHistory: (snapshot) => history.save(snapshot),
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
      const { identity, target, origin, goal, model, conversation } = input
      currentMode = validApprovalMode(input.approvalMode)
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
        const sdk = await loadBrowserSdk()
        const client = sdk.createClient({
          bridgeFile: bridgeFilePath(),
          clientName: 'Personae Harness'
        })
        active = bindAgent(client, {
          toolResultDir: history.toolResultDir(input.sessionId),
          identity,
          target,
          origin,
          conversation,
          model: configuredModel(model),
          onTarget: (next, site) =>
            send({
              type: 'target',
              sessionId: input.sessionId,
              target: { identity, target: next, origin: site }
            }),
          onAgents: (agents) => send({ type: 'agents', agents }),
          onProgress: (progress) => send({ type: 'progress', progress }),
          approve: (actions, context, signal) => {
            const described = describeActions(actions, context).map((text) =>
              context.agentId
                ? '[' + context.agentId + ' · ' + context.currentTab + '] ' + text
                : text
            )
            const highRisk = isHighRiskPlan(actions, context)
            if (currentMode === 'always' || (currentMode === 'auto_safe' && !highRisk)) {
              send({ type: 'auto_approved', actions: described, mode: currentMode })
              return Promise.resolve(true)
            }
            return new Promise((resolve) => {
              const id = randomUUID()
              const dismiss = (): void => respond(false)
              function respond(allow: boolean): void {
                signal.removeEventListener('abort', dismiss)
                approval = undefined
                send({ type: 'dismiss', id })
                resolve(allow)
              }
              approval = { id, highRisk, respond }
              signal.addEventListener('abort', dismiss, { once: true })
              send({ type: 'approval', id, actions: described, highRisk })
            })
          },
          ask: (promptText, _context, signal) =>
            new Promise((resolve) => {
              const id = randomUUID()
              const dismiss = (): void => respond(null)
              function respond(answer: string | null): void {
                signal.removeEventListener('abort', dismiss)
                question = undefined
                send({ type: 'dismiss', id })
                resolve(answer)
              }
              question = { id, respond }
              signal.addEventListener('abort', dismiss, { once: true })
              send({
                type: 'question',
                id,
                question: _context.agentId ? '[' + _context.agentId + '] ' + promptText : promptText
              })
            })
        })
        starting = undefined
        return await active.run(goal, stop.signal)
      } finally {
        starting = undefined
        active = undefined
        approval?.respond(false)
        question?.respond(null)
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
    async setApprovalMode(mode) {
      currentMode = validApprovalMode(mode)
      if (
        approval &&
        (currentMode === 'always' || (currentMode === 'auto_safe' && !approval.highRisk))
      ) {
        approval.respond(true)
      }
    },
    async reply(id, answer) {
      if (question?.id === id) {
        const clean = typeof answer === 'string' ? answer.trim().slice(0, 2000) : ''
        question.respond(clean || null)
      }
    },
    async dock(request) {
      if (!request) {
        identityManager.undock()
        return false
      }
      const { identity, target, bounds, attach } = request
      if (
        !identity?.trim() ||
        !bounds ||
        !Number.isFinite(bounds.x) ||
        !Number.isFinite(bounds.y) ||
        !Number.isFinite(bounds.width) ||
        !Number.isFinite(bounds.height)
      ) {
        identityManager.undock()
        return false
      }
      const x = Math.max(0, Math.round(bounds.x))
      const y = Math.max(42, Math.round(bounds.y))
      const width = Math.round(bounds.width)
      const height = Math.round(bounds.height)
      if (width < 160 || height < 160) {
        identityManager.undock()
        return false
      }
      return identityManager.dock(identity, target, { x, y, width, height }, attach === true)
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
