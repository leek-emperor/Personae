import { identityChanged } from './events'
import { dialog, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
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
  saveSkill
} from './skill-library'
import type { RecordedStep, ReplayResult, Skill } from '../shared/recording'

const captures = new Map<
  string,
  { skill: Skill; stop: () => void; active: boolean; reason: string }
>()
const running = new Map<string, { step: number; total: number; stopped: boolean }>()
let notifyEnd: ((id: string) => void) | undefined

export function onRecordingEnd(callback: (id: string) => void): void {
  notifyEnd = callback
}

export function isRecording(identity: string): boolean {
  return captures.get(identity)?.active ?? false
}

function pageScript(
  page: WebContents,
  request: Parameters<typeof recordingPage>[0]
): Promise<string> {
  const code = '(' + recordingPage.toString() + ')(' + JSON.stringify(request) + ')'
  return page.executeJavaScriptInIsolatedWorld(1093, [{ code }])
}

type CaptureTarget = ReturnType<typeof identityManager.recordingPages>[number]
const observers = new Map<string, () => void>()
let watching = false

async function start(id: string): Promise<void> {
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
  const capture = { skill, active: true, reason: '', stop: () => finish('') }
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
          prev &&
          prev.tab === step.tab &&
          prev.origin === step.origin &&
          prev.selector === step.selector &&
          prev.action === step.action
        )
          return
        if (step.action === 'fill' || step.action === 'select') step.param = 'field' + ++fields
        skill.steps.push(cleanStep(step))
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
  if (!watching) {
    identityManager.onChange(() => {
      for (const observe of observers.values()) observe()
    })
    watching = true
  }
  const deadline = setTimeout(() => finish('TIMEOUT'), 15 * 60 * 1000)
  captures.set(id, capture)
  identityChanged()
  observers.set(id, sync)
  await sync()
  if (!capture.active) {
    captures.delete(id)
    throw Error(capture.reason)
  }
}

// Save only page identifiers, never WebContents or parameters. Existing tabs are
// excluded from child matching, even if they have the same origin and opener.
type Bindings = { skill: string; pages: Map<number, number>; initial: Set<number> }
const resumes = new Map<string, Bindings>()

