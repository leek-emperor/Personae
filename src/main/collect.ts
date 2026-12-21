import { setTimeout as sleep } from 'node:timers/promises'

type Args = Record<string, unknown>
type Helpers = {
  evaluate: (expression: string) => Promise<unknown>
  operate: (name: string, args: Args) => Promise<unknown>
  guard: () => void
  signal: AbortSignal
}
type Query = {
  rows: string
  key: string
  where?: { field: string; equals: string }
  pages?: { next: string; cursor: string; end: string; max: number }
  version?: string
  total?: string
}
type Page = {
  cursor: string
  end: boolean
  version: string
  total?: number
  entries: [string, string][]
}
type Read = Page | { reason: string } | { count: number }
type Result = { scope: 'pages' | 'dom'; pages: number } & (
  { complete: true; count: number } | { complete: false; reason: string }
)

// Serialized into the selected frame's isolated world. Read all markers and rows
// in one turn. Only paginated collections need to send keys across CDP.
async function readPage(q: Query, previous: string): Promise<Read> {
  const visible = (el: HTMLElement): boolean =>
    el.checkVisibility({ visibilityProperty: true }) && !el.closest('[inert],[aria-hidden=true]')
  const matches = (selector: string): HTMLElement[] =>
    Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(visible)
  const marker = (selector: string): string => {
    const elements = matches(selector)
    if (elements.length !== 1 || elements[0].closest('[aria-busy=true]')) return ''
    const value = elements[0].innerText?.trim()
    return value && value.length <= 128 ? value : ''
  }
  // Catch synchronous page turns immediately. Bound each observer lifetime
  // so the host can check cancellation even if the page never changes.
  if (q.pages && previous) {
    const { cursor } = q.pages
    const ready = (): boolean => {
      const current = marker(cursor)
      const row = document.querySelector(q.rows)
      return !!current && current !== previous && !!row && !row.closest('[aria-busy=true]')
    }
    if (!ready()) {
      await new Promise<void>((resolve) => {
        const finish = (): void => {
          clearTimeout(timer)
          observer.disconnect()
          resolve()
        }
        const observer = new MutationObserver(() => {
          if (ready()) finish()
        })
        const timer = setTimeout(finish, 200)
        observer.observe(document, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true
        })
      })
      if (!ready()) return { reason: 'UNCHANGED_CURSOR' }
    }
  }
  const cursor = q.pages ? marker(q.pages.cursor) : ''
  if (q.pages && !cursor) return { reason: 'INVALID_CURSOR' }
  const version = q.version ? marker(q.version) : ''
  if (q.version && !version) return { reason: 'INVALID_VERSION' }
  const totalText = q.total ? marker(q.total) : ''
  if (q.total && !/^\d+$/.test(totalText)) return { reason: 'INVALID_TOTAL' }
  const total = q.total ? Number(totalText) : undefined
  const ends = q.pages ? matches(q.pages.end).length : 0
  if (ends > 1) return { reason: 'AMBIGUOUS_END' }
  if (q.pages) {
    const next = matches(q.pages.next)
    const enabled = next.filter((el) => !el.matches(':disabled, [aria-disabled=true]'))
    if (ends && enabled.length) return { reason: 'AMBIGUOUS_END' }
    if (!ends && (next.length !== 1 || !enabled.length)) return { reason: 'INVALID_NEXT' }
  }

  const rows = document.querySelectorAll<HTMLElement>(q.rows)
  if (rows.length > 10000) return { reason: 'ROW_LIMIT' }
  const values = new Map<string, string>()
  for (const row of rows) {
    if (!visible(row)) continue
    if (row.closest('[aria-busy=true]')) return { reason: 'PAGE_BUSY' }
    const key = row.getAttribute(q.key)
    if (!key?.trim() || key.length > 128) return { reason: 'INVALID_KEY' }
    const value = q.where ? row.getAttribute(q.where.field) : ''
    if (value === null || value.length > 128) return { reason: 'INVALID_FIELD' }
    if (values.has(key) && values.get(key) !== value) return { reason: 'KEY_CONFLICT' }
    values.set(key, value)
  }
  if (!values.size && total !== 0) return { reason: 'NO_ROWS' }
  if (total !== undefined && (values.size > total || total > 50000))
    return { reason: 'INVALID_TOTAL' }
  if (!q.pages) {
    if (total !== undefined && values.size !== total) return { reason: 'TOTAL_MISMATCH' }
    let count = 0
    for (const value of values.values()) if (!q.where || value === q.where.equals) count++
    return { count }
  }
  return { cursor, version, total, end: !!ends, entries: [...values] }
}

