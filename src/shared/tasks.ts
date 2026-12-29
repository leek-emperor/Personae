import type { Progress, RunResult } from '../../packages/personae-harness/src/contracts.mjs'

export type TaskInput = {
  identity: string
  target: string
  origin: string
  goal: string
  model: 'gpt' | 'deepseek' | 'custom'
}
export type TaskEvent =
  | { type: 'progress'; progress: Progress }
  | { type: 'approval'; id: string; actions: string[] }
  | { type: 'dismiss'; id: string }

export type TaskAvailability = {
  models: Record<TaskInput['model'], boolean>
  voice: Record<'openai' | 'gemini', boolean>
}

export interface TaskApi {
  availability(): Promise<TaskAvailability>
  run(input: TaskInput): Promise<RunResult>
  control(action: 'pause' | 'resume' | 'update' | 'cancel', goal?: string): Promise<void>
  approve(id: string, allow: boolean): Promise<void>
  exchange(provider: 'openai' | 'gemini', offer: string, id: string): Promise<string>
  cancelExchange(id: string): Promise<void>
  onEvent(callback: (event: TaskEvent) => void): () => void
}
