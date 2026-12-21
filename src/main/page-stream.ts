import { createHash, randomUUID } from 'node:crypto'
import type { NativeImage, WebContents } from 'electron'
import { currentDialog, watchDialogs, world, type PageWorld } from './page-context'

type Marks = Record<string, string>
type Cursor = { id: string; context: PageWorld; marks: Marks }
type Update = { marks: Marks; payload: Record<string, unknown> }
const cursors = new WeakMap<WebContents, Map<string, Cursor>>()
const active = new WeakSet<WebContents>()
const digest = (value: string | Buffer): string =>
  createHash('sha256').update(value).digest('base64url')

// Serialized into the isolated world. Compare there so unrelated mutations
// never ship page text, links or form values across CDP.
function sample(token: string, timeout: number, prior?: Marks): Update | Promise<Update> {
  // Non-security change fingerprints also work on HTTP pages without SubtleCrypto.
  // Include the tail too, so equal-length edits beyond the summary limits count.
  function mark(value: string): string {
    let a = 0x811c9dc5
    let b = 5381
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i)
      a = Math.imul(a ^ code, 16777619)
      b = Math.imul(b, 33) ^ code
    }
    return value.length + ':' + a + ':' + b
  }
  function read(): Update | undefined {
    const text = document.body?.innerText ?? ''
    const nodes = document.querySelectorAll<HTMLElement>(
      'a[href],button,input:not([type=hidden]),textarea,select,summary,[role]'
    )
    const state: string[] = []
    for (const el of nodes) {
      state.push(
        mark(
          JSON.stringify([
            el.localName,
            el.getAttribute('role'),
            el.getAttribute('aria-label'),
            el.getAttribute('aria-expanded'),
            el.getAttribute('aria-checked'),
            el.getAttribute('aria-hidden'),
            el.getAttribute('aria-selected'),
            el.getAttribute('aria-pressed'),
            el instanceof HTMLAnchorElement ? el.href : el.getAttribute('href'),
            el.getAttribute('type'),
            el.getAttribute('placeholder'),
            el.matches(':disabled,[aria-disabled=true]'),
            el.matches(':checked'),
            el.matches(':read-only'),
            el.checkVisibility({ visibilityProperty: true }),
            (el instanceof HTMLInputElement && el.type !== 'password') ||
            el instanceof HTMLTextAreaElement ||
            el instanceof HTMLSelectElement
              ? el.value
              : undefined
          ])
        )
      )
    }
    const marks = { text: mark(text), route: mark(location.href), controls: mark(state.join('|')) }
    const fields = Object.entries(marks)
      .filter(([k, v]) => prior?.[k] !== v)
      .map(([k]) => k)
    if (!fields.length) return
    return {
      marks,
      payload: {
        fields,
        controls: nodes.length,
        textLength: text.length,
        truncated: text.length > 50000 || nodes.length > 512
      }
    }
  }

  // Sampling and registration are synchronous within one renderer task.
  const first = read()
  if (first) return first
  return new Promise((resolve, reject) => {
    const listeners = new AbortController()
    const observer = new MutationObserver(schedule)
    let timer: number | undefined
    let delay = 40
    // A debugger detach can prevent the host's normal cleanup from arriving.
    const expiry = window.setTimeout(cancel, timeout + 1000)
    function cancel(): void {
      stop()
      reject(Error('WATCH_TIMEOUT'))
    }
    function stop(): void {
      observer.disconnect()
      listeners.abort()
      clearTimeout(timer)
      clearTimeout(expiry)
      Reflect.deleteProperty(window, token)
    }
    function schedule(): void {
      if (timer !== undefined) return
      // Coalesce bursts without postponing the check indefinitely on a busy page.
      timer = window.setTimeout(() => {
        timer = undefined
        try {
          const start = performance.now()
          const update = read()
          if (!update) {
            // Back off on very large, continuously mutating documents.
            delay = Math.max(40, Math.min(400, (performance.now() - start) * 4))
            return
          }
          stop()
          resolve(update)
        } catch (error) {
          stop()
          reject(error)
        }
      }, delay)
    }
    Reflect.set(window, token, { stop: cancel })
    observer.observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true
    })
    const navigation = Reflect.get(window, 'navigation') as EventTarget | undefined
    navigation?.addEventListener('currententrychange', schedule, { signal: listeners.signal })
    for (const event of ['input', 'change', 'popstate', 'hashchange'])
      addEventListener(event, schedule, { capture: true, signal: listeners.signal })
  })
}

