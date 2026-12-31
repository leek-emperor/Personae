import { createHash } from 'node:crypto'
import type { Action, DecisionModel, TaskContext } from './contracts.mjs'

type Step = { path: string } & (
  | { name: 'click'; target: string }
  | { name: 'fill'; target: string; slot: number }
  | { name: 'scroll'; y: number }
)

export interface TaskSkill {
  version: 1
  origin: string
  steps: Step[]
}

const hashPattern = /^[a-f0-9]{64}$/
const digest = (value: string): string => createHash('sha256').update(value).digest('hex')
type Element = TaskContext['elements'][number]
const key = (el: Element): string => digest(JSON.stringify([el.role, el.name]))

function resolve(context: TaskContext, target: string): Element | undefined {
  if (context.truncated) return
  const matches = context.elements.filter((el) => key(el) === target)
  const el = matches[0]
  if (
    matches.length !== 1 ||
    !el.name.trim() ||
    el.disabled ||
    ['password', 'file'].includes(el.role)
  )
    return
  return el
}

/** Append only confirmed, successfully dispatched commands. Discard the recorder on a revision. */
export class SkillRecorder {
  private skill: TaskSkill | undefined
  private slots = 0
  private invalid = false

  record(actions: Action[], context: TaskContext): void {
    if (this.invalid) return
    const url = new URL(context.url)
    const path = digest(url.pathname)
    this.skill ??= { version: 1, origin: url.origin, steps: [] }
    if (url.origin !== this.skill.origin || !['http:', 'https:'].includes(url.protocol)) {
      this.invalid = true
      return
    }
    for (const action of actions) {
      if (action.name === 'navigate' || action.name === 'switch_tab') {
        this.invalid = true
        return
      }
      if (action.name === 'scroll') {
        this.skill.steps.push({ name: 'scroll', path, y: action.y })
        continue
      }
      const el = context.elements.find((item) => item.ref === action.ref)
      if (!el || resolve(context, key(el)) !== el) {
        this.invalid = true
        return
      }
      const target = key(el)
      this.skill.steps.push(
        action.name === 'click'
          ? { name: 'click', path, target }
          : { name: 'fill', path, target, slot: this.slots++ }
      )
    }
  }

  finish(evidence: string): TaskSkill | undefined {
    if (!this.invalid && this.skill?.steps.length && evidence.trim()) return this.skill
    return undefined
  }
}

/** One replay instance per task. Resolve every action on a new snapshot, including batched fills. */
export function replaySkill(skill: TaskSkill, params: string[], evidence: string): DecisionModel {
  let slots = 0
  if (
    skill?.version !== 1 ||
    !Array.isArray(skill.steps) ||
    !skill.steps.length ||
    !Array.isArray(params) ||
    ![...skill.steps].every((step) => {
      if (!step || !hashPattern.test(step.path)) return false
      if (step.name === 'scroll') return Number.isSafeInteger(step.y) && Math.abs(step.y) <= 5000
      if (!hashPattern.test(step.target)) return false
      if (step.name === 'click') return true
      return step.name === 'fill' && step.slot === slots++ && typeof params[step.slot] === 'string'
    }) ||
    slots !== params.length ||
    typeof evidence !== 'string' ||
    !evidence.trim()
  )
    throw Error('INVALID_SKILL_INPUT')

  const { origin, steps } = structuredClone(skill)
  const values = [...params]
  let cursor = 0
  let stopped = false
  return {
    async decide(context, signal) {
      signal.throwIfAborted()
      const url = new URL(context.url)
      const step = steps[cursor]
      const blocked = { type: 'ask', question: 'SKILL_CONTEXT_CHANGED' } as const
      if (stopped) return blocked
      stopped = true
      if (
        url.origin !== origin ||
        !['http:', 'https:'].includes(url.protocol) ||
        context.revision !== 1 ||
        context.recoveries !== 0 ||
        context.completedPlans !== cursor
      )
        return blocked
      if (!step) return { type: 'done', result: 'Skill replay completed.', evidence }
      if (digest(url.pathname) !== step.path) return blocked
      let action: Action
      if (step.name === 'scroll') action = { name: 'scroll', y: step.y }
      else {
        const el = resolve(context, step.target)
        if (!el) return blocked
        action =
          step.name === 'fill'
            ? { name: 'fill', ref: el.ref, text: values[step.slot] }
            : { name: 'click', ref: el.ref }
      }
      // A fresh turn, recovery or missing receipt must never advance or retry a write.
      cursor++
      stopped = false
      return { type: 'plan', actions: [action] }
    }
  }
}
