export type RecordedStep = {
  /** Logical page bindings, never Electron IDs. Missing tab denotes legacy tab 1. */
  tab?: number
  tabUrl?: string
  openedBy?: number
  popup?: boolean
  action: 'click' | 'fill' | 'select' | 'enter' | 'manual'
  origin: string
  selector: string
  label: string
  param?: string
}

export interface Skill {
  skillId: string
  title: string
  description: string
  startUrl: string
  steps: RecordedStep[]
}
export interface SkillSummary {
  skillId: string
  title: string
  description: string
  params: string[]
  count: number
}
export interface ReplayResult {
  ok: boolean
  completed: number
  failedAt?: number
  reason?: string
}
