import { notePointer } from './scenario-report'
import { isAbsolute } from 'node:path'
import { writeFile, stat } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import type { WebContents, DownloadItem } from 'electron'
import { identityManager } from './identity'
import { watchDialogs, currentDialog, answerDialog, world, type PageWorld } from './page-context'
import { validateArgs } from '../../packages/personae-mcp/catalog.mjs'
import { boost } from './background-speed'
import { runPlan } from './browser-plan'
import { waitFor } from './page-watch'
import { watchPage } from './page-stream'
import { webUrl } from './workspace'

type Args = Record<string, unknown>
type Guard = () => void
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
      if (arg === 'url') return { name: 'get_url', args: {} }
      if (arg === 'text') return { name: 'get_text', args: tail.length ? { ref: tail[0] } : {} }
  }
  throw Error('UNSUPPORTED_LEGACY_STEP')
}
type Step = { name: string; args?: Args }
function commandKey(key: string): { key: string; windowsVirtualKeyCode: number; text?: string } {
  const named: Record<string, number> = {
    Enter: 13,
    Tab: 9,
    Backspace: 8,
    Delete: 46,
    Escape: 27,
    Space: 32,
    Home: 36,
    End: 35,
    ArrowUp: 38,
    ArrowDown: 40,
    ArrowLeft: 37,
    ArrowRight: 39
  }
  const canonical = Object.keys(named).find((k) => k.toLowerCase() === key.toLowerCase())
  if (canonical)
    return {
      key: canonical === 'Space' ? ' ' : canonical,
      windowsVirtualKeyCode: named[canonical],
      text: canonical === 'Enter' ? '\r' : canonical === 'Space' ? ' ' : undefined
    }
  if (!/^[a-z0-9]$/i.test(key))
    throw Error('UNSUPPORTED_KEY: use Enter, Tab, Escape, navigation, editing, a letter or a digit')
  return { key, text: key, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) }
}

// Submit only consecutive, side-effect-free reads in one renderer invocation.
// Keep checkpoints between chunks and never retry a mutation after navigation.
async function batch(
  wc: WebContents,
  a: Args,
  guard: Guard,
  signal: AbortSignal
): Promise<unknown> {
  validateArgs('act', a)
  const steps: Step[] = (a.commands as (string | Step)[]).map((item) =>
    typeof item === 'string' ? legacy(item) : item
  )
  validateArgs('act', { ...a, commands: steps })
  for (const step of steps) {
    if (step.name === 'navigate') webUrl(step.args?.url)
    if (step.name === 'press') commandKey(String(step.args?.key))
  }
  const results: unknown[] = []
  let last: string | undefined
  while (results.length < steps.length) {
    guard()
    const step = steps[results.length]
    const args: Args = { frame: a.frame, snapshotId: last, ...step.args }
    try {
      if (step.name === 'get_text') {
        const refs: Args[] = []
        for (const read of steps.slice(results.length, results.length + 32)) {
          if (read.name !== 'get_text' || (read.args?.frame ?? a.frame) !== args.frame) break
          refs.push({ ref: read.args?.ref, snapshotId: read.args?.snapshotId ?? last })
        }
        if (refs.length > 1) {
          const ctx = await world(wc, args.frame as string | undefined)
          guard()
          const { values, error } = (await ctx.run('read_many', { refs })) as {
            values: string[]
            error?: string
          }
          results.push(...values)
          if (error) throw Error(error)
          continue
        }
      }
      const result = await operate(wc, step.name, args, guard, signal)
      if (result && typeof result === 'object' && 'snapshotId' in result)
        last = String(result.snapshotId)
      results.push(result)
      if (currentDialog(wc)) break
    } catch (err) {
      throw Error(
        'BATCH_STOPPED step ' +
          (results.length + 1) +
          ' (' +
          step.name +
          '): ' +
          String(err) +
          '. Check page state before resuming.'
      )
    }
  }
  return { results, dialog: currentDialog(wc) }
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
      if (finished) return { ...finished, ok: finished.state === 'completed' }
      await sleep(100)
    }
    throw Error('DOWNLOAD_TIMEOUT: inspect downloads before retry')
  } finally {
    session.off('will-download', listen)
  }
}

