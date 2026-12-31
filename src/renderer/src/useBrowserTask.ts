import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  ChatHistory,
  ChatSession,
  Target,
  TraceStep,
  TraceStatus,
  ApprovalMode,
  TaskApi,
  TaskEvent,
  TaskInput,
  UsageMetrics
} from '../../shared/tasks'
import { snapshotHistory, resolveTarget } from './chatHistory'
import { useTaskVoice } from './useTaskVoice'

type Progress = Extract<TaskEvent, { type: 'progress' }>['progress']

const DEFAULT_MAX_CTX = 200_000
const APPROVAL_STORAGE_KEY = 'personae:approval-mode'

const emptyUsage = (): UsageMetrics => ({
  contextTokens: 0,
  maxContextTokens: DEFAULT_MAX_CTX,
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0,
  cacheHitTokens: 0,
  cacheMissTokens: 0,
  compactions: 0,
  requests: 0
})

function loadSavedApprovalMode(): ApprovalMode {
  try {
    const raw = localStorage.getItem(APPROVAL_STORAGE_KEY)
    if (raw === 'auto_safe' || raw === 'always' || raw === 'ask') return raw
  } catch {
    /* ignore */
  }
  return 'ask'
}

const makeSession = (target?: Target, model?: TaskInput['model']): ChatSession => ({
  id: crypto.randomUUID(),
  title: '',
  target,
  model,
  draft: '',
  turns: []
})

// Electron wraps errors and may include provider details, local paths or URLs.
function failureCode(error: unknown): string {
  return String(error).match(/\b[A-Z][A-Z0-9]+_[A-Z0-9_]+\b/)?.[0] ?? 'TASK_FAILED'
}

function summarizeTitle(goal: string): string {
  const clean = goal.replace(/\s+/g, ' ').trim()
  return clean.length > 26 ? clean.slice(0, 26) + '…' : clean
}

function sameScope(a?: Target, b?: Target): boolean {
  return Boolean(
    a && b && a.identity === b.identity && a.target === b.target && a.origin === b.origin
  )
}

function settleActiveSteps(
  list: TraceStep[],
  now: number,
  nextStatus: TraceStatus = 'done'
): TraceStep[] {
  return list.map((item) =>
    item.status === 'active' && item.kind !== 'worker'
      ? {
          ...item,
          status: nextStatus,
          durationMs: Math.max(20, now - item.startedAt)
        }
      : item
  )
}

type BrowserTask = Omit<ReturnType<typeof useTaskVoice>, 'connect'> & {
  sessions: ChatSession[]
  session: ChatSession
  runningSessionId: string
  selectSession: (id: string) => void
  createSession: (target?: Target) => void
  changeSession: (id: string, action: 'archive' | 'restore' | 'delete') => void
  bindTarget: (target: Target) => void
  bindModel: (model: TaskInput['model']) => void
  approvalMode: ApprovalMode
  setApprovalMode: (mode: ApprovalMode) => void
  usage: UsageMetrics
  draft: string
  setDraft: (value: string) => void
  goal: string
  paused: boolean
  progress?: Progress
  liveSteps: TraceStep[]
  startedAt: number
  approval?: Extract<TaskEvent, { type: 'approval' }>
  question?: Extract<TaskEvent, { type: 'question' }>
  historyError: boolean
  error: string
  active: boolean
  voice: boolean
  connect: (provider: Parameters<ReturnType<typeof useTaskVoice>['connect']>[0]) => Promise<void>
  start: (goal: string, liveTarget?: Target) => Promise<string>
  control: (...args: Parameters<TaskApi['control']>) => void
  approve: (...args: Parameters<TaskApi['approve']>) => void
  reply: (...args: Parameters<TaskApi['reply']>) => void
}

