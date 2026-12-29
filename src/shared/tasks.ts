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

export interface TaskApi {
  run(input: TaskInput): Promise<RunResult>
  control(action: 'pause' | 'resume' | 'update' | 'cancel', goal?: string): Promise<void>
  approve(id: string, allow: boolean): Promise<void>
  exchange(provider: 'openai' | 'gemini', offer: string): Promise<string>
  onEvent(callback: (event: TaskEvent) => void): () => void
}
