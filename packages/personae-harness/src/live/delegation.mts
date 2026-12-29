import type { LiveProvider, LiveSession } from './index.mjs'

/** The host owns one fixed identity and tab. Only short, safe-to-speak summaries leave it. */
export interface LiveHost {
  confirm(goal: string, signal: AbortSignal): Promise<boolean>
  start(goal: string): Promise<string>
  update(goal: string): void | Promise<void>
  pause(): void | Promise<void>
  cancel(): void | Promise<void>
}

type Packet = Record<string, unknown>
const isObject = (value: unknown): value is Packet =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The two providers can only propose goals. No protocol field can address a tab or execute an action. */
export function delegations(
  provider: LiveProvider,
  host: LiveHost,
  send: (packet: Packet) => void
): Pick<LiveSession, 'pause' | 'cancel' | 'close'> & { receive(event: Packet): void } {
  const seen = new Set<string>()
  let active: { id: string; cancelled: boolean } | undefined
  let pending: AbortController | undefined
  let transcript: { text: string; end: number }[] = []
  let consumed = -1
  let lastInput = 0
  let closed = false

  function reply(id: string, text: string, error = false): void {
    if (closed) return
    const content = text.slice(0, 500)
    send(
      provider === 'openai'
        ? {
            type: 'session.commentary.append',
            event_id: crypto.randomUUID(),
            delegation_id: id,
            content
          }
        : {
            event_type: 'function_result',
            name: 'browser_task',
            call_id: id,
            is_error: error,
            result: { message: content }
          }
    )
  }

  async function stop(cancel: boolean): Promise<void> {
    transcript = []
    pending?.abort()
    if (!active || active.cancelled) return
    if (cancel) {
      const task = active
      task.cancelled = true
      try {
        await host.cancel()
      } catch {
        task.cancelled = false
        throw Error('LIVE_CANCEL_FAILED')
      }
    } else await host.pause()
  }

  async function propose(id: string, goal: string): Promise<void> {
    const previous = active
    if (!goal || goal.length > 2000 || previous?.cancelled)
      return reply(id, 'Ask the user to restate the task.', true)
    const consent = new AbortController()
    pending = consent
    const timeout = setTimeout(() => consent.abort(), 60000)
    try {
      if (previous) await host.pause()
      if (consent.signal.aborted || previous !== active)
        return reply(id, 'Task no longer current.', true)
      const approved = await Promise.race([
        host.confirm(goal, consent.signal),
        new Promise<false>((resolve) =>
          consent.signal.addEventListener('abort', () => resolve(false), { once: true })
        )
      ])
      if (approved !== true || consent.signal.aborted || previous !== active)
        return reply(id, 'Task not authorized or no longer current.', true)
      if (previous) {
        await host.update(goal)
        if (consent.signal.aborted || active !== previous)
          return reply(id, 'Check current task status.', true)
        reply(previous.id, 'Task revised.')
        previous.id = id
        return
      }
    } catch {
      return reply(id, 'Could not authorize or update the task.', true)
    } finally {
      clearTimeout(timeout)
      if (pending === consent) pending = undefined
    }

    const task = { id, cancelled: false }
    active = task
    try {
      const summary = await host.start(goal)
      reply(task.id, task.cancelled ? 'Stopped. Check page state.' : summary)
    } catch {
      reply(task.id, 'Task stopped. Check page state before retrying.', true)
    } finally {
      active = undefined
      pending?.abort()
    }
  }

  function receive(event: Packet): void {
    if (closed) return
    let id: unknown
    let goal: unknown
    let action: unknown
    if (provider === 'openai') {
      // Client delegation carries only metadata. Consume user speech once; never use assistant speech.
      if (event.type === 'session.input_transcript.delta' && typeof event.delta === 'string') {
        const end = typeof event.end_ms === 'number' ? event.end_ms : Infinity
        if (end <= consumed) return
        if (Date.now() - lastInput > 5000) transcript = []
        if (transcript.length >= 2000) throw Error('LIVE_INPUT_LIMIT')
        transcript.push({ text: event.delta.slice(0, 2001), end })
        lastInput = Date.now()
        return
      }
      const item = event.delegation
      if (
        event.type !== 'session.delegation.created' ||
        !isObject(item) ||
        item.target !== 'client'
      )
        return
      id = item.id
      const timestamp = event.offset_ms ?? item.offset_ms
      const offset = typeof timestamp === 'number' ? timestamp : undefined
      if (offset !== undefined && offset <= consumed) return
      if (typeof id !== 'string' || !id || id.length > 256 || seen.has(id)) return
      const ready = transcript.filter(
        (t) => offset === undefined || t.end === Infinity || t.end <= offset
      )
      transcript = transcript.filter(
        (t) => offset !== undefined && t.end !== Infinity && t.end > offset
      )
      if (offset !== undefined) consumed = offset
      goal =
        Date.now() - lastInput <= 5000
          ? ready
              .map((t) => t.text)
              .join('')
              .trim()
          : ''
    } else {
      if (event.event_type !== 'function_call' || event.name !== 'browser_task') return
      id = event.call_id
      if (isObject(event.arguments)) {
        action = event.arguments.action
        goal = event.arguments.goal
      }
    }
    if (typeof id !== 'string' || !id || id.length > 256 || seen.has(id)) return
    if (seen.size >= 1024) throw Error('LIVE_SESSION_LIMIT')
    seen.add(id)
    pending?.abort()
    if (provider === 'openai') {
      action = /^(?:stop|cancel|停止|取消)[。.!！]?$/i.test(String(goal))
        ? 'cancel'
        : /^(?:pause|暂停|等一下)[。.!！]?$/i.test(String(goal))
          ? 'pause'
          : 'task'
    }
    if (action === 'pause' || action === 'cancel') {
      void stop(action === 'cancel').then(
        () => reply(id, 'Stop requested.'),
        () => reply(id, 'Could not stop. Check the browser.', true)
      )
      return
    }
    if (action !== 'task' || typeof goal !== 'string') return reply(id, 'Invalid request.', true)
    void propose(id, goal.trim())
  }

  return {
    receive,
    pause: () => stop(false),
    cancel: () => stop(true),
    close(): void {
      closed = true
      void stop(true).catch(() => {})
    }
  }
}
