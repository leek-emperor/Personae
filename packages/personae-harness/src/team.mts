import type { BrowserSession, Tab } from '../../personae-mcp/client.mjs'
import type {
  UsageMetrics,
  RunOptions,
  WorkerCommand,
  WorkerStatus,
  PriorTurn
} from './contracts.mjs'
import { TaskControl } from './control.mjs'
import { runEngine } from './engine.mjs'
import { ToolResults } from './tool-results.mjs'

type Job = {
  goal: string
  status: WorkerStatus
  origin: string
  control: TaskControl
  finished: Promise<void>
  turns: PriorTurn[]
}

export function serial(): <T>(work: () => Promise<T>) => Promise<T> {
  let tail = Promise.resolve()
  return <T,>(work: () => Promise<T>): Promise<T> => {
    const result = tail.then(work)
    tail = result.then(
      () => {},
      () => {}
    )
    return result
  }
}

// Only browser calls occupy the lease's writer lane. Inference can run concurrently.
export function sharedBrowser(session: BrowserSession): BrowserSession {
  const queue = serial()
  function wrap<T extends object>(source: T): T {
    return new Proxy(source, {
      get(obj, key) {
        const fn = Reflect.get(obj, key)
        if (typeof fn !== 'function' || key === 'watchPage' || key === 'receipt') return fn
        if (key === 'tab') return (target: string) => wrap(session.tab(target))
        return (...args: unknown[]) => queue(() => fn.apply(obj, args))
      }
    })
  }
  return wrap(session)
}

export class Team {
  private jobs = new Map<string, Job>()
  private closed = false
  private totals = {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    cacheHitTokens: 0,
    cacheMissTokens: 0,
    requests: 0,
    compactions: 0
  }
  // Context occupancy belongs to the parent. Billed tokens span the whole team.
  usage(parent: UsageMetrics): UsageMetrics {
    const combined = { ...parent }
    for (const key of Object.keys(this.totals) as (keyof typeof this.totals)[])
      combined[key] += this.totals[key]
    return combined
  }
  constructor(
    private session: BrowserSession,
    private options: RunOptions
  ) {}
  list(): WorkerStatus[] {
    return Array.from(this.jobs.values(), (j) => ({ ...j.status }))
  }
  private publish(): void {
    this.options.onAgents?.(this.list())
  }
  busy(): boolean {
    return this.list().some((s) => s.state === 'running')
  }
  claimed(target: string, id?: string): boolean {
    return this.list().some((s) => s.state === 'running' && s.target === target && s.id !== id)
  }
  pause(): void {
    for (const job of this.jobs.values()) job.control.pause()
  }
  resume(): void {
    for (const job of this.jobs.values()) job.control.resume()
  }
  cancel(): void {
    for (const job of this.jobs.values()) job.control.cancel()
  }
  async settle(): Promise<void> {
    await Promise.all([...this.jobs.values()].map((j) => j.finished))
  }
  async close(): Promise<void> {
    this.closed = true
    this.cancel()
    await this.settle()
  }
  async command(d: WorkerCommand, tabs: Tab[] = []): Promise<WorkerStatus[]> {
    if (this.closed) throw Error('SESSION_ENDED')
    if (d.type === 'spawn_agent') {
      if (this.jobs.size >= 4) throw Error('AGENT_LIMIT')
      const tab = tabs.find((t) => t.tabId === d.target)
      if (!tab || !/^https?:\/\//.test(tab.url)) throw Error('TARGET_NOT_FOUND')
      if (this.claimed(d.target)) throw Error('TAB_IN_USE')
      const id = 'agent-' + (this.jobs.size + 1)
      const control = new TaskControl(d.goal)
      const job: Job = {
        goal: d.goal,
        control,
        origin: new URL(tab.url).origin,
        status: { id, goal: d.goal.slice(0, 256), target: d.target, state: 'running', step: 0 },
        turns: [],
        finished: Promise.resolve()
      }
      this.jobs.set(id, job)
      job.finished = this.execute(job)
      return [{ ...job.status }]
    }
    if (d.type === 'agent_status' && d.id === undefined) return this.list()
    const job = this.jobs.get(d.id ?? '')
    if (!job) throw Error('UNKNOWN_AGENT')
    if (d.type === 'interrupt_agent') {
      job.control.cancel()
      await job.finished
    }
    if (d.type === 'wait_agent') {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          job.finished,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 15000)
          })
        ])
      } finally {
        clearTimeout(timer)
      }
    }
    if (d.type === 'message_agent') {
      if (!d.message.trim()) throw Error('INVALID_GOAL')
      if (this.claimed(job.status.target, job.status.id)) throw Error('TAB_IN_USE')
      if (job.status.state === 'running') {
        if (job.control.signal.aborted) throw Error('AGENT_STOPPING')
        const goal = job.goal + '\nFollow-up: ' + d.message
        job.control.update(goal)
        job.goal = goal
        job.status.goal = goal.slice(-256)
        this.publish()
      } else {
        job.control = new TaskControl(d.message)
        job.goal = d.message
        job.status = {
          id: job.status.id,
          target: job.status.target,
          state: 'running',
          goal: d.message.slice(0, 256),
          step: 0
        }
        job.finished = this.execute(job)
      }
    }
    return [{ ...job.status }]
  }
  private async execute(job: Job): Promise<void> {
    const { status, control } = job
    let timeout = setTimeout(() => control.cancel('timeout'), 180000)
    try {
      this.publish()
      const result = await runEngine(
        this.session,
        {
          ...this.options,
          target: status.target,
          origin: job.origin,
          conversation: job.turns,
          recordSkill: false,
          maxSteps: Math.min(this.options.maxSteps ?? 40, 40),
          onTarget: (target, origin) => {
            status.target = target
            job.origin = origin
            this.publish()
          },
          onProgress: (e) => {
            clearTimeout(timeout)
            timeout = setTimeout(() => control.cancel('timeout'), 180000)
            status.step = e.step
            this.publish()
          }
        },
        control,
        this,
        status.id
      )
      if (result.usage) {
        for (const key of Object.keys(this.totals) as (keyof typeof this.totals)[])
          this.totals[key] += result.usage[key]
      }
      const preview = await new ToolResults(this.options.toolResultDir).preview({
        url: '',
        text: result.message,
        elements: []
      })
      status.message = preview.text
      if (preview.fullResultPath) status.fullResultPath = preview.fullResultPath
      status.state =
        control.signal.aborted && result.message !== 'ACTION_OUTCOME_UNKNOWN'
          ? control.signal.reason
          : result.state
      job.turns = [
        ...job.turns.slice(-7),
        { goal: job.goal, state: result.state, message: result.message }
      ]
    } catch {
      status.state = control.signal.aborted ? control.signal.reason : 'blocked'
      status.message = 'Worker stopped. Verify the page before retrying any action.'
    } finally {
      clearTimeout(timeout)
      this.publish()
    }
  }
}
