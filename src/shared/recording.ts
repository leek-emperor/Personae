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
  /** A single marker that must become visible on this page after the action. */
  successSelector?: string
}

export interface Skill {
  skillId: string
  title: string
  description: string
  startUrl: string
  steps: RecordedStep[]
}
export type SkillRevision = { savedAt: number; skill: Skill }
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

// Accept stable markers only. Keep arbitrary form values and URL fragments
// out of shared success conditions, including on JSON import.
export function isSuccessSelector(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^(?:[.#][A-Za-z_][\w-]{0,63}|\[(?:data-testid|role)="[A-Za-z_][\w-]{0,63}"\])$/.test(value) &&
    !/password|token|cookie|secret|\d{6}/i.test(value)
  )
}
