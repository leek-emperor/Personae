import type { Control, Turn } from './contracts.mjs'

function goalText(text: string): string {
  if (typeof text !== 'string' || !text.trim() || text.length > 8192) throw Error('INVALID_GOAL')
  return text.trim()
}

// A turn ends on every edit or pause. The task lifetime includes time spent paused.
export class TaskControl implements Control {
  revision = 1
  private goal: string
  private paused = false
  private turn = new AbortController()
  private lifetime = new AbortController()
  readonly signal = this.lifetime.signal
  constructor(goal: string) {
    this.goal = goalText(goal)
  }
  update(goal: string): void {
    this.goal = goalText(goal)
    this.replace(false)
  }
  pause(): void {
    if (!this.paused) this.replace(true)
  }
  resume(): void {
    if (this.paused) this.replace(false)
  }
  private replace(paused: boolean): void {
    const stale = this.turn
    this.turn = new AbortController()
    this.paused = paused
    this.revision++
    stale.abort(Error('SUPERSEDED'))
  }
  cancel(reason: 'cancelled' | 'timeout' = 'cancelled'): void {
    this.lifetime.abort(reason)
    this.turn.abort()
  }
  async waitReady(): Promise<Turn> {
    while (this.paused && !this.signal.aborted) {
      const wake = this.turn.signal
      await new Promise<void>((resolve) =>
        wake.addEventListener('abort', () => resolve(), { once: true })
      )
    }
    this.signal.throwIfAborted()
    return { goal: this.goal, revision: this.revision, signal: this.turn.signal }
  }
}
