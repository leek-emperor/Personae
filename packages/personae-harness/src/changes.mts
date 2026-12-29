import { setTimeout as delay } from 'node:timers/promises'
import type { BrowserTab } from '../../personae-mcp/client.mjs'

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
        if (since && error instanceof Error && 'code' in error && error.code === 'STALE_CURSOR') {
          since = undefined
          this.notify(['document'])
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
