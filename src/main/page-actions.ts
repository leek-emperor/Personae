import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import type { WebContents, DownloadItem } from 'electron'
import { identityManager } from './identity'
import { inPage } from './page-world'

type Args = Record<string, unknown>
type Guard = () => void
const dialogs = new WeakMap<WebContents, unknown>()
const watched = new WeakSet<WebContents>()
export async function watchDialogs(wc: WebContents): Promise<void> {
  if (watched.has(wc)) return
  const dbg = wc.debugger
  if (!dbg.isAttached()) dbg.attach('1.3')
  watched.add(wc)
  dbg.on('message', (_e, event, params) => {
    if (event === 'Page.javascriptDialogOpening')
      dialogs.set(wc, { type: params.type, message: params.message })
    if (event === 'Page.javascriptDialogClosed') dialogs.delete(wc)
  })
  dbg.once('detach', () => {
    watched.delete(wc)
    dialogs.delete(wc)
  })
  await dbg.sendCommand('Page.enable')
}

interface World {
  left: number
  top: number
  evaluate(expression: string, byValue?: boolean): Promise<unknown>
  run(name: string, args: Args): Promise<unknown>
}
async function world(wc: WebContents, frame?: string): Promise<World> {
  const send = (method: string, args?: Args): ReturnType<Electron.Debugger['sendCommand']> =>
    wc.debugger.sendCommand(method, args)
  const tree = await send('Page.getFrameTree')
  let frameId = tree.frameTree.frame.id
  let left = 0,
    top = 0
  if (frame) {
    const { root } = await send('DOM.getDocument')
    const { nodeIds } = await send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: frame })
    if (nodeIds.length !== 1) throw Error('FRAME_NOT_UNIQUE')
    const { node } = await send('DOM.describeNode', { nodeId: nodeIds[0] })
    if (!node.frameId) throw Error('FRAME_NOT_FOUND')
    frameId = node.frameId
    const rect = await wc.executeJavaScriptInIsolatedWorld(912, [
      { code: '(' + inPage.toString() + ')("frame",' + JSON.stringify({ selector: frame }) + ')' }
    ])
    left = rect.left
    top = rect.top
  }
  const { executionContextId: contextId } = await send('Page.createIsolatedWorld', {
    frameId,
    worldName: 'Personae.Actions'
  })
  async function evaluate(expression: string, byValue = true): Promise<unknown> {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression,
      contextId,
      returnByValue: byValue,
      userGesture: true
    })
    if (exceptionDetails)
      throw Error(exceptionDetails.exception?.description?.split('\n')[0] || exceptionDetails.text)
    return byValue ? result.value : result.objectId
  }
  return {
    left,
    top,
    evaluate,
    run: (name: string, args: Args) =>
      evaluate(
        '(' +
          inPage.toString() +
          ')(' +
          JSON.stringify(name) +
          ',' +
          JSON.stringify(args) +
          ',"' +
          randomUUID() +
          '")'
      )
  }
}

function legacy(command: string): { name: string; args: Args } {
  const [op, arg, ...tail] = command.trim().split(/\s+/)
  switch (op) {
    case 'snapshot':
      return { name: 'snapshot', args: {} }
    case 'press':
      return { name: 'press', args: { key: arg } }
    case 'open':
      return { name: 'navigate', args: { url: arg } }
    case 'click':
      return { name: 'click', args: { ref: arg } }
    case 'fill':
      return { name: 'fill', args: { ref: arg, text: tail.join(' ').replace(/^"(.*)"$/, '$1') } }
    case 'get':
      if (arg === 'url' || arg === 'text') return { name: 'get_' + arg, args: { ref: tail[0] } }
  }
  throw Error('UNSUPPORTED_LEGACY_STEP')
}
const safeBatch = new Set([
  'navigate',
  'snapshot',
  'get_url',
  'get_text',
  'observe',
  'wait_for',
  'frame_snapshot',
  'scroll',
  'fill',
  'select',
  'press',
  'hover',
  'click'
])
async function batch(wc: WebContents, a: Args, guard: Guard): Promise<unknown> {
  if (!Array.isArray(a.commands) || !a.commands.length || a.commands.length > 200)
    throw Error('INVALID_BATCH')
  const steps = a.commands.map((item) => {
    const step = typeof item === 'string' ? legacy(item) : item
    if (!safeBatch.has(step?.name)) throw Error('UNSUPPORTED_BATCH_STEP')
    return step
  })
  const results: unknown[] = []
  let last: string | undefined
  for (const step of steps) {
    try {
      const result = await operate(
        wc,
        step.name,
        { frame: a.frame, snapshotId: last, ...step.args },
        guard
      )
      if (result && typeof result === 'object' && 'snapshotId' in result)
        last = String(result.snapshotId)
      results.push(result)
      if (dialogs.has(wc)) break
    } catch (err) {
      throw Error('BATCH_STOPPED step ' + (results.length + 1) + ': ' + String(err))
    }
  }
  return { results, dialog: dialogs.get(wc) }
}

async function download(
  wc: WebContents,
  click: () => Promise<unknown>,
  timeout: number,
  guard: Guard
): Promise<unknown> {
  const session = wc.session
  let item: DownloadItem | undefined
  let finished: { state: string; path: string } | undefined
  const listen = (_event: Electron.Event, candidate: DownloadItem, source: WebContents): void => {
    if (source === wc && !item) {
      item = candidate
      item.once('done', (_, state) => {
        finished = { state, path: candidate.getSavePath() }
      })
    }
  }
  session.on('will-download', listen)
  try {
    await click()
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      guard()
      if (finished) return finished
      await sleep(100)
    }
    throw Error('DOWNLOAD_TIMEOUT: inspect downloads before retry')
  } finally {
    session.off('will-download', listen)
  }
}