// Renderer timers can be suspended in background tabs. Race only reads against
// a host deadline. A late result is ignored and cannot trigger a page turn.
async function readBefore(
  evaluate: Helpers['evaluate'],
  expression: string,
  ms: number,
  signal: AbortSignal
): Promise<Read> {
  signal.throwIfAborted()
  if (ms <= 0) return { reason: 'PAGE_TIMEOUT' }
  let timer: NodeJS.Timeout | undefined
  let abort: () => void
  const timeout = new Promise<Read>((resolve, reject) => {
    timer = setTimeout(() => resolve({ reason: 'PAGE_TIMEOUT' }), ms)
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    return await Promise.race([evaluate(expression) as Promise<Read>, timeout])
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort!)
  }
}

// Inputs are validated by the shared catalog. A page turn is an explicit
// action. Never retry it, even if its resulting cursor cannot be verified.
export async function collect(
  args: Args,
  { evaluate, operate, guard, signal }: Helpers
): Promise<Result> {
  const { rows, key, where, version, total, pages } = args as Query
  const query = JSON.stringify({ rows, key, where, version, total, pages })
  const scope = pages ? 'pages' : 'dom'
  let read = 0
  const partial = (reason: string): Result => ({
    complete: false as const,
    scope,
    pages: read,
    reason
  })
  if (pages && !version) return partial('VERSION_REQUIRED')
  if (pages && !total) return partial('TOTAL_REQUIRED')
  const check = (): void => {
    signal.throwIfAborted()
    guard()
  }
  const values = new Map<string, string>()
  const visited = new Set<string>()
  let source: { version: string; total?: number } | undefined
  let previous = ''
  let waitUntil = Date.now() + 4000
  const waitForRows = async (): Promise<boolean> => {
    if (Date.now() + 100 >= waitUntil) return false
    await sleep(100, undefined, { signal })
    return true
  }
  for (;;) {
    check()
    const snapshot = await readBefore(
      evaluate,
      '(' + readPage.toString() + ')(' + query + ',' + JSON.stringify(previous) + ')',
      waitUntil - Date.now(),
      signal
    )
    check()
    if ('reason' in snapshot) {
      if (snapshot.reason === 'UNCHANGED_CURSOR') continue
      if (
        pages &&
        (snapshot.reason === 'PAGE_BUSY' || snapshot.reason === 'NO_ROWS') &&
        (await waitForRows())
      )
        continue
      return partial(snapshot.reason)
    }
    if ('count' in snapshot) return { complete: true, scope, pages: 1, count: snapshot.count }
    const { cursor, entries } = snapshot
    source ??= { version: snapshot.version, total: snapshot.total }
    if (snapshot.version !== source.version) return partial('VERSION_CHANGED')
    if (snapshot.total !== source.total) return partial('TOTAL_CHANGED')
    if (pages) {
      if (visited.has(cursor)) return partial('CURSOR_LOOP')
      if (/^\d+$/.test(cursor) && Number(cursor) !== read + 1) return partial('CURSOR_GAP')
    }
    // A cursor can change before the old rows are replaced or the last
    // chunk arrives. Retry only the read, never Next or a partial merge.
    let size = values.size
    for (const [id, value] of entries) {
      if (!values.has(id)) size++
      else if (values.get(id) !== value) return partial('KEY_CONFLICT')
    }
    if (source.total === undefined) return partial('INVALID_TOTAL')
    if (size > source.total) return partial('TOTAL_MISMATCH')
    if ((previous && size === values.size) || (snapshot.end && size < source.total)) {
      if (await waitForRows()) continue
      return partial(snapshot.end ? 'TOTAL_MISMATCH' : 'NO_PROGRESS')
    }
    visited.add(cursor)
    for (const [id, value] of entries) values.set(id, value)
    read++
    if (snapshot.end) {
      let count = 0
      for (const value of values.values()) if (!where || value === where.equals) count++
      return { complete: true as const, scope, pages: read, count }
    }
    if (!pages || read >= pages.max) return partial('PAGE_LIMIT')
    previous = cursor
    check()
    const response = await operate('click', { ref: pages.next })
    if ((response as { dialog?: unknown })?.dialog) return partial('DIALOG_INTERRUPTED')
    waitUntil = Date.now() + 4000
  }
}
