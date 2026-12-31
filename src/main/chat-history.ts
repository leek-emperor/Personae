import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ChatHistory } from '../shared/tasks'

function validate(history: ChatHistory): void {
  if (
    !Array.isArray(history?.sessions) ||
    !history.sessions.some((item) => item?.id === history.activeId) ||
    !history.sessions.every(
      (item) =>
        typeof item?.id === 'string' &&
        (item.archived === undefined || typeof item.archived === 'boolean') &&
        typeof item.title === 'string' &&
        typeof item.draft === 'string' &&
        (!item.target ||
          (item.target.target === '' &&
            typeof item.target.identity === 'string' &&
            typeof item.target.origin === 'string')) &&
        Array.isArray(item.turns) &&
        item.turns.every(
          (turn) =>
            typeof turn?.goal === 'string' &&
            typeof turn.message === 'string' &&
            Array.isArray(turn.trace) &&
            turn.trace.every((step) => typeof step?.kind === 'string')
        )
    )
  )
    throw Error('INVALID_CHAT_HISTORY')
}

export class ChatHistoryStore {
  private readonly path: string
  private readonly userData: string
  private readonly knownIds = new Set<string>()
  private pending?: ChatHistory
  private timer?: NodeJS.Timeout
  private completion?: {
    promise: Promise<void>
    resolve: () => void
    reject: (error: unknown) => void
  }

  constructor(userData: string) {
    this.userData = userData
    this.path = join(userData, 'chat-history.json')
  }

  toolResultDir(sessionId: string): string {
    if (typeof sessionId !== 'string' || !/^[a-z0-9_-]{1,100}$/.test(sessionId))
      throw Error('INVALID_SESSION_ID')
    return join(this.userData, 'tool-results', sessionId)
  }

  read(): ChatHistory | undefined {
    if (this.pending) return this.pending
    try {
      const history = JSON.parse(readFileSync(this.path, 'utf8'))
      validate(history)
      for (const item of history.sessions) this.knownIds.add(item.id)
      return history
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
  }

  // Coalesce edits in the main process so closing the window cannot discard the timer.
  save(history: ChatHistory): Promise<void> {
    validate(history)
    for (const item of history.sessions) this.knownIds.add(item.id)
    this.pending = history
    if (!this.completion) {
      this.completion = Promise.withResolvers<void>()
      this.timer = setTimeout(() => this.flush(), 120)
    }
    return this.completion.promise
  }

  flush(): void {
    if (!this.pending || !this.completion) return
    clearTimeout(this.timer)
    const tmp = this.path + '.tmp'
    try {
      writeFileSync(tmp, JSON.stringify(this.pending), { mode: 0o600 })
      renameSync(tmp, this.path)
      // Archive keeps the ID. Only remove result files after committing a deletion.
      const retained = new Set(this.pending.sessions.map((item) => item.id))
      for (const id of this.knownIds) {
        if (retained.has(id)) continue
        rmSync(this.toolResultDir(id), { recursive: true, force: true })
        this.knownIds.delete(id)
      }
      this.completion.resolve()
    } catch (error) {
      this.completion.reject(error)
    }
    this.pending = undefined
    this.completion = undefined
  }
}
