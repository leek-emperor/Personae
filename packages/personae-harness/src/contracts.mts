import type { TaskSkill } from './skill.mjs'
import type { ElementRef } from '../../personae-mcp/client.mjs'

export type Action =
  | { name: 'click'; ref: string }
  | { name: 'fill'; ref: string; text: string }
  | { name: 'scroll'; y: number }
  | { name: 'navigate'; url: string }
  | { name: 'switch_tab'; target: string }

export type { WorkerStatus } from '../../personae-mcp/client.mjs'
import type { WorkerStatus } from '../../personae-mcp/client.mjs'
export type WorkerCommand =
  | { type: 'spawn_agent'; goal: string; target: string }
  | { type: 'agent_status'; id?: string }
  | { type: 'wait_agent' | 'interrupt_agent'; id: string }
  | { type: 'message_agent'; id: string; message: string }

export type Decision =
  | WorkerCommand
  | { type: 'plan'; actions: Action[] }
  | { type: 'wait' }
  | { type: 'read' }
  | { type: 'ask'; question: string }
  | { type: 'done'; result: string; evidence: string }

export type ApprovalMode = 'ask' | 'auto_safe' | 'always'

export interface UsageMetrics {
  contextTokens: number
  maxContextTokens: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  cacheHitTokens: number
  cacheMissTokens: number
  compactions: number
  requests: number
}

export interface PriorTurn {
  goal: string
  state: RunResult['state']
  message: string
}

export type ChatMessage = {
  role: 'system' | 'user' | 'assistant'
  content:
    | string
    | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>
}

export interface DecisionOutcome {
  decision: Decision
  rawContent: string
  promptTokens?: number
  completionTokens?: number
  cacheHitTokens?: number
  cacheMissTokens?: number
}

export type TabInfo = {
  id: string
  url: string
  title: string
  active: boolean
  suspended: boolean
}

export interface TaskContext {
  agentId?: string
  agents?: WorkerStatus[]
  currentTab?: string
  tabs?: TabInfo[]
  conversation?: PriorTurn[]
  compactedSummary?: string
  maxActions?: number
  truncated?: boolean
  fullResultPath?: string
  hasMore?: boolean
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
  decideMessages?(messages: ChatMessage[], signal: AbortSignal): Promise<DecisionOutcome>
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
  type: 'observe' | 'decision' | 'action' | 'wait' | 'recovery' | 'compact'
  revision: number
  step: number
  detail?: string
  usage?: UsageMetrics
}
export interface RunOptions {
  onAgents?: (agents: WorkerStatus[]) => void
  toolResultDir?: string
  origin?: string
  target: string
  conversation?: PriorTurn[]
  model: DecisionModel
  planner?: DecisionModel
  maxSteps?: number
  maxContextTokens?: number
  maxActions: number
  visual?: boolean
  recordSkill?: boolean
  approve?: (actions: Action[], context: TaskContext, signal: AbortSignal) => Promise<boolean>
  ask?: (question: string, context: TaskContext, signal: AbortSignal) => Promise<string | null>
  onTarget?: (target: string, origin: string) => void
  onProgress?: (event: Progress) => void
}
export type RunResult = {
  agents?: WorkerStatus[]
  skill?: TaskSkill
  verification?: 'observed' | 'changed'
  state: 'done' | 'blocked' | 'budget' | 'cancelled' | 'timeout'
  message: string
  steps: number
  revision: number
  usage?: UsageMetrics
}