async function operate(wc: WebContents, name: string, a: Args, guard: Guard): Promise<unknown> {
  guard()
  if (name === 'get_url') return wc.getURL()
  if (name === 'get_dialog') return dialogs.get(wc) ?? null
  if (name === 'handle_dialog') {
    if (typeof a.accept !== 'boolean') throw Error('MISSING_DECISION')
    return wc.debugger.sendCommand('Page.handleJavaScriptDialog', {
      accept: a.accept,
      promptText: a.text
    })
  }
  if (dialogs.has(wc)) throw Error('DIALOG_OPEN')
  if (name === 'navigate') {
    const url = new URL(String(a.url))
    if (!['http:', 'https:'].includes(url.protocol)) throw Error('INVALID_PROTOCOL')
    await wc.loadURL(url.href)
    return wc.getURL()
  }
  if (name === 'screenshot') {
    const png = (await wc.capturePage()).toPNG()
    guard()
    if (!a.path) return { base64: png.toString('base64'), mimeType: 'image/png' }
    if (typeof a.path !== 'string' || !isAbsolute(a.path) || !a.path.endsWith('.png'))
      throw Error('ABSOLUTE_PNG_PATH_REQUIRED')
    await writeFile(a.path, png, { flag: 'wx', mode: 0o600 })
    return { path: a.path }
  }
  if (name === 'eval_js') return wc.executeJavaScript(String(a.expression))
  if (name === 'press') {
    const key = String(a.key)
    if (
      !/^(Enter|Tab|Backspace|Delete|Escape|Space|Home|End|Arrow(Up|Down|Left|Right)|[a-z0-9])$/i.test(
        key
      )
    )
      throw Error('UNSUPPORTED_KEY')
    const text = key === 'Enter' ? '\r' : key === 'Space' ? ' ' : key.length === 1 ? key : undefined
    for (const type of ['keyDown', 'keyUp'])
      await wc.debugger.sendCommand('Input.dispatchKeyEvent', {
        type,
        key,
        windowsVirtualKeyCode: key === 'Enter' ? 13 : undefined,
        text: type === 'keyDown' ? text : undefined
      })
    return { ok: true }
  }
  const timeout = Math.max(
    100,
    Math.min(90000, Number(a.timeoutMs ?? (name === 'download_file' ? 60000 : 10000)))
  )
  if (name === 'frame_snapshot' && !a.frame) throw Error('MISSING_FRAME')
  const get = (): Promise<World> => world(wc, a.frame ? String(a.frame) : undefined)
  if (name === 'wait_for') {
    if (!(a.selector || a.url || a.text)) throw Error('MISSING_CONDITION')
    const end = Date.now() + timeout
    do {
      guard()
      try {
        if (await (await get()).run(name, a)) return { matched: true }
      } catch (err) {
        if (!/context|FRAME_NOT_UNIQUE|navigat/i.test(String(err))) throw err
      }
      await sleep(120)
    } while (Date.now() < end)
    throw Error('WAIT_TIMEOUT')
  }
  const ctx = await get()
  guard()
  if (name === 'upload_file') {
    if (typeof a.path !== 'string' || !isAbsolute(a.path)) throw Error('ABSOLUTE_PATH_REQUIRED')
    const objectId = await ctx.evaluate(
      'document.querySelector(' + JSON.stringify(String(a.selector)) + ')',
      false
    )
    if (!objectId) throw Error('ELEMENT_NOT_FOUND')
    try {
      guard()
      return await wc.debugger.sendCommand('DOM.setFileInputFiles', { objectId, files: [a.path] })
    } finally {
      await wc.debugger.sendCommand('Runtime.releaseObject', { objectId }).catch(() => {})
    }
  }
  if (name === 'download_file') return download(wc, () => ctx.run(name, a), timeout, guard)
  const result = await ctx.run(name, a)
  if (['hover', 'fill', 'click', 'select'].includes(name)) {
    const point = result as { x: number; y: number }
    const x = point.x + ctx.left,
      y = point.y + ctx.top
    if (name === 'hover') {
      guard()
      await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    }
    if (!wc.isDestroyed()) identityManager.pointer(wc, x, y)
    return { ok: true, dialog: dialogs.get(wc) }
  }
  return result
}

export async function pageCommand(name: string, args: Args, guard: Guard): Promise<unknown> {
  const wc = identityManager.page(String(args.identity), args.target as string | undefined)
  await watchDialogs(wc)
  if (name === 'handle_dialog' || name === 'get_dialog') return operate(wc, name, args, guard)
  // Chromium suspends the triggering script until the dialog is answered. Free the
  // lease for handle_dialog and invalidate the suspended batch before its next step.
  let interrupted = false
  const check = (): void => {
    guard()
    if (interrupted) throw Error('DIALOG_INTERRUPTED')
  }
  let signal: (result: unknown) => void
  const opened = new Promise<unknown>((resolve) => {
    signal = resolve
  })
  const listener = (_event: Electron.Event, event: string): void => {
    if (event !== 'Page.javascriptDialogOpening') return
    interrupted = true
    signal({ interrupted: true, dialog: dialogs.get(wc) })
  }
  const dbg = wc.debugger
  dbg.on('message', listener)
  try {
    return await Promise.race([
      opened,
      name === 'act' ? batch(wc, args, check) : operate(wc, name, args, check)
    ])
  } finally {
    dbg.off('message', listener)
  }
}
