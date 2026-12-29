import type { TaskSkill } from './skill.mjs'
import type { ElementRef } from '../../personae-mcp/client.mjs'

export type Action =
  | { name: 'click'; ref: string }
  | { name: 'fill'; ref: string; text: string }
  | { name: 'scroll'; y: number }

export type Decision =
  | { type: 'plan'; actions: Action[] }
  | { type: 'wait' }
  | { type: 'ask'; question: string }
  | { type: 'done'; result: string; evidence: string }

export interface TaskContext {
  maxActions?: number
  truncated?: boolean
  completedPlans: number
  revision: number
  recoveries: number
  goal: string
  url: string
  text: string
  elements: ElementRef[]
  history: string[]
  changes: string[]
  image?: { base64: string; mimeType: string }
}

export interface DecisionModel {
  decide(context: TaskContext, signal: AbortSignal): Promise<Decision>
}
export interface Turn {
  revision: number
  goal: string
  signal: AbortSignal
}
export interface Control {
  waitReady(): Promise<Turn>
}
export type Progress = {
  type: 'observe' | 'decision' | 'action' | 'wait' | 'recovery'
  revision: number
  step: number
  detail?: string
}
export interface RunOptions {
  origin?: string
  target: string
  model: DecisionModel
  planner?: DecisionModel
  maxSteps: number
  maxActions: number
  visual?: boolean
  recordSkill?: boolean
  approve?: (actions: Action[], context: TaskContext, signal: AbortSignal) => Promise<boolean>
  onProgress?: (event: Progress) => void
}
export type RunResult = {
  skill?: TaskSkill
  verification?: 'observed' | 'changed'
  state: 'done' | 'blocked' | 'budget' | 'cancelled' | 'timeout'
  message: string
  steps: number
  revision: number
}
