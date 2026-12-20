import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import type { WebContents } from 'electron'
import { currentDialog, type PageWorld, world } from './page-context'

type Guard = () => void
type Projection = { when: string; ref: string; as: string }
type Result = { outcome: string; data: Record<string, string> }
type Watch = {
  id: string
  context: PageWorld
  start(): Promise<void>
  confirm(reads?: Projection[]): Promise<Result>
  dispose(): Promise<void>
}

// A renderer can be frozen or suspended by a native dialog. Keep deadlines,
// cancellation and lease checks in the main process, independent of its timers.
function lifetime(
  wc: WebContents,
  guard: Guard,
  ms: number,
  signal?: AbortSignal
): {
  id: string
  bind(frame?: string): Promise<PageWorld>
  run<T>(work: Promise<T>): Promise<T>
  dispose(finished?: boolean): Promise<void>
} {
  const id = randomUUID()
  let ctx: PageWorld | undefined
  let cancel: (error: unknown) => void
  const stopped = new Promise<never>((_, reject) => {
    cancel = reject
  })
  const abort = (): void => cancel(signal?.reason ?? Error('SESSION_INTERRUPTED'))
  function check(): void {
    guard()
    signal?.throwIfAborted()
    if (wc.isDestroyed()) throw Error('PAGE_DETACHED')
    if (currentDialog(wc)) throw Error('DIALOG_INTERRUPTED')
  }
  check()
  signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(
    () =>
      cancel(
        Error(
          'WAIT_TIMEOUT: condition unmet after ' +
            ms +
            ' ms. Use observe to inspect the page and frame.'
        )
      ),
    ms
  )
  const heartbeat = setInterval(() => {
    try {
      check()
    } catch (error) {
      cancel(error)
    }
  }, 100)
  async function run<T>(work: Promise<T>): Promise<T> {
    const value = await Promise.race([work, stopped])
    check()
    return value
  }
  async function bind(frame?: string): Promise<PageWorld> {
    ctx = await run(world(wc, frame))
    return ctx
  }
  async function dispose(finished = false): Promise<void> {
    clearTimeout(timer)
    clearInterval(heartbeat)
    signal?.removeEventListener('abort', abort)
    // Never wait on a renderer that may still be suspended. An orphaned
    // observer also has a local deadline and is removed on pagehide.
    if (ctx && !finished) void ctx.run('watch_dispose', { id }).catch(() => {})
    ctx = undefined
  }
  // A triggering action can still be blocked in CDP when the plan is aborted.
  void stopped.catch(() => dispose())
  return { id, bind, run, dispose }
}

export async function waitFor(
  wc: WebContents,
  args: Record<string, unknown>,
  guard: Guard,
  signal?: AbortSignal
): Promise<{ matched: true }> {
  if (!(args.selector || args.url || args.text)) throw Error('MISSING_CONDITION')
  const timeoutMs = Math.max(1, Math.min(90000, Number(args.timeoutMs ?? 10000)))
  const task = lifetime(wc, guard, timeoutMs, signal)
  let finished = false
  try {
    for (;;) {
      try {
        const ctx = await task.bind(args.frame as string | undefined)
        const result = await task.run(ctx.run('watch_wait', { ...args, id: task.id, timeoutMs }))
        if (result && ctx.current) {
          finished = true
          return { matched: true }
        }
      } catch (error) {
        // Only standalone read-only waits are allowed to span documents.
        if (
          !/DOCUMENT_CHANGED|FRAME_NOT_FOUND|target navigated|execution context|cannot find context|cannot find frame|no frame with|cannot find object with given id/i.test(
            String(error)
          )
        )
          throw error
      }
      await task.run(sleep(50))
    }
  } finally {
    await task.dispose(finished)
  }
}

export async function arm(
  wc: WebContents,
  frame: string | undefined,
  expect: Record<string, { selector: string }>,
  guard: Guard,
  signal: AbortSignal
): Promise<Watch> {
  const timeoutMs = 10000
  const task = lifetime(wc, guard, timeoutMs, signal)
  try {
    const ctx = await task.bind(frame)
    await task.run(ctx.run('watch_arm', { expect, id: task.id, timeoutMs }))
    return {
      id: task.id,
      context: ctx,
      async start() {
        await task.run(ctx.run('watch_start', { watch: { id: task.id, reads: [] } }))
      },
      async confirm(reads = []) {
        const result = await task.run(ctx.run('watch_confirm', { id: task.id, reads }))
        if (!result || !ctx.current) throw Error('DOCUMENT_CHANGED')
        return result as Result
      },
      dispose: task.dispose
    }
  } catch (err) {
    await task.dispose()
    throw err
  }
}
