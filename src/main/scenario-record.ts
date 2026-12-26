import { dialog, ipcMain, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { validateScenario } from '../../packages/personae-mcp/catalog.mjs'
import type { Scenario, ScenarioStep } from '../shared/scenario'
import type { Skill } from '../shared/recording'
import type { RecordingStatus, ScenarioDraft } from '../shared/teaching'
import { identityManager } from './identity'
import { withSession } from './sessions'
import { finishGroupRecording, startRecording, type GroupObserver } from './recorder'
import {
  cleanStartUrl,
  listSkills,
  readSkill,
  removeSkill,
  saveSkill,
  validate
} from './skill-library'
import { saveScenario, savedScenarios } from './scenario-library'

// A role owns a single recording, even when another role acts in the middle.
// Only one-based ranges enter the graph. Resuming the range reuses the tab bindings.
class Capture {
  status: RecordingStatus
  private observers = new Map<string, GroupObserver>()
  private skills = new Map<string, Skill>()
  private steps: ScenarioStep[] = []
  constructor(name: string, roles: Record<string, string>) {
    this.status = { name, roles, active: true, count: 0 }
  }

  private append(role: string, skill: Skill): void {
    if (!this.status.active) return
    if (!this.skills.has(role)) {
      skill.skillId = randomUUID()
      skill.title = (role + ' · ' + this.status.name).slice(0, 80)
      this.skills.set(role, skill)
    }
    const index = skill.steps.length
    let segment = this.steps.at(-1)
    if (segment?.role !== role) {
      segment = {
        id: 'step' + (this.steps.length + 1),
        role,
        dependsOn: segment ? [segment.id] : [],
        skillId: skill.skillId,
        from: index,
        params: {}
      }
      this.steps.push(segment)
    }
    segment.to = index
    const param = skill.steps.at(-1)?.param
    if (param && segment.params)
      segment.params[param] =
        '${input.' +
        role.slice(0, 32) +
        '_' +
        (Object.keys(this.status.roles).indexOf(role) + 1) +
        '_' +
        param +
        '}'
    if (++this.status.count >= 100) this.finish('LIMIT')
  }

  async start(): Promise<void> {
    const roles = Object.entries(this.status.roles)
    if (
      !this.status.name ||
      this.status.name.length > 100 ||
      !roles.length ||
      roles.length > 16 ||
      new Set(Object.values(this.status.roles)).size !== roles.length
    )
      throw Error('INVALID_ROLES')
    for (const [role, id] of roles) {
      if (
        !/^[\p{L}\p{N}_-]{1,64}$/u.test(role) ||
        Object.hasOwn(Object.prototype, role) ||
        role === 'prototype'
      )
        throw Error('INVALID_ROLE')
      cleanStartUrl(identityManager.page(id).getURL())
    }
    for (const [role, id] of roles) {
      if (!this.status.active) throw Error('RECORDING_INTERRUPTED')
      const observer: GroupObserver = {
        sameTurn: () => this.steps.at(-1)?.role === role,
        onStep: (skill) => this.append(role, skill),
        onEnd: (reason) => this.finish(reason)
      }
      this.observers.set(id, observer)
      await withSession('record_start', { identity: id }, 'local', 'Personae', () =>
        startRecording(id, observer)
      )
    }
  }

  finish(reason?: string): ScenarioDraft {
    this.status.active = false
    this.status.reason ||= reason
    for (const [id, observer] of this.observers) finishGroupRecording(id, observer)
    this.observers.clear()
    const roles = Object.fromEntries(
      [...this.skills.keys()].map((role) => [role, { identity: this.status.roles[role] }])
    )
    return {
      scenario: { name: this.status.name, roles, steps: this.steps },
      skills: [...this.skills.values()]
    }
  }
}

let capture: Capture | null = null

async function begin(name: string, roles: Record<string, string>): Promise<void> {
  if (capture) throw Error('RECORDING_IN_PROGRESS')
  const next = new Capture(name.trim(), roles)
  capture = next
  try {
    await next.start()
  } catch (error) {
    next.finish()
    if (capture === next) capture = null
    throw error
  }
}

const limit = 4 * 1024 * 1024
const filters = [{ name: 'Personae', extensions: ['json'] }]

function portable(scenario: Scenario): Scenario {
  const roles = Object.fromEntries(
    Object.keys(scenario.roles).map((role, i) => [role, { identity: 'role_' + (i + 1) }])
  )
  return { name: scenario.name, roles, steps: scenario.steps }
}

async function importDraft(): Promise<ScenarioDraft | null> {
  const { canceled, filePaths } = await dialog.showOpenDialog({ properties: ['openFile'], filters })
  if (canceled) return null
  const info = await stat(filePaths[0])
  if (!info.isFile() || info.size > limit) throw Error('INVALID_SCENARIO_FILE')
  const { scenario, skills } = JSON.parse(await readFile(filePaths[0], 'utf8'))
  validateScenario(scenario, true)
  if (!Array.isArray(skills) || skills.length > 100) throw Error('INVALID_SCENARIO_FILE')
  const imported = skills.map(validate)
  const byId = new Map(imported.map((s) => [s.skillId, randomUUID()]))
  if (byId.size !== imported.length) throw Error('DUPLICATE_SKILL')
  const safe = portable(scenario)
  for (const binding of Object.values(safe.roles)) binding.identity = ''
  for (const step of safe.steps) {
    if (!step.skillId) continue
    const replacement = byId.get(step.skillId)
    if (!replacement) throw Error('MISSING_SKILL')
    step.skillId = replacement
  }
  return { scenario: safe, skills: imported.map((s) => ({ ...s, skillId: byId.get(s.skillId)! })) }
}

async function exportDraft({ scenario, skills }: ScenarioDraft): Promise<boolean> {
  const safe = portable(scenario)
  validateScenario(safe, true)
  const copies = new Map<string, Skill>()
  for (const step of safe.steps) {
    if (!step.skillId) continue
    if (!copies.has(step.skillId)) {
      const original =
        skills.find((skill) => skill.skillId === step.skillId) ?? (await readSkill(step.skillId))
      copies.set(step.skillId, validate({ ...original, skillId: randomUUID() }))
    }
    step.skillId = copies.get(step.skillId)!.skillId
  }
  const data = JSON.stringify({ scenario: safe, skills: [...copies.values()] }, null, 2)
  if (Buffer.byteLength(data) > limit) throw Error('SCENARIO_TOO_LARGE')
  const { filePath, canceled } = await dialog.showSaveDialog({
    defaultPath: 'personae-scenario.json',
    filters
  })
  if (canceled || !filePath) return false
  await writeFile(filePath, data, { mode: 0o600 })
  return true
}

async function saveDraft({ scenario, skills }: ScenarioDraft, editing?: string): Promise<Scenario> {
  validateScenario(scenario, true)
  const fresh = new Map<string, string>()
  try {
    for (const step of scenario.steps) {
      if (!step.skillId) continue
      const skill = skills.find((s) => s.skillId === step.skillId)
      if (!skill) {
        await readSkill(step.skillId)
        continue
      }
      if (!fresh.has(step.skillId)) {
        const copy = await saveSkill({ ...skill, skillId: '' })
        fresh.set(step.skillId, copy.skillId)
      }
      step.skillId = fresh.get(step.skillId)!
    }
    if (editing !== scenario.name && savedScenarios().some((s) => s.name === scenario.name))
      throw Error('SCENARIO_NAME_TAKEN')
    saveScenario(scenario)
    return scenario
  } catch (error) {
    await Promise.allSettled([...fresh.values()].map(removeSkill))
    throw error
  }
}

export function registerScenarioRecording(dashboard: () => WebContents | null | undefined): void {
  function handle<T extends unknown[]>(name: string, fn: (...args: T) => unknown): void {
    ipcMain.handle('teaching:' + name, (event, ...args) => {
      if (event.sender !== dashboard() || event.senderFrame !== event.sender.mainFrame)
        throw Error('LOCAL_ONLY')
      return fn(...(args as T))
    })
  }
  handle('status', () => capture?.status ?? null)
  handle('start', begin)
  handle('stop', () => {
    if (!capture) throw Error('NO_RECORDING')
    const draft = capture.finish()
    capture = null
    return draft
  })
  handle('discard', () => {
    capture?.finish()
    capture = null
  })
  handle('library', listSkills)
  handle('import', importDraft)
  handle('export', exportDraft)
  handle('validate', (scenario: Scenario) => validateScenario(portable(scenario), true))
  handle('save', saveDraft)
}
