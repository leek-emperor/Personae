export interface Session {
  identity: string
  clientName: string
  status: 'running' | 'paused' | 'waiting_user' | 'manual'
  action: string
  startedAt: number
  expiresAt: number
  queue: number
  reason?: string
}

export interface Permissions {
  enabled: boolean
  raw: boolean
  files: boolean
}

export interface Trace {
  identity: string
  clientName: string
  action: string
  time: number
  duration: number
  ok: boolean
}

export interface Account {
  host: string
  status: 'signed_in' | 'signed_out' | 'unknown'
  name?: string
  avatar?: string
  checkedAt: number
}

export interface Dashboard {
  sessions: Session[]
  trace: Trace[]
  permissions: Record<string, Permissions>
  accounts: Record<string, Account[]>
}