async function operate(
  wc: WebContents,
  name: string,
  a: Args,
  guard: Guard,
  signal: AbortSignal,
  pinned?: PageWorld
): Promise<unknown> {
  guard()
  if (pinned && !pinned.current) throw Error('DOCUMENT_CHANGED')
  if (name === 'get_url') return wc.getURL()
  if (name === 'get_dialog') return currentDialog(wc) ?? null
  if (name === 'handle_dialog') {
    if (typeof a.accept !== 'boolean') throw Error('MISSING_DECISION')
    return answerDialog(wc, a.accept, a.text as string | undefined)
  }
  if (currentDialog(wc))
    throw Error('DIALOG_OPEN: use get_dialog and handle_dialog before continuing')
  if (name === 'navigate') {
    await wc.loadURL(webUrl(a.url))
    return wc.getURL()
  }
  if (name === 'screenshot') {
    const png = (await wc.capturePage()).toPNG()
    guard()
    if (!png.length) throw Error('EMPTY_CAPTURE: activate this tab and retry')
    if (!a.path) return { base64: png.toString('base64'), mimeType: 'image/png' }
    if (typeof a.path !== 'string' || !isAbsolute(a.path) || !a.path.endsWith('.png'))
      throw Error('ABSOLUTE_PNG_PATH_REQUIRED')
    await writeFile(a.path, png, { flag: 'wx', mode: 0o600 })
    return { path: a.path }
  }
  const get = async (): Promise<PageWorld> => {
    const ctx = await world(
      wc,
      a.frame as string | undefined,
      ['hover', 'click', 'select', 'fill', 'download_file'].includes(name)
    )
    if (pinned && !pinned.sameDocument(ctx)) throw Error('DOCUMENT_CHANGED')
    return ctx
  }
  if (name === 'eval_js') {
    if (!a.frame) return wc.executeJavaScript(String(a.expression))
    const ctx = await get()
    guard()
    return ctx.evaluate(String(a.expression))
  }
  if (name === 'press') {
    const { text, ...key } = commandKey(String(a.key))
    const ctx = a.frame ? await get() : pinned
    if (ctx) await ctx.run('prepare_press', { frame: a.frame, watch: a.watch })
    const verify = (): void => {
      guard()
      if (ctx && !ctx.current) throw Error('DOCUMENT_CHANGED')
    }
    verify()
    await wc.debugger.sendCommand('Input.dispatchKeyEvent', { ...key, type: 'keyDown', text })
    verify()
    await wc.debugger.sendCommand('Input.dispatchKeyEvent', { ...key, type: 'keyUp' })
    return { ok: true }
  }
  const timeout = Math.max(
    1,
    Math.min(90000, Number(a.timeoutMs ?? (name === 'download_file' ? 60000 : 10000)))
  )
  if (name === 'frame_snapshot' && !a.frame) throw Error('MISSING_FRAME')
  if (name === 'wait_for') {
    const verify = (): void => {
      guard()
      if (pinned && !pinned.current) throw Error('DOCUMENT_CHANGED')
    }
    return waitFor(wc, a, verify, signal)
  }
  const ctx = await get()
  guard()
  if (name === 'upload_file') {
    if (typeof a.path !== 'string' || !isAbsolute(a.path)) throw Error('ABSOLUTE_PATH_REQUIRED')
    if (!(await stat(a.path)).isFile()) throw Error('REGULAR_FILE_REQUIRED')
    guard()
    await ctx.upload(String(a.selector), a.path, guard)
    return { ok: true }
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
    notePointer(wc, x, y, name)
    if (!wc.isDestroyed()) identityManager.pointer(wc, x, y)
    return { ok: true, dialog: currentDialog(wc) }
  }
  return result
}

export async function pageCommand(
  name: string,
  args: Args,
  guard: Guard,
  signal: AbortSignal,
  owner: string
): Promise<unknown> {
  validateArgs(name, args)
  const wc = identityManager.page(String(args.identity), args.target as string | undefined)
  const restore = boost(wc, signal)
  try {
    await watchDialogs(wc)
    guard()
    if (name === 'handle_dialog' || name === 'get_dialog')
      return await operate(wc, name, args, guard, signal)
    if (name === 'watch_page')
      return await watchPage(wc, { ...args, scopeKey: owner }, guard, signal)
    return await executePage(wc, name, args, guard, signal, owner)
  } finally {
    restore()
  }
}

async function executePage(
  wc: WebContents,
  name: string,
  args: Args,
  guard: Guard,
  signal: AbortSignal,
  owner: string
): Promise<unknown> {
  // A native dialog suspends the renderer. Abort the remaining steps before
  // releasing the lease so a later handle_dialog cannot resume a stale plan.
  const dialog = new AbortController()
  const active = AbortSignal.any([dialog.signal, signal])
  const check = (): void => {
    guard()
    active.throwIfAborted()
  }
  let opened!: (result: unknown) => void
  const prompt = new Promise<unknown>((resolve) => {
    opened = resolve
  })
  const listener = (_event: Electron.Event, event: string): void => {
    if (event !== 'Page.javascriptDialogOpening') return
    dialog.abort(Error('DIALOG_INTERRUPTED'))
    opened({ interrupted: true, dialog: currentDialog(wc) })
  }
  const dbg = wc.debugger
  dbg.on('message', listener)
  try {
    if (name === 'act' && args.mode === 'plan') {
      return await runPlan(wc, args, owner, check, active, (op, input, verify, pinned) =>
        operate(wc, op, input, verify, active, pinned)
      )
    }
    return await Promise.race([
      prompt,
      name === 'act' ? batch(wc, args, check, active) : operate(wc, name, args, check, active)
    ])
  } finally {
    dbg.off('message', listener)
  }
}
