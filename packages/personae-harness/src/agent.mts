import type { PersonaeClient } from '../../personae-mcp/client.mjs'
import type { RunOptions, RunResult } from './contracts.mjs'
import { DEFAULT_MAX_CONTEXT_TOKENS } from './context-window.mjs'
import { TaskControl } from './control.mjs'
import { Team, serial, sharedBrowser } from './team.mjs'
import { runEngine } from './engine.mjs'

export type TaskOptions = Omit<RunOptions, 'maxActions'> & {
  identity: string
  timeoutMs?: number
  maxSteps?: number
  maxContextTokens?: number
  maxActions?: number
}
export interface BrowserAgent {
  run(goal: string, signal?: AbortSignal): Promise<RunResult>
  update(goal: string): void
  pause(): void
  resume(): void
  cancel(): void
}

function limit(value: number, max: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) throw Error('INVALID_TASK_LIMIT')
  return value
}

export function bindAgent(client: PersonaeClient, config: TaskOptions): BrowserAgent {
  const { identity, timeoutMs = 180000 } = config
  if (!identity?.trim() || !config.target?.trim()) throw Error('TASK_SCOPE_REQUIRED')
  limit(timeoutMs, 3600000)
  if (config.maxSteps !== undefined) limit(config.maxSteps, 10000)
  const maxContextTokens = limit(config.maxContextTokens ?? DEFAULT_MAX_CONTEXT_TOKENS, 2_000_000)
  const options = {
    ...config,
    maxContextTokens,
    maxActions: limit(config.maxActions ?? 5, 10),
    ...(config.maxSteps !== undefined ? { maxSteps: config.maxSteps } : {})
  }
  let active: TaskControl | undefined
  let team: Team | undefined
  return {
    update(goal) {
      if (!active || active.signal.aborted) throw Error('NO_ACTIVE_TASK')
      active.update(goal)
      team?.cancel()
    },
    pause: () => {
      active?.pause()
      team?.pause()
    },
    resume: () => {
      active?.resume()
      team?.resume()
    },
    cancel: () => active?.cancel(),
    async run(goal, signal) {
      if (active) throw Error('TASK_IN_PROGRESS')
      const control = new TaskControl(goal)
      active = control
      const prompts = serial()
      let prompting = false
      let steps = 0
      let timer = setTimeout(() => control.cancel('timeout'), timeoutMs)
      const refreshWatchdog = (ms = timeoutMs): void => {
        clearTimeout(timer)
        if (prompting) return
        timer = setTimeout(() => control.cancel('timeout'), ms)
      }
      const cancel = (): void => control.cancel()
      signal?.addEventListener('abort', cancel, { once: true })
      if (signal?.aborted) cancel()
      const stopped = (): RunResult => ({
        state: control.signal.reason,
        steps,
        revision: control.revision,
        message: 'Stopped. Verify any action already sent before retrying.'
      })
      try {
        if (control.signal.aborted) return stopped()
        const result = await client.withSession(
          identity,
          async (session) => {
            const browser = sharedBrowser(session)
            const prompt = <T,>(sig: AbortSignal, work: () => Promise<T>): Promise<T> =>
              prompts(async () => {
                sig.throwIfAborted()
                prompting = true
                clearTimeout(timer)
                try {
                  return await work()
                } finally {
                  prompting = false
                  refreshWatchdog()
                }
              })
            const settings: RunOptions = {
              ...options,
              approve: options.approve
                ? (actions, ctx, sig) => prompt(sig, () => options.approve!(actions, ctx, sig))
                : undefined,
              ask: options.ask
                ? (question, ctx, sig) => prompt(sig, () => options.ask!(question, ctx, sig))
                : undefined,
              onProgress(event) {
                steps = event.step
                refreshWatchdog()
                if (team && event.usage) event.usage = team.usage(event.usage)
                options.onProgress?.(event)
              },
              onAgents(agents) {
                refreshWatchdog()
                options.onAgents?.(agents)
              }
            }
            team = new Team(browser, settings)
            const stop = (): void => team?.cancel()
            control.signal.addEventListener('abort', stop, { once: true })
            try {
              const result = await runEngine(browser, settings, control, team)
              if (team.busy()) {
                team.cancel()
                await team.settle()
              }
              const agents = team.list()
              if (result.usage) result.usage = team.usage(result.usage)
              return agents.length ? { ...result, agents } : result
            } finally {
              control.signal.removeEventListener('abort', stop)
              await team.close()
              team = undefined
            }
          },
          { signal: control.signal, ttlMs: 300000 }
        )
        if (result.message === 'ACTION_OUTCOME_UNKNOWN') return result
        return control.signal.aborted ? stopped() : result
      } catch (error) {
        if (
          control.signal.aborted &&
          !(error instanceof Error && error.message.includes('SESSION_CLEANUP_FAILED'))
        )
          return stopped()
        throw error
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
        active = undefined
      }
    }
  }
}
