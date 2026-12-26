import type { Scenario } from './scenario'
import type { Skill, SkillSummary } from './recording'

export type RecordingStatus = {
  name: string
  roles: Record<string, string>
  active: boolean
  count: number
  reason?: string
}
export type ScenarioDraft = { scenario: Scenario; skills: Skill[] }
export type TeachingAPI = {
  status(): Promise<RecordingStatus | null>
  start(name: string, roles: Record<string, string>): Promise<void>
  stop(): Promise<ScenarioDraft>
  discard(): Promise<void>
  library(): Promise<SkillSummary[]>
  import(): Promise<ScenarioDraft | null>
  export(draft: ScenarioDraft): Promise<boolean>
  validate(scenario: Scenario): Promise<void>
  save(draft: ScenarioDraft, editing?: string): Promise<Scenario>
}
