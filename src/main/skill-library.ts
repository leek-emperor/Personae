import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  isSuccessSelector,
  type RecordedStep,
  type Skill,
  type SkillRevision,
  type SkillSummary
} from '../shared/recording'

const directory = (): string => join(app.getPath('userData'), 'recorded-skills')
const file = (id: unknown): string => {
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw Error('INVALID_SKILL_ID')
  return join(directory(), id + '.json')
}

export function cleanStartUrl(raw: string): string {
  const url = new URL(raw)
  if (!['http:', 'https:'].includes(url.protocol)) throw Error('OPEN_WEBSITE_FIRST')
  // Strip credentials, query, fragment and opaque/dynamic path components.
  const safePath = url.pathname
    .split('/')
    .every(
      (part) =>
        /^[a-zA-Z._-]{0,24}$/.test(part) &&
        !/auth|token|reset|confirm|invite|verify|session|secret/i.test(part)
    )
  return url.origin + (safePath ? url.pathname : '/')
}

export function cleanStep(step: RecordedStep): RecordedStep {
  const { action, selector, origin, label, param } = step
  if (
    !['click', 'fill', 'select', 'enter', 'manual'].includes(action) ||
    cleanStartUrl(origin) !== origin + '/' ||
    typeof selector !== 'string' ||
    selector.length > 2000 ||
    (!selector && action !== 'manual') ||
    typeof label !== 'string' ||
    label.length > 80
  )
    throw Error('INVALID_STEP')
  const result: RecordedStep = { action, selector, origin, label }
  if (step.successSelector !== undefined) {
    if (action === 'manual' || !isSuccessSelector(step.successSelector))
      throw Error('INVALID_SUCCESS_SELECTOR')
    result.successSelector = step.successSelector
  }
  const { tab, tabUrl, openedBy, popup } = step
  if (tab !== undefined) {
    if (!Number.isSafeInteger(tab) || tab < 1 || tab > 101) throw Error('INVALID_TAB')
    result.tab = tab
  }
  if (tab && tab > 1) {
    if (typeof tabUrl !== 'string') throw Error('INVALID_TAB')
    result.tabUrl = cleanStartUrl(tabUrl)
    if (openedBy !== undefined) {
      if (!Number.isSafeInteger(openedBy) || openedBy < 1 || openedBy >= tab)
        throw Error('INVALID_TAB')
      result.openedBy = openedBy
      if (popup === true) result.popup = true
    }
  }
  if (action === 'fill' || action === 'select') {
    if (
      typeof param !== 'string' ||
      !param ||
      !/^[\p{L}_][\p{L}\p{N}_-]{0,39}$/u.test(param) ||
      Object.hasOwn(Object.prototype, param)
    )
      throw Error('INVALID_PARAMETER')
    result.param = param
  }
  return result
}

export function validate(skill: Skill): Skill {
  const { skillId, title, description, startUrl, steps } = skill
  file(skillId)
  if (
    typeof title !== 'string' ||
    !title.trim() ||
    title.length > 80 ||
    typeof description !== 'string' ||
    description.length > 500 ||
    !Array.isArray(steps) ||
    !steps.length ||
    steps.length > 100
  )
    throw Error('INVALID_SKILL')
  const cleaned = steps.map(cleanStep)
  const bindings = new Map<number, string>()
  for (const step of cleaned) {
    if (!step.tab || step.tab === 1) continue
    const binding = JSON.stringify([step.tabUrl, step.openedBy, step.popup])
    if (bindings.has(step.tab) && bindings.get(step.tab) !== binding) throw Error('INVALID_TAB')
    bindings.set(step.tab, binding)
  }
  return {
    skillId,
    title: title.trim(),
    description: description.trim(),
    startUrl: cleanStartUrl(startUrl),
    steps: cleaned
  }
}

