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

// Runs in Personae's isolated world. Install before sampling so a synchronous
// change between the sample and the long poll cannot disappear.
function sample(token: string, subscribe: boolean): unknown {
  if (subscribe) {
    const navigation = Reflect.get(window, 'navigation') as EventTarget | undefined
    let stop!: () => void
    const dirty = new Promise<void>((resolve) => {
      const observer = new MutationObserver(() => stop())
      stop = () => {
        observer.disconnect()
        navigation?.removeEventListener('currententrychange', stop)
        removeEventListener('change', stop, true)
        removeEventListener('popstate', stop)
        removeEventListener('hashchange', stop)
        resolve()
      }
      observer.observe(document, {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true
      })
      navigation?.addEventListener('currententrychange', stop)
      addEventListener('change', stop, true)
      addEventListener('popstate', stop)
      addEventListener('hashchange', stop)
    })
    Reflect.set(window, token, { dirty, stop })
  }
  const text = document.body?.innerText ?? ''
  const nodes = document.querySelectorAll<HTMLElement>(
    'a[href],button,input:not([type=hidden]),textarea,select,summary,[role]'
  )
  const state: unknown[] = []
  for (let i = 0; i < Math.min(nodes.length, 512); i++) {
    const el = nodes[i]
    state.push([
      el.localName,
      el.getAttribute('aria-label')?.slice(0, 120),
      el.getAttribute('aria-expanded')?.slice(0, 12),
      el.matches(':disabled,[aria-disabled=true]'),
      el.matches(':checked,[aria-checked=true]')
    ])
  }
  return {
    text: text.slice(0, 50000),
    route: location.href,
    state,
    controls: nodes.length,
    textLength: text.length,
    truncated: text.length > 50000 || nodes.length > 512
  }
}

async function domUpdate(
  context: PageWorld,
  previous: Cursor | undefined,
  token: string,
  check: () => void
): Promise<Update> {
  const read = async (subscribe: boolean): Promise<Update> => {
    check()
    const { text, route, state, ...summary } = (await context.evaluate(
      '(' + sample.toString() + ')(' + JSON.stringify(token) + ',' + subscribe + ')'
    )) as {
      text: string
      route: string
      state: unknown
      controls: number
      textLength: number
      truncated: boolean
    }
    const marks = {
      text: digest(summary.textLength + ':' + text),
      route: digest(route),
      controls: digest(summary.controls + ':' + JSON.stringify(state))
    }
    const fields = Object.entries(marks)
      .filter(([k, v]) => previous?.marks[k] !== v)
      .map(([k]) => k)
    return { marks, payload: { ...summary, fields } }
  }
  const first = await read(!!previous)
  if (!previous || (first.payload.fields as string[]).length) return first
  check()
  await context.evaluate('window[' + JSON.stringify(token) + '].dirty')
  const next = await read(false)
  next.payload.dirty = true
  return next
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
    if (prior && prior.context !== context) throw Error('STALE_CURSOR')
    const update = visual
      ? visualUpdate(wc, prior, controller.signal)
      : domUpdate(context, prior, token, check)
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
      void context.evaluate(item + '?.stop(); delete ' + item).catch(() => {})
    }
    active.delete(wc)
  }
}