export function useBrowserTask(
  tabs: Target[],
  fallbackTarget: Target | undefined,
  defaultModel: TaskInput['model'],
  initial: ChatHistory | undefined | null
): BrowserTask {
  const [sessions, setSessions] = useState(
    () => initial?.sessions ?? [makeSession(fallbackTarget, defaultModel)]
  )
  const [activeId, setActiveId] = useState(initial?.activeId ?? '')
  const [historyError, setHistoryError] = useState(false)
  const session = sessions.find((item) => item.id === activeId) ?? sessions[0]
  const currentLiveTarget = resolveTarget(session.target, tabs, fallbackTarget)
  const [runningSessionId, setRunningSessionId] = useState('')
  const [approvalMode, setApprovalModeState] = useState<ApprovalMode>(loadSavedApprovalMode)
  const [goal, setGoal] = useState('')
  const [paused, setPaused] = useState(false)
  const [progress, setProgress] = useState<Progress>()
  const [liveUsage, setLiveUsage] = useState<UsageMetrics | undefined>()
  const [liveSteps, setLiveSteps] = useState<TraceStep[]>([])
  const [startedAt, setStartedAt] = useState(0)
  const [approval, setApproval] = useState<Extract<TaskEvent, { type: 'approval' }>>()
  const [question, setQuestion] = useState<Extract<TaskEvent, { type: 'question' }>>()
  const [error, setError] = useState('')

  const running = useRef(false)
  const runTarget = useRef<Target | undefined>(undefined)
  const goalRef = useRef('')
  const turnStartRef = useRef(0)
  const traceRef = useRef<TraceStep[]>([])
  const approvalModeRef = useRef<ApprovalMode>(approvalMode)
  const approvalDecisionsRef = useRef<Map<string, boolean>>(new Map())
  const questionRepliesRef = useRef<Map<string, string | null>>(new Map())
  const activeSessionRef = useRef<ChatSession>(session)
  const liveTargetRef = useRef<Target | undefined>(currentLiveTarget)
  const voiceTargetRef = useRef<Target | undefined>(undefined)

  useEffect(() => {
    // Never overwrite unreadable history with a new, empty workspace.
    if (initial === null) return
    let current = true
    const history = snapshotHistory(sessions, session.id, runningSessionId, goal)
    window.api.task.saveHistory(history).then(
      () => {
        if (current) setHistoryError(false)
      },
      () => {
        if (current) setHistoryError(true)
      }
    )
    return () => {
      current = false
    }
  }, [initial, sessions, session.id, runningSessionId, goal])

  const active = Boolean(runningSessionId)

  useEffect(() => {
    activeSessionRef.current = session
    liveTargetRef.current = currentLiveTarget
    approvalModeRef.current = approvalMode
  }, [session, currentLiveTarget, approvalMode])

  const setApprovalMode = useCallback((next: ApprovalMode) => {
    setApprovalModeState(next)
    approvalModeRef.current = next
    try {
      localStorage.setItem(APPROVAL_STORAGE_KEY, next)
    } catch {
      /* ignore */
    }
    void window.api.task.setApprovalMode?.(next).catch(() => {})
  }, [])

  const commitTrace = useCallback((updater: (prev: TraceStep[]) => TraceStep[]): void => {
    const next = updater(traceRef.current)
    traceRef.current = next
    setLiveSteps(next)
  }, [])

  useEffect(() => {
    const unsubscribe = window.api.task.onEvent((event) => {
      if (!running.current) return
      const now = Date.now()
      if (event.type === 'target') {
        if (runTarget.current?.identity !== event.target.identity) return
        runTarget.current = event.target
        setSessions((prev) =>
          prev.map((item) =>
            item.id === event.sessionId ? { ...item, target: event.target } : item
          )
        )
        return
      }
      if (event.type === 'agents') {
        commitTrace((previous) => {
          const next = [...previous]
          for (const worker of event.agents) {
            const id = 'worker-' + worker.id
            const item: TraceStep = {
              id,
              kind: 'worker',
              step: worker.step,
              status:
                worker.state === 'running' ? 'active' : worker.state === 'done' ? 'done' : 'warn',
              startedAt: Date.now(),
              detail: [worker.id, worker.target, worker.state, worker.goal, worker.message]
                .filter(Boolean)
                .join(' · ')
            }
            const index = next.findIndex((t) => t.id === id)
            if (index < 0) next.push(item)
            else next[index] = { ...item, startedAt: next[index].startedAt }
          }
          return next
        })
        return
      }
      if (event.type === 'progress') {
        const { type, step, detail, usage: nextUsage } = event.progress
        setProgress(event.progress)
        if (nextUsage) setLiveUsage(nextUsage)
        commitTrace((prev) => {
          const settled = settleActiveSteps(prev, now, type === 'recovery' ? 'warn' : 'done').map(
            (item, idx, arr) => {
              if (
                type === 'decision' &&
                detail &&
                idx === arr.length - 1 &&
                item.kind === 'observe' &&
                !item.detail
              ) {
                return { ...item, detail }
              }
              return item
            }
          )
          // Avoid duplicate active decision rows when engine updates usage right after decision
          const prevLast = prev.at(-1)
          if (type === 'decision' && prevLast?.kind === 'decision' && prevLast.step === step) {
            return prev
          }
          return [
            ...settled,
            {
              id: crypto.randomUUID(),
              kind: type,
              step,
              status: type === 'compact' ? 'done' : 'active',
              detail: type === 'decision' ? undefined : detail,
              startedAt: now,
              ...(type === 'compact' ? { durationMs: 15 } : {})
            }
          ]
        })
      } else if (event.type === 'auto_approved') {
        commitTrace((prev) => {
          const settled = settleActiveSteps(prev, now, 'done')
          const lastStep = settled.at(-1)?.step ?? 1
          return [
            ...settled,
            {
              id: crypto.randomUUID(),
              kind: 'approval',
              step: lastStep,
              status: 'done',
              detail: event.mode,
              items: event.actions,
              startedAt: now,
              durationMs: 10
            }
          ]
        })
      } else if (event.type === 'approval') {
        setApproval(event)
        commitTrace((prev) => {
          const settled = settleActiveSteps(prev, now, 'done')
          const lastStep = settled.at(-1)?.step ?? 1
          return [
            ...settled,
            {
              id: event.id,
              kind: 'approval',
              step: lastStep,
              status: 'active',
              items: event.actions,
              startedAt: now
            }
          ]
        })
      } else if (event.type === 'question') {
        setQuestion(event)
        commitTrace((prev) => {
          const settled = settleActiveSteps(prev, now, 'done')
          const lastStep = settled.at(-1)?.step ?? 1
          return [
            ...settled,
            {
              id: event.id,
              kind: 'question',
              step: lastStep,
              status: 'active',
              detail: event.question,
              startedAt: now
            }
          ]
        })
      } else {
        setApproval((pending) => (pending?.id === event.id ? undefined : pending))
        setQuestion((pending) => (pending?.id === event.id ? undefined : pending))
        const allowed = approvalDecisionsRef.current.get(event.id)
        const replied = questionRepliesRef.current.get(event.id)
        commitTrace((prev) =>
          prev.map((item) => {
            if (item.id !== event.id || item.status !== 'active') return item
            const rejected = allowed === false || replied === null
            return {
              ...item,
              status: rejected ? 'rejected' : 'done',
              durationMs: Math.max(20, now - item.startedAt)
            }
          })
        )
      }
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
  }, [commitTrace])

  const patchSession = useCallback(
    (id: string, updater: (prev: ChatSession) => ChatSession): void => {
      setSessions((prev) => prev.map((item) => (item.id === id ? updater(item) : item)))
    },
    []
  )

  const selectSession = useCallback((id: string) => {
    setError('')
    setActiveId(id)
  }, [])

  const createSession = useCallback(
    (initialTarget?: Target) => {
      const base = initialTarget ?? currentLiveTarget
      const fresh = makeSession(
        base && { identity: base.identity, origin: base.origin, target: '', newTab: true },
        session.model ?? defaultModel
      )
      setError('')
      setSessions((prev) => [fresh, ...prev])
      setActiveId(fresh.id)
    },
    [currentLiveTarget, session.model, defaultModel]
  )

  const changeSession: BrowserTask['changeSession'] = (id, action) => {
    if (id === runningSessionId || !sessions.some((item) => item.id === id)) return
    setError('')
    const next =
      action === 'delete'
        ? sessions.filter((item) => item.id !== id)
        : sessions.map((item) =>
            item.id === id ? { ...item, archived: action === 'archive' } : item
          )
    if (action === 'restore') setActiveId(id)
    else if (session.id === id) {
      const remaining = next.find((item) => !item.archived)
      const replacement = remaining ?? makeSession(currentLiveTarget, defaultModel)
      if (!remaining) next.unshift(replacement)
      setActiveId(replacement.id)
    }
    setSessions(next)
  }

  const bindTarget = useCallback(
    (next: Target) => {
      if (session.id === runningSessionId) return
      setError('')
      patchSession(session.id, (item) => ({ ...item, target: next }))
    },
    [session.id, runningSessionId, patchSession]
  )

  const bindModel = useCallback(
    (next: TaskInput['model']) => {
      patchSession(session.id, (item) => ({ ...item, model: next }))
    },
    [session.id, patchSession]
  )

  const setDraft = useCallback(
    (value: string) => {
      if (error) setError('')
      patchSession(session.id, (item) => ({ ...item, draft: value }))
    },
    [session.id, patchSession, error]
  )

  async function start(next: string, explicitTarget?: Target): Promise<string> {
    const trimmed = next.trim()
    const current = activeSessionRef.current
    // Always prefer the live resolved tab target so in-tab navigations never send a stale origin.
    const bound = explicitTarget ?? liveTargetRef.current
    if (!bound || !trimmed || running.current) return 'Task unavailable.'
    const chosenModel = current.model ?? defaultModel
    // Only carry prior turns from the same origin so cross-site navigations stay isolated.
    const conversation = current.turns
      .filter((turn) => turn.identity === bound.identity && turn.origin === bound.origin)
      .slice(-8)
      .map((turn) => ({
        goal: turn.goal,
        state: turn.state,
        message: turn.message
      }))

    const beginAt = Date.now()
    running.current = true
    runTarget.current = bound
    goalRef.current = trimmed
    turnStartRef.current = beginAt
    traceRef.current = []
    approvalDecisionsRef.current.clear()
    questionRepliesRef.current.clear()
    setRunningSessionId(current.id)
    setGoal(trimmed)
    setStartedAt(beginAt)
    setLiveSteps([])
    setLiveUsage(undefined)
    setPaused(false)
    setError('')
    setProgress(undefined)
    patchSession(current.id, (item) => ({
      ...item,
      target: bound,
      model: chosenModel,
      title: item.title || summarizeTitle(trimmed),
      draft: ''
    }))

    try {
      const answer = await window.api.task.run({
        sessionId: current.id,
        identity: bound.identity,
        target: bound.target,
        origin: bound.origin,
        goal: trimmed,
        model: chosenModel,
        approvalMode: approvalModeRef.current,
        ...(conversation.length ? { conversation } : {})
      })
      const finishedAt = Date.now()
      const finalGoal = goalRef.current || trimmed
      const latestLive = liveTargetRef.current
      const destination = runTarget.current ?? bound
      const finalTarget =
        latestLive &&
        latestLive.identity === destination.identity &&
        latestLive.target === destination.target
          ? latestLive
          : destination
      const elapsedMs = Math.max(80, finishedAt - turnStartRef.current)
      const rawCode =
        answer.state !== 'done' && /^[A-Z0-9_]+$/.test(answer.message) ? answer.message : undefined
      const endStatus: TraceStatus = answer.state === 'done' ? 'done' : 'warn'
      let finalTrace = settleActiveSteps(traceRef.current, finishedAt, endStatus)
      if (!finalTrace.length) {
        finalTrace = [
          {
            id: crypto.randomUUID(),
            kind: 'observe',
            step: 1,
            status: endStatus,
            startedAt: beginAt,
            durationMs: elapsedMs
          }
        ]
      }
      if (answer.state === 'done') {
        finalTrace = [
          ...finalTrace,
          {
            id: crypto.randomUUID(),
            kind: 'verify',
            step: Math.max(1, answer.steps),
            status: 'done',
            detail: answer.verification ?? 'observed',
            startedAt: finishedAt,
            durationMs: 18
          }
        ]
      }

      setError('')
      patchSession(current.id, (item) => ({
        ...item,
        target: finalTarget,
        title: item.title || summarizeTitle(finalGoal),
        turns: [
          ...item.turns,
          {
            id: crypto.randomUUID(),
            identity: bound.identity,
            goal: finalGoal,
            origin: finalTarget.origin,
            state: answer.state,
            rawCode,
            verification: answer.verification,
            message: answer.message,
            steps: Math.max(answer.steps, finalTrace.length),
            elapsedMs,
            trace: finalTrace,
            usage: answer.usage
          }
        ]
      }))
      if (answer.state !== 'done') return 'Task status: ' + answer.state
      return answer.verification === 'changed'
        ? 'The page text changed. The final outcome is unverified.'
        : 'Answer based on current page text. No action verified.'
    } catch (e) {
      setError(failureCode(e))
      patchSession(current.id, (item) => ({ ...item, draft: item.draft || trimmed }))
      return 'Task failed.'
    } finally {
      running.current = false
      runTarget.current = undefined
      goalRef.current = ''
      traceRef.current = []
      approvalDecisionsRef.current.clear()
      questionRepliesRef.current.clear()
      setRunningSessionId('')
      setGoal('')
      setStartedAt(0)
      setLiveSteps([])
      setLiveUsage(undefined)
      setPaused(false)
      setProgress(undefined)
      setApproval(undefined)
      setQuestion(undefined)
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
        const trimmed = next.trim()
        const now = Date.now()
        goalRef.current = trimmed
        setGoal(trimmed)
        if (runningSessionId) {
          patchSession(runningSessionId, (item) => ({
            ...item,
            title: item.turns.length === 0 ? summarizeTitle(trimmed) : item.title,
            draft: ''
          }))
        }
        commitTrace((prev) => [
          ...settleActiveSteps(prev, now, 'warn'),
          {
            id: crypto.randomUUID(),
            kind: 'update',
            step: prev.at(-1)?.step ?? 1,
            status: 'done',
            detail: trimmed,
            startedAt: now,
            durationMs: 10
          }
        ])
        setProgress(undefined)
      }
    } catch (e) {
      setError(failureCode(e))
      throw e
    }
  }

  const {
    state,
    stop,
    connect: rawConnect,
    proposal
  } = useTaskVoice({
    start: (spokenGoal) => start(spokenGoal),
    update: (next) => control('update', next),
    pause: () => control('pause'),
    cancel: () => control('cancel')
  })
  const voice = state === 'connecting' || state === 'listening'

  useEffect(() => {
    if (voice && voiceTargetRef.current && !sameScope(voiceTargetRef.current, currentLiveTarget)) {
      stop()
    }
  }, [voice, currentLiveTarget, stop])

  const connect = useCallback(
    async (provider: Parameters<typeof rawConnect>[0]) => {
      voiceTargetRef.current = liveTargetRef.current
      await rawConnect(provider)
    },
    [rawConnect]
  )

  const usage = useMemo((): UsageMetrics => {
    const acc = emptyUsage()
    for (const t of session.turns) {
      if (!t.usage) continue
      acc.promptTokens += t.usage.promptTokens
      acc.completionTokens += t.usage.completionTokens
      acc.totalTokens += t.usage.totalTokens
      acc.cacheHitTokens += t.usage.cacheHitTokens
      acc.cacheMissTokens += t.usage.cacheMissTokens
      acc.compactions += t.usage.compactions
      acc.requests += t.usage.requests
      acc.contextTokens = t.usage.contextTokens
      acc.maxContextTokens = t.usage.maxContextTokens || DEFAULT_MAX_CTX
    }
    if (session.id === runningSessionId && liveUsage) {
      acc.promptTokens += liveUsage.promptTokens
      acc.completionTokens += liveUsage.completionTokens
      acc.totalTokens += liveUsage.totalTokens
      acc.cacheHitTokens += liveUsage.cacheHitTokens
      acc.cacheMissTokens += liveUsage.cacheMissTokens
      acc.compactions += liveUsage.compactions
      acc.requests += liveUsage.requests
      acc.contextTokens = liveUsage.contextTokens
      acc.maxContextTokens = liveUsage.maxContextTokens || DEFAULT_MAX_CTX
    }
    return acc
  }, [session.turns, session.id, runningSessionId, liveUsage])

  return {
    sessions,
    session,
    runningSessionId,
    selectSession,
    createSession,
    changeSession,
    bindTarget,
    bindModel,
    approvalMode,
    setApprovalMode,
    usage,
    draft: session.draft,
    setDraft,
    goal,
    paused,
    progress,
    liveSteps,
    startedAt,
    approval,
    question,
    historyError,
    error,
    active,
    start,
    control: (action: Parameters<TaskApi['control']>[0], next?: string) => {
      void control(action, next).catch(() => {})
    },
    approve: (id: string, allow: boolean) => {
      const now = Date.now()
      approvalDecisionsRef.current.set(id, allow)
      commitTrace((prev) =>
        prev.map((item) =>
          item.id === id
            ? {
                ...item,
                status: allow ? 'done' : 'rejected',
                durationMs: item.durationMs ?? Math.max(20, now - item.startedAt)
              }
            : item
        )
      )
      void window.api.task.approve(id, allow).catch((e) => setError(failureCode(e)))
    },
    reply: (id: string, answer: string | null) => {
      const now = Date.now()
      const clean = answer?.trim() || null
      questionRepliesRef.current.set(id, clean)
      commitTrace((prev) =>
        prev.map((item) =>
          item.id === id
            ? {
                ...item,
                status: clean ? 'done' : 'rejected',
                detail: clean ? `${item.detail ?? ''} · ${clean}` : item.detail,
                durationMs: item.durationMs ?? Math.max(20, now - item.startedAt)
              }
            : item
        )
      )
      void window.api.task.reply(id, clean).catch((e) => setError(failureCode(e)))
    },
    voice,
    state,
    stop,
    connect,
    proposal
  }
}
