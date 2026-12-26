export type RoleBinding = { identity: string; target?: string }
export type ScenarioStep = {
  id: string
  role: string
  title?: string
  dependsOn?: string[]
  commands?: {
    name: string
    args?: Record<string, unknown>
    as?: string
    expect?: Record<string, { selector: string }>
    when?: string
  }[]
  skillId?: string
  from?: number
  to?: number
  params?: Record<string, string>
}
export type Scenario = {
  inputs?: Record<string, string>
  name: string
  roles: Record<string, RoleBinding>
  steps: ScenarioStep[]
}
export type ScenarioItem = {
  id: string
  role: string
  title?: string
  state: 'queued' | 'running' | 'done' | 'failed' | 'skipped' | 'cancelled'
  startedAt?: number
  endedAt?: number
  reason?: string
  checks?: string[]
  outcome?: string
  action?: string
}
export type ScenarioRun = {
  runId: string
  name: string
  roles: Record<string, RoleBinding>
  state: 'running' | 'paused' | 'done' | 'failed' | 'cancelled'
  pausedRoles: string[]
  steps: ScenarioItem[]
  startedAt: number
  endedAt?: number
}
export type ScenarioControl = 'pause' | 'resume' | 'cancel'
export type ScenarioFrame = {
  at: number
  role: string
  step: string
  image: string
  x?: number
  y?: number
  action?: string
}
export type ScenarioAPI = {
  list: () => Promise<Scenario[]>
  save: (scenario: Scenario) => Promise<void>
  remove: (name: string) => Promise<void>
  start: (scenario: Scenario, capture: boolean) => Promise<string>
  demo: (lang: string, broken?: boolean) => Promise<string>
  runs: () => Promise<ScenarioRun[]>
  frames: (runId: string, since?: number) => Promise<ScenarioFrame[]>
  control: (runId: string, action: ScenarioControl, role?: string) => Promise<void>
  takeover: (runId: string, role: string) => Promise<void>
  export: (runId: string, format: 'html' | 'md' | 'json' | 'webm') => Promise<boolean>
}
