export type IdentityPreferences = {
  group?: string
  tags?: string[]
  favorites?: string[]
  /** Freeze background tabs after this many minutes. Zero or unset disables it. */
  idleMinutes?: number
  backgroundBoost?: boolean
  lastUsedAt?: number
}

export type TabState = {
  tabId: string
  targetId: string | null
  title: string
  url: string
  active: boolean
  suspended: boolean
  loading?: boolean
}

export type ToolbarStatus = {
  clientName?: string
  status: string
  action?: string
  startedAt?: number
}

export type ToolbarAction = 'pause' | 'takeover' | 'resume'