// One pending frame per request. Never keep pixels or encoded images in a cursor.
function visualUpdate(
  wc: WebContents,
  previous: Cursor | undefined,
  signal: AbortSignal
): Promise<Update> {
  return new Promise((resolve, reject) => {
    let receivedFrame = false
    let latest: NativeImage | undefined
    let timer: NodeJS.Timeout | undefined
    function deliver(): void {
      const image = latest
      timer = latest = undefined
      if (signal.aborted || !image) return
      try {
        const { width, height } = image.getSize()
        const scale = Math.min(1, 1280 / Math.max(width, height))
        const view =
          scale < 1 ? image.resize({ width: Math.max(1, Math.round(width * scale)) }) : image
        const bytes = view.toJPEG(75)
        if (!bytes.length) throw Error('EMPTY_CAPTURE')
        const frame = digest(bytes)
        if (frame === previous?.marks.frame) return
        resolve({
          marks: { frame },
          payload: {
            base64: bytes.toString('base64'),
            mimeType: 'image/jpeg',
            ...view.getSize(),
            source: { width, height }
          }
        })
      } catch (error) {
        reject(error)
      }
    }
    wc.beginFrameSubscription(false, (image) => {
      if (signal.aborted || image.isEmpty()) return
      receivedFrame = true
      latest = image
      timer ??= setTimeout(deliver, 50)
    })
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        latest = undefined
        if (!wc.isDestroyed()) wc.endFrameSubscription()
      },
      { once: true }
    )
    // No frame event is guaranteed on an idle tab. Compare the current frame
    // even on resume so changes made while the client was busy are detected.
    wc.capturePage()
      .then((image) => {
        if (signal.aborted || receivedFrame) return
        if (image.isEmpty()) return reject(Error('EMPTY_CAPTURE: activate this tab'))
        latest = image
        timer ??= setTimeout(deliver, 0)
      })
      .catch(reject)
  })
}

export async function watchPage(
  wc: WebContents,
  args: Record<string, unknown>,
  guard: () => void,
  signal: AbortSignal
): Promise<unknown> {
  if (!args.scopeKey || !args.target || !args.identity) throw Error('MISSING_SCOPE')
  const visual = args.visual === true
  const key = JSON.stringify([args.scopeKey, args.identity, args.target, visual])
  const history = cursors.get(wc) ?? new Map<string, Cursor>()
  const prior = args.since ? history.get(key) : undefined
  if (args.since && prior?.id !== args.since) throw Error('STALE_CURSOR')
  if (active.has(wc)) throw Error('WATCH_BUSY')
  active.add(wc)
  const token = randomUUID()
  const controller = new AbortController()
  const halt = (reason: string): void => controller.abort(Error(reason))
  const cancel = (): void => halt('SESSION_INTERRUPTED')
  const stale = (): void => halt('STALE_CURSOR')
  const check = (): void => {
    signal.throwIfAborted()
    controller.signal.throwIfAborted()
    guard()
    if (wc.isDestroyed()) throw Error('STALE_CURSOR')
    if (currentDialog(wc)) throw Error('DIALOG_OPEN')
  }
  let context: PageWorld | undefined
  const timeout = Math.min(90000, Math.max(1, Number(args.timeoutMs ?? 5000)))
  const deadline = setTimeout(() => halt('WATCH_TIMEOUT'), timeout)
  const timer = setInterval(() => {
    try {
      check()
    } catch (error) {
      controller.abort(error)
    }
  }, 50)
  signal.addEventListener('abort', cancel, { once: true })
  wc.once('destroyed', stale)
  wc.once('did-navigate', stale)
  wc.once('render-process-gone', stale)
  try {
    const interrupted = new Promise<never>((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), {
        once: true
      })
    })
    check()
    await Promise.race([watchDialogs(wc), interrupted])
    context = await Promise.race([world(wc), interrupted])
    check()
    if (prior && !prior.context.sameDocument(context)) throw Error('STALE_CURSOR')
    const update = visual
      ? visualUpdate(wc, prior, controller.signal)
      : (context.evaluate(
          `(${sample.toString()})(...${JSON.stringify([token, timeout, prior?.marks])})`
        ) as Promise<Update>)
    const { marks, payload } = await Promise.race([update, interrupted])
    check()
    history.set(key, { id: token, context, marks })
    if (history.size > 8) history.delete(history.keys().next().value!)
    cursors.set(wc, history)
    return { cursor: token, changed: true, visual, ...payload }
  } catch (error) {
    if (prior && error instanceof Error && error.message === 'WATCH_TIMEOUT') {
      guard()
      return { cursor: prior.id, changed: false, visual }
    }
    throw error
  } finally {
    clearTimeout(deadline)
    clearInterval(timer)
    signal.removeEventListener('abort', cancel)
    wc.off('destroyed', stale)
    wc.off('did-navigate', stale)
    wc.off('render-process-gone', stale)
    controller.abort()
    if (context && prior && !visual && !wc.isDestroyed()) {
      const item = 'window[' + JSON.stringify(token) + ']'
      void context.evaluate(item + '?.stop()').catch(() => {})
    }
    active.delete(wc)
  }
}