async function resolveTab(
  id: string,
  step: RecordedStep,
  state: Bindings,
  check: () => void
): Promise<WebContents> {
  const tab = step.tab ?? 1
  const bound = state.pages.get(tab)
  const pages = (): CaptureTarget[] => identityManager.recordingPages(id)
  let target = pages().find((t) => t.page.id === bound)
  if (bound === undefined && step.tabUrl) {
    if (step.openedBy) {
      const parent = state.pages.get(step.openedBy)
      if (parent === undefined) throw Error('TAB_MISSING')
      const deadline = Date.now() + 5000
      while (!target && Date.now() < deadline) {
        check()
        const assigned = new Set(state.pages.values())
        const candidates = pages().filter(
          (t) =>
            t.opener === 'tab-' + parent &&
            !!t.popup === !!step.popup &&
            !state.initial.has(t.page.id) &&
            !assigned.has(t.page.id) &&
            /^https?:/.test(t.page.getURL()) &&
            cleanStartUrl(t.page.getURL()) === step.tabUrl
        )
        if (candidates.length > 1) throw Error('TAB_AMBIGUOUS')
        target = candidates[0]
        if (!target) await wait(100)
      }
      if (!target) throw Error(step.popup ? 'POPUP_MISSING' : 'TAB_MISSING')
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
  state.pages.set(tab, target.page.id)
  check()
  if (target.popup) target.page.focus()
  else if (target.page !== identityManager.page(id)) {
    await identityManager.command('activate_tab', { identity: id, target: 'tab-' + target.page.id })
  }
  return target.page
}

async function replay(
  id: string,
  args: Record<string, unknown>,
  guard: () => void
): Promise<ReplayResult> {
  if (isRecording(id) || running.has(id)) throw Error('RECORDER_BUSY')
  const progress = { step: 0, total: 0, stopped: false }
  running.set(id, progress)
  try {
    const skill = await readSkill(args.skillId)
    const page = identityManager.page(id)
    const from = Number(args.from ?? 1)
    if (!Number.isInteger(from) || from < 1 || from > skill.steps.length)
      throw Error('INVALID_STEP')
    const params = (args.params ?? {}) as Record<string, string>
    const remaining = skill.steps.slice(from - 1)
    progress.total = skill.steps.length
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
          step.param
        ].join(' ')
      )
      .join('\n')
    guard()
    const { response } = await dialog.showMessageBox({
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
    if (progress.stopped) return { ok: false, completed: 0, reason: 'CANCELLED' }
    if (page.isDestroyed() || page !== identityManager.page(id))
      return { ok: false, completed: 0, failedAt: from, reason: 'TAB_CHANGED' }
    const multi = skill.steps.some((s) => (s.tab ?? 1) > 1)
    const fingerprint = JSON.stringify(skill)
    const previous = resumes.get(id)
    if (multi && from > 1 && previous?.skill !== fingerprint)
      return { ok: false, completed: 0, failedAt: from, reason: 'TAB_MISSING' }
    const state: Bindings =
      multi && from > 1 && previous
        ? previous
        : {
            skill: fingerprint,
            pages: new Map([[1, page.id]]),
            initial: new Set(identityManager.recordingPages(id).map((t) => t.page.id))
          }
    if (multi) resumes.set(id, state)
    else resumes.delete(id)
    const check = (): void => {
      guard()
      if (progress.stopped) throw Error('STOPPED')
    }
    if (from === 1 && page.getURL() !== skill.startUrl) await page.loadURL(skill.startUrl)
    let completed = 0
    for (const step of remaining) {
      progress.step = from + completed
      let target: WebContents
      try {
        target = multi ? await resolveTab(id, step, state, check) : page
      } catch (err) {
        return {
          ok: false,
          completed,
          failedAt: progress.step,
          reason: err instanceof Error ? err.message : 'TAB_MISSING'
        }
      }
      let reason = step.action === 'manual' ? 'MANUAL_STEP' : 'WAIT'
      const deadline = Date.now() + 5000
      while (reason === 'WAIT' && Date.now() < deadline) {
        guard()
        if (progress.stopped) {
          reason = 'STOPPED'
          break
        }
        if (
          target.isDestroyed() ||
          (step.popup
            ? !identityManager.recordingPages(id).some((t) => t.page === target)
            : target !== identityManager.page(id))
        ) {
          reason = 'TAB_CHANGED'
          break
        }
        if (target.isLoadingMainFrame()) {
          await wait(100)
          continue
        }
        try {
          const nativeClick =
            step.action === 'click' &&
            remaining
              .slice(completed + 1)
              .some((s) => s.openedBy === (step.tab ?? 1) && !state.pages.has(s.tab!))
          reason = await pageScript(target, {
            step,
            value: step.param ? params[step.param] : '',
            nativeClick
          })
          if (reason.startsWith('POINT:')) {
            check()
            if (target.isDestroyed() || (!step.popup && target !== identityManager.page(id)))
              throw Error('TAB_CHANGED')
            const [x, y] = JSON.parse(reason.slice(6))
            target.focus()
            target.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
            target.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
            reason = 'OK'
          }
        } catch {
          // The document may have navigated during the click. Never retry an uncertain mutation.
          reason = 'VERIFY_PAGE'
        }
        if (reason === 'WAIT') await wait(200)
      }
      if (reason !== 'OK')
        return {
          ok: false,
          completed,
          failedAt: from + completed,
          reason: reason === 'WAIT' ? 'TARGET_MISSING' : reason
        }
      completed++
      await wait(180)
    }
    resumes.delete(id)
    return { ok: true, completed }
  } finally {
    running.delete(id)
  }
}

export async function recorderCommand(
  name: string,
  args: Record<string, unknown>,
  guard: () => void = () => {}
): Promise<unknown> {
  const id = String(args.identity)
  const current = captures.get(id)
  switch (name) {
    case 'record_start':
      await start(id)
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
      if (progress) progress.stopped = true
      return { stopped: !!progress }
    }
    case 'record_status':
      return {
        progress: running.get(id),
        preview: current?.skill.steps.slice(-4),
        active: !!current?.active,
        count: current?.skill.steps.length ?? 0,
        reason: current?.reason,
        draft: !!current
      }
    case 'record_stop':
      if (!current) throw Error('NO_RECORDING')
      current.stop()
      captures.delete(id)
      return current.skill
    case 'record_cancel':
      current?.stop()
      captures.delete(id)
      return { active: false }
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
      return replay(id, args, guard)
    default:
      throw Error('INVALID_RECORDER_COMMAND')
  }
}
