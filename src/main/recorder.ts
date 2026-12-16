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

async function start(id: string): Promise<void> {
  if (captures.has(id) || running.has(id)) throw Error('RECORDER_BUSY')
  const page = identityManager.page(id)
  const key = randomUUID()
  const skill: Skill = {
    skillId: '',
    title: '',
    description: '',
    startUrl: cleanStartUrl(page.getURL()),
    steps: []
  }
  let fields = 0
  function receive(event: Electron.Event<Electron.WebContentsConsoleMessageEventParams>): void {
    if (!event.message.startsWith(key) || event.message.length > 4096 || !capture.active) return
    try {
      const step: RecordedStep = JSON.parse(event.message.slice(key.length))
      const prev = skill.steps.at(-1)
      // Consecutive keystrokes become a single parameter. No values are sampled.
      if (
        (step.action === 'fill' || step.action === 'manual' || step.action === 'select') &&
        prev?.origin === step.origin &&
        prev?.selector === step.selector &&
        prev?.action === step.action
      )
        return
      if (step.action === 'fill' || step.action === 'select') step.param = 'field' + ++fields
      skill.steps.push(cleanStep(step))
      if (skill.steps.length >= 100) finish('LIMIT')
    } catch {
      finish('UNSUPPORTED_STEP')
    }
  }
  const capture = { skill, active: true, reason: '', stop: () => finish('') }
  function finish(reason: string): void {
    if (!capture.active) return
    capture.active = false
    capture.reason = reason
    clearTimeout(deadline)
    notifyEnd?.(id)
    page.off('dom-ready', attach)
    page.off('console-message', receive)
    page.off('destroyed', closed)
    if (!page.isDestroyed()) void pageScript(page, { stop: true }).catch(() => {})
  }
  function closed(): void {
    finish('CLOSED')
  }
  function attach(): void {
    if (!/^https?:/.test(page.getURL())) {
      finish('UNSUPPORTED_PAGE')
      return
    }
    void pageScript(page, { start: key }).catch(() => finish('LOAD_FAILED'))
  }
  const deadline = setTimeout(() => finish('TIMEOUT'), 15 * 60 * 1000)
  captures.set(id, capture)
  page.on('console-message', receive)
  page.on('dom-ready', attach)
  page.once('destroyed', closed)
  try {
    await pageScript(page, { start: key })
  } catch {
    finish('LOAD_FAILED')
    captures.delete(id)
    throw Error('LOAD_FAILED')
  }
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
    if (from === 1 && page.getURL() !== skill.startUrl) await page.loadURL(skill.startUrl)
    let completed = 0
    for (const step of remaining) {
      progress.step = from + completed
      let reason = step.action === 'manual' ? 'MANUAL_STEP' : 'WAIT'
      const deadline = Date.now() + 5000
      while (reason === 'WAIT' && Date.now() < deadline) {
        guard()
        if (progress.stopped) {
          reason = 'STOPPED'
          break
        }
        if (page.isDestroyed() || page !== identityManager.page(id)) {
          reason = 'TAB_CHANGED'
          break
        }
        if (page.isLoadingMainFrame()) {
          await wait(100)
          continue
        }
        try {
          reason = await pageScript(page, { step, value: step.param ? params[step.param] : '' })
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