async function writeJson(target: string, value: unknown): Promise<void> {
  const temp = target + '.' + randomUUID()
  await writeFile(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
  try {
    await rename(temp, target)
  } finally {
    await unlink(temp).catch(() => {})
  }
}

// The history file does not end in .json and cannot be discovered as a live skill.
// Snapshots are validated using the same contract as the active revision.
export async function skillHistory(id: unknown): Promise<SkillRevision[]> {
  const raw = await readFile(file(id) + '.history', 'utf8').catch((e) => {
    if (e.code !== 'ENOENT') throw e
    return '[]'
  })
  return (JSON.parse(raw) as SkillRevision[]).slice(0, 10).map(({ savedAt, skill }) => ({
    savedAt,
    skill: validate({ ...skill, skillId: String(id) })
  }))
}

export async function saveSkill(input: Skill): Promise<Skill> {
  const skill = validate({ ...input, skillId: input.skillId || randomUUID() })
  await mkdir(directory(), { recursive: true, mode: 0o700 })
  const target = file(skill.skillId)
  const previous =
    input.skillId &&
    (await readSkill(input.skillId).catch((e) => {
      if (e.code !== 'ENOENT') throw e
      return null
    }))
  if (previous) {
    if (JSON.stringify(previous) === JSON.stringify(skill)) return skill
    const revisions = await skillHistory(skill.skillId)
    const entry = { savedAt: Date.now(), skill: previous }
    await writeJson(target + '.history', [entry, ...revisions.slice(0, 9)])
  }
  await writeJson(target, skill)
  return skill
}

export async function readSkill(id: unknown): Promise<Skill> {
  return validate(JSON.parse(await readFile(file(id), 'utf8')))
}

export async function listSkills(): Promise<SkillSummary[]> {
  await mkdir(directory(), { recursive: true, mode: 0o700 })
  const skills: SkillSummary[] = []
  for (const filename of await readdir(directory())) {
    if (!filename.endsWith('.json')) continue
    try {
      const { skillId, title, description, steps } = await readSkill(filename.slice(0, -5))
      const params = [...new Set(steps.flatMap((step) => (step.param ? [step.param] : [])))]
      skills.push({ skillId, title, description, params, count: steps.length })
    } catch {
      console.warn('Skipped an unreadable recorded skill.')
    }
  }
  return skills.sort((a, b) => a.title.localeCompare(b.title))
}

export async function removeSkill(id: unknown): Promise<void> {
  await unlink(file(id) + '.history').catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
  await unlink(file(id))
}

export function markdown(skill: Skill): string {
  const escape = (x: string): string =>
    x.replace(/[\r\n]+/g, ' ').replace(/[<>\x60]/g, (c) => '&#' + c.charCodeAt(0) + ';')
  const name = 'personae-' + skill.skillId
  return [
    '---',
    'name: ' + name,
    'description: ' + JSON.stringify(escape(skill.title + ' — ' + skill.description)),
    '---',
    '',
    '# ' + escape(skill.title),
    '',
    escape(skill.description),
    '',
    'Run in Personae using an authorized identity. Verify the website and account first. Never include credentials in parameters. Confirm side effects with the user.',
    '',
    'Skill ID: ' + skill.skillId,
    'Start URL: ' + skill.startUrl,
    '',
    ...skill.steps.map((step, i) =>
      [
        i + 1 + '.',
        step.tab && 'Tab ' + step.tab,
        step.tabUrl && '(' + step.tabUrl + ')',
        step.openedBy && 'opened by tab ' + step.openedBy,
        step.action,
        step.label && escape(step.label),
        step.origin,
        step.selector && '(`' + escape(step.selector) + '`)',
        step.param && '{{' + step.param + '}}',
        step.successSelector &&
          'Wait for a new visible match for `' + escape(step.successSelector) + '`.',
        step.action === 'manual' && 'Stop and ask the user to complete this step.'
      ]
        .filter(Boolean)
        .join(' ')
    ),
    '',
    'After each action check the page. On failure, inspect the current state before resuming at a one-based step with run_skill. Do not repeat submissions.',
    ''
  ].join('\n')
}
