import type {
  ApprovalMode,
  PriorTurn,
  Progress,
  RunResult,
  UsageMetrics
} from '../../packages/personae-harness/src/contracts.mjs'

export type { ApprovalMode, UsageMetrics }

export type TaskInput = {
  sessionId: string
  identity: string
  target: string
  origin: string
  goal: string
  model: 'gpt' | 'deepseek' | 'custom'
  approvalMode?: ApprovalMode
  conversation?: PriorTurn[]
}
export type TaskEvent =
  | { type: 'agents'; agents: NonNullable<RunResult['agents']> }
  | { type: 'target'; sessionId: string; target: Target }
  | { type: 'progress'; progress: Progress }
  | { type: 'approval'; id: string; actions: string[]; highRisk?: boolean }
  | { type: 'auto_approved'; actions: string[]; mode: ApprovalMode }
  | { type: 'question'; id: string; question: string }
  | { type: 'dismiss'; id: string }

export type TaskAvailability = {
  models: Record<TaskInput['model'], boolean>
  voice: Record<'openai' | 'gemini', boolean>
}

export type DockRequest = {
  identity: string
  target?: string
  bounds: { x: number; y: number; width: number; height: number }
  attach?: boolean
}

export type Target = Pick<TaskInput, 'identity' | 'target' | 'origin'> & {
  newTab?: boolean
  identityName?: string
  tabTitle?: string
}

export type TraceKind =
  | 'worker'
  | 'observe'
  | 'decision'
  | 'compact'
  | 'approval'
  | 'question'
  | 'action'
  | 'wait'
  | 'recovery'
  | 'update'
  | 'verify'

export type TraceStatus = 'active' | 'done' | 'warn' | 'rejected'

export type TraceStep = {
  id: string
  kind: TraceKind
  step: number
  status: TraceStatus
  detail?: string
  items?: string[]
  startedAt: number
  durationMs?: number
}

export type SessionTurn = {
  id: string
  identity: string
  goal: string
  origin: string
  state: RunResult['state']
  rawCode?: string
  verification?: RunResult['verification']
  message: string
  steps: number
  elapsedMs: number
  trace: TraceStep[]
  usage?: UsageMetrics
}

export type ChatSession = {
  archived?: boolean
  id: string
  title: string
  target?: Target
  model?: TaskInput['model']
  draft: string
  turns: SessionTurn[]
}

export type ChatHistory = { sessions: ChatSession[]; activeId: string }

export interface TaskApi {
  prepareTarget(bound?: Target, claimed?: string[]): Promise<Target | null>
  readHistory(): Promise<ChatHistory | undefined>
  saveHistory(history: ChatHistory): Promise<void>
  availability(): Promise<TaskAvailability>
  run(input: TaskInput): Promise<RunResult>
  control(action: 'pause' | 'resume' | 'update' | 'cancel', goal?: string): Promise<void>
  approve(id: string, allow: boolean): Promise<void>
  setApprovalMode(mode: ApprovalMode): Promise<void>
  reply(id: string, answer: string | null): Promise<void>
  dock(request: DockRequest | null): Promise<boolean>
  exchange(provider: 'openai' | 'gemini', offer: string, id: string): Promise<string>
  cancelExchange(id: string): Promise<void>
  onEvent(callback: (event: TaskEvent) => void): () => void
}
