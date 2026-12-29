import { useEffect, useRef, useState } from 'react'
import type { TaskApi, TaskEvent, TaskInput } from '../../shared/tasks'
import { useTaskVoice } from './useTaskVoice'

export type Target = Pick<TaskInput, 'identity' | 'target' | 'origin'>
type Progress = Extract<TaskEvent, { type: 'progress' }>['progress']
type Result = Awaited<ReturnType<TaskApi['run']>>

// Electron wraps errors and may include provider details, local paths or URLs.
function failureCode(error: unknown): string {
  return String(error).match(/\b[A-Z][A-Z0-9]+_[A-Z0-9_]+\b/)?.[0] ?? 'TASK_FAILED'
}

type BrowserTask = ReturnType<typeof useTaskVoice> & {
  draft: string
  setDraft: (value: string) => void
  goal: string
  paused: boolean
  progress?: Progress
  approval?: Extract<TaskEvent, { type: 'approval' }>
  result?: Result
  error: string
  active: boolean
  voice: boolean
  start: (goal: string) => Promise<string>
  control: (...args: Parameters<TaskApi['control']>) => void
  approve: (...args: Parameters<TaskApi['approve']>) => void
}

export function useBrowserTask(tab: Target | undefined, model: TaskInput['model']): BrowserTask {
  const [draft, setDraft] = useState('')
  const [goal, setGoal] = useState('')
  const [paused, setPaused] = useState(false)
  const [progress, setProgress] = useState<Progress>()
  const [approval, setApproval] = useState<Extract<TaskEvent, { type: 'approval' }>>()
  const [result, setResult] = useState<Result>()
  const [error, setError] = useState('')
  const running = useRef(false)

  const active = Boolean(goal)

  useEffect(() => {
    const unsubscribe = window.api.task.onEvent((event) => {
      if (!running.current) return
      if (event.type === 'progress') setProgress(event.progress)
      else if (event.type === 'approval') setApproval(event)
      else setApproval((pending) => (pending?.id === event.id ? undefined : pending))
    })
    const cancel = (): void => {
      if (!running.current) return
      running.current = false
      void window.api.task.control('cancel').catch(() => {})
    }
    window.addEventListener('pagehide', cancel)
    return () => {
      unsubscribe()
      window.removeEventListener('pagehide', cancel)
      cancel()
    }
  }, [])

  async function start(next: string): Promise<string> {
    if (!tab || !next || running.current) return 'Task unavailable.'
    running.current = true
    const { identity, target, origin } = tab
    setGoal(next)
    setDraft(next)
    setPaused(false)
    setError('')
    setResult(undefined)
    setProgress(undefined)
    try {
      const answer = await window.api.task.run({ identity, target, origin, goal: next, model })
      setError('')
      setResult(answer)
      // Only the terminal status is safe to send to the voice provider.
      if (answer.state !== 'done') return 'Task status: ' + answer.state
      return answer.verification === 'changed'
        ? 'The page text changed. The final outcome is unverified.'
        : 'Answer based on current page text. No action verified.'
    } catch (e) {
      setError(failureCode(e))
      return 'Task failed.'
    } finally {
      running.current = false
      setGoal('')
      setApproval(undefined)
    }
  }

  async function control(action: Parameters<TaskApi['control']>[0], next?: string): Promise<void> {
    if (!running.current) return
    try {
      await window.api.task.control(action, next)
      if (!running.current) return
      setError('')
      setPaused(action === 'pause')
      if (action === 'update' && next) {
        setGoal(next)
        setDraft(next)
        setProgress(undefined)
      }
    } catch (e) {
      setError(failureCode(e))
      throw e
    }
  }

  const { state, stop, connect, proposal } = useTaskVoice({
    start,
    update: (next) => control('update', next),
    pause: () => control('pause'),
    cancel: () => control('cancel')
  })
  const voice = state === 'connecting' || state === 'listening'
  return {
    draft,
    setDraft,
    goal,
    paused,
    progress,
    approval,
    result,
    error,
    active,
    start,
    control: (action: Parameters<TaskApi['control']>[0], next?: string) => {
      void control(action, next).catch(() => {})
    },
    approve: (id: string, allow: boolean) => {
      void window.api.task.approve(id, allow).catch((e) => setError(failureCode(e)))
    },
    voice,
    state,
    stop,
    connect,
    proposal
  }
}
