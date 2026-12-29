import type { PersonaeClient } from '../../personae-mcp/client.mjs'
import type { RunOptions, RunResult } from './contracts.mjs'
import { TaskControl } from './control.mjs'
import { runEngine } from './engine.mjs'

export type TaskOptions = Omit<RunOptions, 'maxSteps' | 'maxActions'> & {
  identity: string
  timeoutMs?: number
  maxSteps?: number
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
  const { identity, timeoutMs = 120000 } = config
  if (!identity?.trim() || !config.target?.trim()) throw Error('TASK_SCOPE_REQUIRED')
  limit(timeoutMs, 270000)
  const options = {
    ...config,
    maxActions: limit(config.maxActions ?? 5, 10),
    maxSteps: limit(config.maxSteps ?? 20, 200)
  }
  let active: TaskControl | undefined
  return {
    update(goal) {
      if (!active || active.signal.aborted) throw Error('NO_ACTIVE_TASK')
      active.update(goal)
    },
    pause: () => active?.pause(),
    resume: () => active?.resume(),
    cancel: () => active?.cancel(),
    async run(goal, signal) {
      if (active) throw Error('TASK_IN_PROGRESS')
      const control = new TaskControl(goal)
      active = control
      let steps = 0
      const timer = setTimeout(() => control.cancel('timeout'), timeoutMs)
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
          (session) =>
            runEngine(
              session,
              {
                ...options,
                onProgress(event) {
                  steps = event.step
                  options.onProgress?.(event)
                }
              },
              control
            ),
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
