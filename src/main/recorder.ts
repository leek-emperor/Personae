import { identityChanged } from './events'
import { dialog, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { boost } from './background-speed'
import { arm, waitFor } from './page-watch'
import { currentDialog, watchDialogs } from './page-context'
import { identityManager } from './identity'
import { recordingPage } from './recording-page'
import {
  validate,
  cleanStartUrl,
  cleanStep,
  listSkills,
  markdown,
  readSkill,
  removeSkill,
  saveSkill,
  skillHistory
} from './skill-library'
import type { RecordedStep, ReplayResult, Skill } from '../shared/recording'

export type GroupObserver = {
  sameTurn: () => boolean
  onStep: (skill: Skill) => void
  onEnd: (reason: string) => void
}
const captures = new Map<
  string,
  { group?: GroupObserver; skill: Skill; stop: () => void; active: boolean; reason: string }
>()
const running = new Map<string, { step: number; total: number; controller: AbortController }>()
let notifyEnd: ((id: string) => void) | undefined

export function onRecordingEnd(callback: (id: string) => void): void {
  notifyEnd = callback
}

export function isRecording(identity: string): boolean {
  return captures.get(identity)?.active ?? false
}

type PageRequest = Parameters<typeof recordingPage>[0]
const script = (request: PageRequest): string =>
  '(' + recordingPage.toString() + ')(' + JSON.stringify(request) + ')'

function pageScript(page: WebContents, request: PageRequest): Promise<string> {
  return page.executeJavaScriptInIsolatedWorld(1093, [{ code: script(request) }])
}

type CaptureTarget = ReturnType<typeof identityManager.recordingPages>[number]
const observers = new Map<string, () => void>()
let watching = false

function observeTabs(id: string, update: () => void): void {
  if (!watching) {
    identityManager.onChange(() => {
      for (const observe of observers.values()) observe()
    })
    watching = true
  }
  observers.set(id, update)
}

export async function startRecording(id: string, group?: GroupObserver): Promise<void> {
  if (captures.has(id) || running.has(id)) throw Error('RECORDER_BUSY')
  const root = identityManager.page(id)
  const skill: Skill = {
    skillId: '',
    title: '',
    description: '',
    startUrl: cleanStartUrl(root.getURL()),
    steps: []
  }
  const cleanup = new Map<WebContents, () => void>()
  const tabs = new Map<string, Pick<RecordedStep, 'tab' | 'tabUrl' | 'openedBy' | 'popup'>>([
    ['tab-' + root.id, { tab: 1 }]
  ])
  const initial = new Set(identityManager.recordingPages(id).map((t) => t.page.id))
  let fields = 0
  const capture = { group, skill, active: true, reason: '', stop: () => finish('') }
  function finish(reason: string): void {
    if (!capture.active) return
    capture.active = false
    identityChanged()
    capture.reason = reason
    clearTimeout(deadline)
    observers.delete(id)
    for (const release of cleanup.values()) release()
    cleanup.clear()
    notifyEnd?.(id)
    if (reason) group?.onEnd(reason)
  }

  async function observe({ page, opener, popup }: CaptureTarget): Promise<void> {
    const key = randomUUID()
    const handle = 'tab-' + page.id
    function receive(event: Electron.Event<Electron.WebContentsConsoleMessageEventParams>): void {
      if (!event.message.startsWith(key) || event.message.length > 4096 || !capture.active) return
      try {
        let binding = tabs.get(handle)
        if (!binding) {
          const openedBy = !initial.has(page.id) && opener ? tabs.get(opener)?.tab : undefined
          binding = { tab: tabs.size + 1, tabUrl: cleanStartUrl(page.getURL()), openedBy, popup }
          tabs.set(handle, binding)
        }
        const step: RecordedStep = { ...JSON.parse(event.message.slice(key.length)), ...binding }
        const prev = skill.steps.at(-1)
        if (
          (step.action === 'fill' || step.action === 'manual' || step.action === 'select') &&
          (!group || group.sameTurn()) &&
          prev &&
          prev.tab === step.tab &&
          prev.origin === step.origin &&
          prev.selector === step.selector &&
          prev.action === step.action
        )
          return
        if (step.action === 'fill' || step.action === 'select') step.param = 'field' + ++fields
        skill.steps.push(cleanStep(step))
        group?.onStep(skill)
        if (skill.steps.length >= 100) finish('LIMIT')
      } catch {
        finish('UNSUPPORTED_STEP')
      }
    }
    async function attach(): Promise<void> {
      if (!/^https?:/.test(page.getURL())) return
      try {
        await pageScript(page, { start: key })
      } catch {
        if (!page.isDestroyed() && !page.isLoadingMainFrame()) finish('LOAD_FAILED')
      }
    }
    function closed(): void {
      cleanup.delete(page)
      queueMicrotask(sync)
    }
    cleanup.set(page, () => {
      page.off('dom-ready', attach)
      page.off('destroyed', closed)
      page.off('console-message', receive)
      if (!page.isDestroyed()) void pageScript(page, { stop: true }).catch(() => {})
    })
    page.on('console-message', receive)
    page.on('dom-ready', attach)
    page.once('destroyed', closed)
    // A suspended background page cannot answer until it thaws. Only
    // readiness of the starting tab should block the recording controls.
    if (page === root) await attach()
    else if (!page.isLoadingMainFrame()) void attach()
  }
  function sync(): Promise<void[]> {
    if (!capture.active) return Promise.resolve([])
    const pages = identityManager.recordingPages(id)
    if (!pages.length) finish('CLOSED')
    return Promise.all(pages.filter((t) => !cleanup.has(t.page)).map(observe))
  }
  const deadline = setTimeout(() => finish('TIMEOUT'), 15 * 60 * 1000)
  captures.set(id, capture)
  identityChanged()
  observeTabs(id, sync)
  await sync()
  if (!capture.active) {
    captures.delete(id)
    throw Error(capture.reason)
  }
}

export function finishGroupRecording(id: string, group: GroupObserver): void {
  const capture = captures.get(id)
  if (!capture || capture.group !== group) return
  capture.stop()
  captures.delete(id)
}

// Save only page identifiers, never WebContents or parameters. Existing tabs are
// excluded from child matching, even if they have the same origin and opener.
type Bindings = {
  scenarioRunId?: string
  next?: number
  skill: string
  pages: Map<number, number>
  initial: Set<number>
}
const resumes = new Map<string, Bindings>()
type ReplayTab = { page: WebContents; verify?: () => void }

async function resolveTab(
  id: string,
  step: RecordedStep,
  state: Bindings,
  check: () => void,
  signal: AbortSignal
): Promise<ReplayTab> {
  let verify: ReplayTab['verify']
  const tab = step.tab ?? 1
  const bound = state.pages.get(tab)
  const pages = (): CaptureTarget[] => identityManager.recordingPages(id)
  let target = pages().find((t) => t.page.id === bound)
  if (bound === undefined && step.tabUrl) {
    if (step.openedBy) {
      const parent = state.pages.get(step.openedBy)
      if (parent === undefined) throw Error('TAB_MISSING')
      const assigned = new Set(state.pages.values())
      const matchingChild = (): CaptureTarget | undefined => {
        check()
        const siblings = pages().filter(
          (t) =>
            t.opener === 'tab-' + parent &&
            !!t.popup === !!step.popup &&
            !state.initial.has(t.page.id) &&
            !assigned.has(t.page.id)
        )
        // Query strings and dynamic path segments are stripped. A sibling whose
        // URL has not committed yet may turn out to be a second match.
        const candidates = siblings.filter(({ page }) => {
          const url = page.getURL()
          return /^https?:/.test(url) && cleanStartUrl(url) === step.tabUrl
        })
        if (candidates.length > 1) throw Error('TAB_AMBIGUOUS')
        if (
          siblings.some(
            ({ page }) =>
              !page.getURL() || page.getURL() === 'about:blank' || page.isWaitingForResponse()
          )
        )
          return
        return candidates[0]
      }
      // Subscribe before the initial check. A popup often exists before its URL commits.
      let cleanup: () => void
      target = await new Promise<CaptureTarget>((resolve, reject) => {
        const abort = (): void => reject(Error('STOPPED'))
        const timer = setTimeout(
          () => reject(Error(step.popup ? 'POPUP_MISSING' : 'TAB_MISSING')),
          5000
        )
        const update = (): void => {
          try {
            const child = matchingChild()
            if (child) resolve(child)
          } catch (err) {
            reject(err)
          }
        }
        observeTabs(id, update)
        signal.addEventListener('abort', abort, { once: true })
        cleanup = () => {
          observers.delete(id)
          clearTimeout(timer)
          signal.removeEventListener('abort', abort)
        }
        update()
      }).finally(() => cleanup())
      // Focus and target readiness can take time. Commit the binding only
      // once it is still unique just before sending input.
      const child = target.page
      verify = () => {
        state.pages.delete(tab)
        if (matchingChild()?.page !== child) throw Error('TAB_AMBIGUOUS')
        state.pages.set(tab, child.id)
      }
    } else {
      check()
      const created = (await identityManager.command('create_tab', {
        identity: id,
        url: step.tabUrl
      })) as { tabId: string }
      target = pages().find((t) => 'tab-' + t.page.id === created.tabId)
    }
  }
  if (!target) throw Error('TAB_MISSING')
  if (!verify) state.pages.set(tab, target.page.id)
  check()
  if (target.popup) target.page.focus()
  else if (target.page !== identityManager.page(id)) {
    await identityManager.command('activate_tab', { identity: id, target: 'tab-' + target.page.id })
  }
  return { page: target.page, verify }
}

// The only operation that may mutate the document. Never retry an uncertain result.
// A synchronous JS dialog can suspend executeJavaScript until a person answers it.
async function performStep(
  target: WebContents,
  step: RecordedStep,
  value: string,
  nativeClick: boolean,
  check: () => void,
  watch?: Awaited<ReturnType<typeof arm>>
): Promise<string> {
  check()
  const dbg = target.debugger
  let notify: (result: string) => void
  const dialogOpened = new Promise<string>((resolve) => {
    notify = resolve
  })
  const onEvent = (_: Electron.Event, method: string): void => {
    if (method === 'Page.javascriptDialogOpening') notify('DIALOG_INTERRUPTED')
  }
  dbg.on('message', onEvent)
  try {
    const request = { step, value, nativeClick, watchId: watch?.id }
    const action = watch ? watch.context.evaluate(script(request)) : pageScript(target, request)
    const reason = await Promise.race([dialogOpened, action])
    if (typeof reason !== 'string') return 'VERIFY_PAGE'
    if (!reason.startsWith('POINT:')) return reason
    check()
    const [x, y] = JSON.parse(reason.slice(6))
    target.focus()
    if (watch) await watch.start()
    check()
    target.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
    target.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
    return 'OK'
  } catch (error) {
    if (
      error instanceof Error &&
      /^(EXPECT_ALREADY_MATCHED|TAB_AMBIGUOUS|TAB_CHANGED|STOPPED|DIALOG_INTERRUPTED)/.test(
        error.message
      )
    )
      throw error
    return 'VERIFY_PAGE'
  } finally {
    dbg.off('message', onEvent)
  }
}

async function runStep(
  { page: target, verify }: ReplayTab,
  step: RecordedStep,
  value: string,
  nativeClick: boolean,
  check: () => void,
  signal: AbortSignal
): Promise<string> {
  if (step.action === 'manual') {
    verify?.()
    return 'MANUAL_STEP'
  }
  const restore = boost(target, signal)
  try {
    await watchDialogs(target)
    const beforeInput = (): void => {
      check()
      verify?.()
    }
    const deadline = Date.now() + 5000
    do {
      check()
      // Wait only for conditions that are safe to re-evaluate. The action itself
      // rechecks origin, uniqueness, visibility, label and hit target in one call.
      await waitFor(
        target,
        {
          selector: ':is(' + step.selector + '):not(:disabled,[aria-disabled="true"])',
          timeoutMs: deadline - Date.now()
        },
        check,
        signal
      )
      const watch = step.successSelector
        ? await arm(
            target,
            undefined,
            { success: { selector: step.successSelector } },
            check,
            signal
          )
        : undefined
      try {
        const reason = await performStep(target, step, value, nativeClick, beforeInput, watch)
        if (signal.aborted) return 'STOPPED'
        if (reason === 'WAIT') {
          // WAIT is returned only before input, e.g. while a spinner covers
          // the button. Never repeat a dispatched action.
          await sleep(50, undefined, { signal })
          continue
        }
        if (reason !== 'OK' || !watch) return reason
        try {
          await watch.confirm()
          check()
          return 'OK'
        } catch {
          if (signal.aborted) return 'STOPPED'
          if (currentDialog(target)) return 'DIALOG_INTERRUPTED'
          return 'RESULT_UNVERIFIED'
        }
      } finally {
        await watch?.dispose()
      }
    } while (Date.now() < deadline)
    return 'TARGET_MISSING'
  } finally {
    restore()
  }
}

async function replay(
  id: string,
  args: Record<string, unknown>,
  guard: () => void,
  external?: AbortSignal
): Promise<ReplayResult> {
  if (isRecording(id) || running.has(id)) throw Error('RECORDER_BUSY')
  const progress = { step: 0, total: 0, controller: new AbortController() }
  const signal = external
    ? AbortSignal.any([external, progress.controller.signal])
    : progress.controller.signal
  running.set(id, progress)
  try {
    const skill = await readSkill(args.skillId)
    const page = identityManager.page(id)
    const from = Number(args.from ?? 1)
    if (
      from === 1 &&
      args.scenarioTarget &&
      page !== identityManager.page(id, String(args.scenarioTarget))
    )
      throw Error('TAB_CHANGED')
    const scenarioRunId = args.scenarioRunId as string | undefined
    const to = Number((scenarioRunId && args.to) ?? skill.steps.length)
    if (!Number.isInteger(to) || to < from || to > skill.steps.length) throw Error('INVALID_STEP')
    if (!Number.isInteger(from) || from < 1 || from > skill.steps.length)
      throw Error('INVALID_STEP')
    const params = (args.params ?? {}) as Record<string, string>
    const remaining = skill.steps.slice(from - 1, to)
    progress.total = to
    for (const { param } of remaining) {
      if (
        param &&
        (!Object.hasOwn(params, param) ||
          typeof params[param] !== 'string' ||
          params[param].length > 8192)
      ) {
        throw Error('MISSING_OR_INVALID_PARAMETER: ' + param)
      }
    }
    const identity = identityManager.mapping().find((i) => i.id === id)?.name
    const zh = args.lang === 'zh'
    const details = remaining
      .map((step, i) =>
        [
          i + from,
          (zh ? '标签 ' : 'Tab ') + (step.tab ?? 1),
          step.tabUrl ?? '',
          step.origin,
          step.action,
          step.label || step.selector.slice(-80),
          step.param,
          step.successSelector && (zh ? '等待出现 ' : 'Wait for ') + step.successSelector
        ].join(' ')
      )
      .join('\n')
    guard()
    if (signal.aborted) return { ok: false, completed: 0, reason: 'CANCELLED' }
    const { response } = await dialog.showMessageBox({
      signal,
      type: 'warning',
      buttons: zh ? ['取消', '确认执行'] : ['Cancel', 'Run skill'],
      defaultId: 0,
      cancelId: 0,
      message: zh
        ? '确认回放？操作可能提交表单或修改数据。'
        : 'Run these actions? They may submit forms or change data.',
      detail: [
        identity,
        skill.title,
        from === 1 ? skill.startUrl : new URL(page.getURL()).origin,
        details
      ].join('\n'),
      noLink: true
    })
    if (response !== 1) return { ok: false, completed: 0, reason: 'CANCELLED' }
    guard()
    if (signal.aborted) return { ok: false, completed: 0, reason: 'CANCELLED' }
    if (page.isDestroyed() || page !== identityManager.page(id))
      return { ok: false, completed: 0, failedAt: from, reason: 'TAB_CHANGED' }
    const multi = skill.steps.some((s) => (s.tab ?? 1) > 1)
    const fingerprint = JSON.stringify(skill)
    const previous = resumes.get(id)
    if (
      from > 1 &&
      (previous?.skill !== fingerprint ||
        previous.scenarioRunId !== scenarioRunId ||
        (scenarioRunId && previous.next !== from) ||
        (!multi && previous.pages.get(1) !== page.id))
    )
      return { ok: false, completed: 0, failedAt: from, reason: 'TAB_MISSING' }
    const state: Bindings =
      from > 1 && previous
        ? previous
        : {
            skill: fingerprint,
            scenarioRunId,
            pages: new Map([[1, page.id]]),
            initial: new Set(identityManager.recordingPages(id).map((t) => t.page.id))
          }
    resumes.set(id, state)
    const check = (): void => {
      guard()
      if (signal.aborted) throw Error('STOPPED')
    }
    if (from === 1 && page.getURL() !== skill.startUrl) await page.loadURL(skill.startUrl)
    let completed = 0
    for (const step of remaining) {
      progress.step = from + completed
      let reason: string
      try {
        check()
        const tab = multi ? await resolveTab(id, step, state, check, signal) : { page }
        const target = tab.page
        const checkTarget = (): void => {
          check()
          if (
            target.isDestroyed() ||
            (step.popup
              ? !identityManager.recordingPages(id).some((t) => t.page === target)
              : target !== identityManager.page(id))
          )
            throw Error('TAB_CHANGED')
          if (currentDialog(target)) throw Error('DIALOG_INTERRUPTED')
        }
        const nativeClick =
          step.action === 'click' &&
          skill.steps
            .slice(from + completed)
            .some((s) => s.openedBy === (step.tab ?? 1) && !state.pages.has(s.tab!))
        reason = await runStep(
          tab,
          step,
          step.param ? params[step.param] : '',
          nativeClick,
          checkTarget,
          signal
        )
      } catch (err) {
        const message = err instanceof Error ? err.message : ''
        if (signal.aborted) reason = 'STOPPED'
        else if (message.startsWith('EXPECT_ALREADY_MATCHED')) reason = 'RESULT_ALREADY_VISIBLE'
        else if (message.startsWith('WAIT_TIMEOUT')) reason = 'TARGET_MISSING'
        else reason = /^[A-Z_]+$/.test(message) ? message : 'VERIFY_PAGE'
      }
      if (reason !== 'OK')
        return {
          ok: false,
          completed,
          failedAt: progress.step,
          reason: reason === 'WAIT' ? 'TARGET_MISSING' : reason
        }
      completed++
    }
    if (to < skill.steps.length) state.next = to + 1
    else resumes.delete(id)
    return { ok: true, completed }
  } finally {
    running.delete(id)
  }
}

export async function recorderCommand(
  name: string,
  args: Record<string, unknown>,
  guard: () => void = () => {},
  signal?: AbortSignal
): Promise<unknown> {
  const id = String(args.identity)
  const current = captures.get(id)
  switch (name) {
    case 'record_start':
      await startRecording(id)
      return { active: true }
    case 'record_inspect': {
      const step = cleanStep(args.step as RecordedStep)
      if (step.action === 'manual') return 'MANUAL_STEP'
      const page = identityManager.page(id)
      return pageScript(page, { step, value: '', inspect: true })
    }
    case 'record_import': {
      const result = await dialog.showOpenDialog({
        properties: ['openFile'],
        filters: [{ name: 'Personae JSON', extensions: ['json'] }]
      })
      if (result.canceled) return null
      const filename = result.filePaths[0]
      const info = await stat(filename)
      if (!info.isFile() || info.size > 1024 * 1024) throw Error('INVALID_SKILL')
      const input = JSON.parse(await readFile(filename, 'utf8'))
      return { ...validate({ ...input, skillId: randomUUID() }), skillId: '' }
    }
    case 'record_halt': {
      const progress = running.get(id)
      progress?.controller.abort()
      return { stopped: !!progress }
    }
    case 'record_status': {
      const progress = running.get(id)
      return {
        progress: progress && {
          step: progress.step,
          total: progress.total,
          stopped: progress.controller.signal.aborted
        },
        preview: current?.skill.steps.slice(-4),
        active: !!current?.active,
        count: current?.skill.steps.length ?? 0,
        reason: current?.reason,
        grouped: !!current?.group,
        draft: !!current
      }
    }
    case 'record_stop':
      if (current?.group) throw Error('SCENARIO_RECORDING')
      if (!current) throw Error('NO_RECORDING')
      current.stop()
      captures.delete(id)
      return current.skill
    case 'record_cancel':
      if (current?.group) throw Error('SCENARIO_RECORDING')
      current?.stop()
      captures.delete(id)
      return { active: false }
    case 'record_history':
      return skillHistory(args.skillId)
    case 'record_proposal':
      return { ...validate({ ...(args.skill as Skill), skillId: randomUUID() }), skillId: '' }
    case 'record_save':
      return saveSkill(args.skill as Skill)
    case 'record_delete':
      await removeSkill(args.skillId)
      resumes.delete(id)
      return { deleted: true }
    case 'record_export': {
      const skill = await readSkill(args.skillId)
      const json = args.format === 'json'
      const { filePath, canceled } = await dialog.showSaveDialog({
        defaultPath: json ? 'personae-skill.json' : 'SKILL.md',
        filters: json
          ? [{ name: 'Personae JSON', extensions: ['json'] }]
          : [{ name: 'Markdown', extensions: ['md'] }]
      })
      if (!canceled && filePath)
        await writeFile(filePath, json ? JSON.stringify(skill, null, 2) : markdown(skill), {
          mode: 0o600
        })
      return { saved: !canceled }
    }
    case 'list_skills':
      return listSkills()
    case 'get_skill': {
      const skill = await readSkill(args.skillId)
      return { ...skill, markdown: markdown(skill) }
    }
    case 'run_skill':
      return replay(id, args, guard, signal)
    default:
      throw Error('INVALID_RECORDER_COMMAND')
  }
}
