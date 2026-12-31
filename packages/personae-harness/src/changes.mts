import { setTimeout as delay } from 'node:timers/promises'
import type { BrowserTab } from '../../personae-mcp/client.mjs'

const transientCodes = new Set([
  'STALE_CURSOR',
  'WATCH_TIMEOUT',
  'DOCUMENT_CHANGED',
  'PAGE_LOADING',
  'FRAME_NOT_FOUND',
  'WATCH_BUSY'
])

function errorCode(error: unknown): string {
  if (!(error instanceof Error)) return ''
  if ('code' in error && typeof error.code === 'string') return error.code
  return error.message.match(/^[A-Z][A-Z0-9_]+/)?.[0] ?? ''
}

function isTransientWatchError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const code = errorCode(error)
  if (transientCodes.has(code)) return true
  return /STALE_CURSOR|WATCH_TIMEOUT|DOCUMENT_CHANGED|PAGE_LOADING|FRAME_NOT_FOUND|WATCH_BUSY|target navigated|execution context|cannot find context/i.test(
    error.message
  )
}

// A single passive reader runs alongside model calls and writes. Coalesce updates
// until the next decision. An unrelated ticking clock must not restart inference.
export class PageChanges {
  private readonly lifetime = new AbortController()
  private pulse = new AbortController()
  private readonly fields = new Set<string>()
  readonly signal = this.lifetime.signal

  get current(): AbortSignal {
    return this.pulse.signal
  }

  consume(): string[] {
    const fields = [...this.fields]
    this.fields.clear()
    return fields
  }

  private notify(fields: string[]): void {
    for (const field of fields) this.fields.add(field)
    this.pulse.abort()
    this.pulse = new AbortController()
  }

  async follow(page: BrowserTab): Promise<void> {
    let since: string | undefined
    while (!this.signal.aborted) {
      try {
        const update = await page.watchPage(
          { ...(since ? { since } : {}), timeoutMs: 5000 },
          { signal: this.signal }
        )
        if (since && update.changed) this.notify(update.fields ?? ['page'])
        since = update.cursor
      } catch (error) {
        if (this.signal.aborted) return
        if (isTransientWatchError(error)) {
          const code = errorCode(error)
          if (code !== 'WATCH_TIMEOUT' && code !== 'WATCH_BUSY') {
            since = undefined
            this.notify(['document'])
          }
          await delay(120, undefined, { signal: this.signal }).catch(() => {})
          continue
        }
        // Losing a tab, lease or permission also interrupts pending decisions.
        this.lifetime.abort(error)
      }
    }
  }

  stop(): void {
    this.lifetime.abort()
  }
}

export async function waitForChange(
  pulse: AbortSignal,
  signal: AbortSignal,
  ms: number
): Promise<void> {
  try {
    await delay(ms, undefined, { signal: AbortSignal.any([pulse, signal]) })
  } catch (error) {
    signal.throwIfAborted()
    if (!pulse.aborted) throw error
  }
}
