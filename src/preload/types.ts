import type { TaskApi } from '../shared/tasks'
import type { IdentityPreferences, TabState } from '../shared/tabs'
export type ChildWindowState = {
  openerTabId?: string
  targetId: string | null
  url: string | null
  title: string | null
}

export type ProxyScheme = 'http' | 'https' | 'socks5'

/** 代理状态（不含密码明文） */
export type ProxyState = {
  scheme: ProxyScheme
  host: string
  port: number
  username?: string
  hasPassword: boolean
  secretEncrypted: boolean
}

/** 设置代理时从界面传入的字段（密码可选，编辑时不重填则不改） */
export type ProxyInput = {
  scheme?: string
  host?: string
  port?: string | number
  username?: string
  password?: string
}

export type ProxyTestResult = { ok: boolean; ip?: string; error?: string }

export type IdentityState = IdentityPreferences & {
  tabs: TabState[]
  id: string
  name: string
  homeUrl: string
  createdAt: number
  partition: string
  detached: boolean
  isOpen: boolean
  targetId: string | null
  currentUrl: string | null
  title: string | null
  children: ChildWindowState[]
  proxy: ProxyState | null
}

export type AgentInfo = {
  cdpPort: number | null
  cdpError: string | null
  bridgePort: number
  bridgeUrl: string
  bridgeFile: string
  agentBrowserPath: string
}

export type CdpTarget = {
  id: string
  type: string
  title: string
  url: string
}

export type ExtraClient =
  | 'dsh'
  | 'pi'
  | 'opencode'
  | 'openclaw'
  | 'openclawNode'
  | 'hermes'
  | 'cursor'
  | 'kimi'
  | 'antigravity'
  | 'copilot'
  | 'vscode'
  | 'qwen'
export type Host = ExtraClient | 'codex' | 'claude'
export type SetupTarget = 'config' | 'skill'
export type HostInfo = {
  detected: boolean
  skill: boolean
  path: string
  configPath: string
  installed: boolean
  snippet: string
  canRestore: boolean
  canRestoreSkill: boolean
  canRemoveSkill: boolean
}
export type McpSetupInfo = {
  hosts: Record<Host, HostInfo>
  customSnippet: string
  skillText?: string
  nodeRuntime: string
  scriptPath: string
  agentBrowser: string
  scriptExists: boolean
}

export type InstallResult = {
  ok: boolean
  path: string
  action: 'created' | 'updated' | 'unchanged' | 'removed' | 'restored'
  backup?: string
  error?: string
}

export type Api = {
  task: TaskApi
  scenario: import('../shared/scenario').ScenarioAPI
  teaching: import('../shared/teaching').TeachingAPI
  command: <T = unknown>(name: string, args: Record<string, unknown>) => Promise<T>
  identity: {
    list: () => Promise<IdentityState[]>
    add: (name: string, homeUrl?: string) => Promise<IdentityState>
    open: (id: string) => Promise<IdentityState>
    close: (id: string) => Promise<boolean>
    remove: (id: string) => Promise<boolean>
    setProxy: (id: string, input: ProxyInput) => Promise<IdentityState>
    clearProxy: (id: string) => Promise<IdentityState>
    testProxy: (id: string) => Promise<ProxyTestResult>
    onChanged: (cb: () => void) => () => void
  }
  agent: {
    info: () => Promise<AgentInfo>
    targets: () => Promise<{ targets?: CdpTarget[]; error?: string }>
  }
  mcp: {
    info: () => Promise<McpSetupInfo>
    installSkill: (key: Host) => Promise<InstallResult>
    verify: () => Promise<{ desktop: string; client: string; scenario: boolean }>
    installClient: (key: Host) => Promise<InstallResult>
    remove: (key: Host, kind: SetupTarget) => Promise<InstallResult>
    restore: (key: Host, kind: SetupTarget) => Promise<InstallResult>
  }
  app: {
    setTheme: (theme: 'system' | 'dark' | 'light') => Promise<void>
    onDashboardChanged: (handler: () => void) => () => void
    systemLocale?: string
    setLanguage: (lang: string) => Promise<void>
    getPopupBlocker: () => Promise<boolean>
    setPopupBlocker: (enabled: boolean) => Promise<boolean>
    onPopupBlocked: (cb: (url: string) => void) => () => void
  }
}
