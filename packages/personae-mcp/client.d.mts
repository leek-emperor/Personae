// Generated from sdk.mts by npm run sdk:build.
import type { Batch, Commands, Plan, Scenario, ToolName } from './commands.mjs'
export type * from './commands.mjs'
export declare const catalog: ReadonlyArray<{
  name: ToolName
  group: string
  description: string
  inputSchema: Record<string, unknown>
}>
export declare function diagnostic(err: Error): {
  error: string
  code: string
  hint?: string
}
export declare const version: string
export type PlanReceipt = {
  runId: string
  state: 'done' | 'stopped' | 'unknown' | 'partial' | 'running'
  outcome?: string
  step: number
  reason?: string
  unverified?: number[]
}
export type PlanResult = PlanReceipt & {
  data: Record<string, unknown>
  replayed?: boolean
}
export type ParallelItem = Partial<Omit<PlanReceipt, 'state'>> & {
  identity: string
  target?: string
  data?: Record<string, unknown>
  state: PlanReceipt['state'] | 'queued' | 'cancelled' | 'skipped'
}
export type ParallelResult = {
  runId: string
  state: 'running' | 'done' | 'partial' | 'cancelled' | 'stopped'
  results: ParallelItem[]
  completed: number
  total: number
  replayed?: boolean
}
export type ScenarioRun = Pick<Scenario, 'name' | 'roles'> & {
  runId: string
  state: 'running' | 'paused' | 'done' | 'failed' | 'cancelled'
  pausedRoles: string[]
  startedAt: number
  endedAt?: number
  steps: Array<{
    id: string
    role: string
    title?: string
    action?: string
    startedAt?: number
    endedAt?: number
    state: 'queued' | 'running' | 'done' | 'failed' | 'skipped' | 'cancelled'
    reason?: string
    outcome?: string
  }>
}
export type ScenarioSummary = Pick<Scenario, 'name' | 'roles'> & {
  steps: number
}
export type SavedQuery = {
  templateId: string
  origin: string
  params: string[]
}
export type PageUpdate = {
  cursor: string
  changed: boolean
  visual: boolean
  fields?: string[]
  truncated?: boolean
  base64?: string
  mimeType?: string
  width?: number
  height?: number
}
export interface Identity {
  id: string
  name: string
  url: string | null
  isOpen: boolean
  targetId: string | null
  children: Array<{
    targetId: string | null
    openerTabId?: string
    url: string
    title: string
  }>
}
export interface Tab {
  tabId: string
  targetId: string | null
  title: string
  url: string
  active: boolean
  suspended: boolean
  loading?: boolean
}
export type WorkerStatus = {
  id: string
  goal: string
  target: string
  state: 'running' | 'done' | 'blocked' | 'cancelled' | 'timeout' | 'budget'
  step: number
  message?: string
  fullResultPath?: string
}
export interface SessionStatus {
  identity: string
  clientName: string
  status: 'running' | 'paused' | 'waiting_user' | 'manual'
  action: string
  startedAt: number
  expiresAt: number
  queue: number
  reason?: string
}
export interface ElementRef {
  ref: string
  role: string
  name: string
  disabled: boolean
  checked?: boolean
}
type Header = {
  snapshotId: string
  url: string
  title: string
  truncated: boolean
}
export type Snapshot = Header & {
  elements: ElementRef[]
  text?: string
}
export type SnapshotDiff = Header & {
  added: ElementRef[]
  removed: string[]
  changed: ElementRef[]
}
export type BrowserDialog = {
  type: string
  message: string
}
export type Interrupted = {
  interrupted: true
  dialog: BrowserDialog
}
type Action =
  | {
      ok: true
      dialog?: BrowserDialog
    }
  | Interrupted
export type BatchResult =
  | {
      results: unknown[]
      dialog?: BrowserDialog
    }
  | Interrupted
export interface KnownOutputs {
  doctor: {
    connected: true
    clientVersion: string
    desktopVersion: string
    latencyMs: number
    commands: number
    next: string
    capabilities: Record<string, unknown>
  }
  list_identities: Identity[]
  open_identity: {
    id: string
    isOpen: true
  }
  identity_stats: {
    memoryKB: number
    cpu: number
    tabs: number
    suspended: number
    processes: number
  }
  check_account: {
    host: string
    status: 'signed_in' | 'signed_out' | 'unknown'
    checkedAt: number
    name?: string
    avatar?: string
  }
  spawn_agent: WorkerStatus
  agent_status: WorkerStatus[]
  message_agent: WorkerStatus
  wait_agent: WorkerStatus
  interrupt_agent: WorkerStatus
  list_tabs: Tab[]
  create_tab: Tab
  activate_tab: Tab
  close_tab: {
    closed: string
  }
  list_sessions: SessionStatus[]
  get_session_status: SessionStatus | null
  acquire_session: SessionStatus
  release_session: {
    released: boolean
  }
  request_takeover: SessionStatus
  watch_page: PageUpdate
  observe:
    | (Snapshot & {
        reviewId?: string
        readyState: string
        frames: Array<{
          title: string | null
          selector: string | null
        }>
      })
    | Interrupted
  snapshot: Snapshot | SnapshotDiff | Interrupted
  frame_snapshot: KnownOutputs['snapshot']
  get_text: string
  get_url: string
  screenshot:
    | {
        base64: string
        mimeType: 'image/png'
      }
    | {
        path: string
      }
    | Interrupted
  get_dialog: BrowserDialog | null
  handle_dialog: unknown
  navigate: string | Interrupted
  wait_for:
    | {
        matched: true
      }
    | Interrupted
  click: Action
  fill: Action
  select: Action
  hover: Action
  press: Action
  scroll:
    | {
        x: number
        y: number
      }
    | Interrupted
  upload_file: Action
  download_file:
    | {
        ok: boolean
        state: string
        path: string
      }
    | Interrupted
  list_skills: Array<{
    skillId: string
    title: string
    description: string
    params: string[]
    count: number
  }>
  get_skill: {
    skillId: string
    title: string
    description: string
    startUrl: string
    steps: Record<string, unknown>[]
    markdown: string
  }
  run_skill: {
    ok: boolean
    completed: number
    failedAt?: number
    reason?: string
  }
  load_skill: string | Record<string, unknown>
  act: BatchResult | PlanResult
  plan_receipt: PlanReceipt
  parallel: ParallelResult
  parallel_status: ParallelResult
  parallel_cancel: ParallelResult
  run_scenario: ScenarioRun
  control_scenario: ScenarioRun
  save_scenario: {
    name: string
  }
  get_scenario: ScenarioRun | Scenario | ScenarioSummary[]
  save_query: SavedQuery
  list_queries: SavedQuery[]
  delete_query: {
    deleted: true
  }
  eval_js: unknown
}
export type ClientOptions = {
  clientName?: string
  clientId?: string
  bridgeFile?: string
}
export type CallOptions = {
  signal?: AbortSignal
}
export type SessionOptions = CallOptions & {
  waitMs?: number
  ttlMs?: number
}
export type WatchOptions = CallOptions & {
  visual?: boolean
  timeoutMs?: number
  limit?: number
}
type Scope = 'client' | 'session' | 'tab'
type Camel<S extends string> = S extends `${infer Head}_${infer Tail}`
  ? `${Head}${Capitalize<Camel<Tail>>}`
  : S
type SessionControl = 'acquire_session' | 'release_session' | 'request_takeover'
type ScopedName = Exclude<
  {
    [K in ToolName]: Commands[K] extends {
      identity: string
    }
      ? K
      : never
  }[ToolName],
  SessionControl
>
type TabName = {
  [K in ScopedName]: 'target' extends keyof Commands[K] ? K : never
}[ScopedName]
type Key<S extends Scope> = S extends 'client'
  ? ToolName
  : S extends 'session'
    ? ScopedName
    : TabName
type RemoveKeys<T, K extends string> = T extends unknown ? Omit<T, K> : never
type Args<S extends Scope, T> = S extends 'client'
  ? T
  : RemoveKeys<T, S extends 'session' ? 'identity' : 'identity' | 'target'>
type Input<T> =
  Record<never, never> extends T
    ? [args?: keyof T extends never ? Record<string, never> : T, options?: CallOptions]
    : [args: T, options?: CallOptions]
type ScenarioGetter = {
  (
    args: {
      runId: string
    },
    options?: CallOptions
  ): Promise<ScenarioRun>
  (
    args: {
      name: string
    },
    options?: CallOptions
  ): Promise<Scenario>
  (args?: Record<string, never>, options?: CallOptions): Promise<ScenarioSummary[]>
}
type Act<S extends Scope> = {
  (args: Args<S, Plan>, options?: CallOptions): Promise<PlanResult>
  (args: Args<S, Batch>, options?: CallOptions): Promise<BatchResult>
}
type SnapshotMethod<T> = {
  (
    args: T & {
      since: string
    },
    options?: CallOptions
  ): Promise<SnapshotDiff | Interrupted>
  (
    ...input: Input<
      T & {
        since?: never
      }
    >
  ): Promise<Snapshot | Interrupted>
  (...input: Input<T>): Promise<Snapshot | SnapshotDiff | Interrupted>
}
type Methods<S extends Scope> = {
  [K in Key<S> as Camel<K>]: K extends 'get_scenario'
    ? ScenarioGetter
    : K extends 'act'
      ? Act<S>
      : K extends 'snapshot' | 'frame_snapshot'
        ? SnapshotMethod<Args<S, Commands[K]>>
        : (...input: Input<Args<S, Commands[K]>>) => Promise<KnownOutputs[K]>
}
type Call<S extends Scope> = {
  (name: 'act', args: Args<S, Plan>, options?: CallOptions): Promise<PlanResult>
  (name: 'act', args: Args<S, Batch>, options?: CallOptions): Promise<BatchResult>
  <K extends Key<S>>(name: K, ...input: Input<Args<S, Commands[K]>>): Promise<KnownOutputs[K]>
}
export type BrowserTab = Methods<'tab'> & {
  readonly identity: string
  readonly target: string
  batch(commands: Batch['commands'], options?: CallOptions): Promise<BatchResult>
  plan(
    input: RemoveKeys<Plan, 'identity' | 'target' | 'mode'>,
    options?: CallOptions
  ): Promise<PlanResult>
  watch(options?: WatchOptions): AsyncGenerator<PageUpdate>
}
export type BrowserSession = Methods<'session'> & {
  readonly identity: string
  call: Call<'session'>
  tab(target: string): BrowserTab
  batch(
    commands: Batch['commands'],
    scope?: {
      target?: string
      frame?: string
    }
  ): Promise<BatchResult>
  receipt(runId: string, options?: CallOptions): Promise<PlanReceipt>
  watch(
    options: WatchOptions & {
      target: string
    }
  ): AsyncGenerator<PageUpdate>
}
export type PersonaeClient = Methods<'client'> & {
  readonly clientId: string
  withSession<T>(
    identity: string,
    work: (browser: BrowserSession) => T | Promise<T>,
    options?: SessionOptions
  ): Promise<T>
  call: {
    (
      name: 'get_scenario',
      args: {
        runId: string
      },
      options?: CallOptions
    ): Promise<ScenarioRun>
    (
      name: 'get_scenario',
      args: {
        name: string
      },
      options?: CallOptions
    ): Promise<Scenario>
    (
      name: 'get_scenario',
      args?: Record<string, never>,
      options?: CallOptions
    ): Promise<ScenarioSummary[]>
  } & Call<'client'>
}
export declare class PersonaeError extends Error {
  readonly code: string
  readonly hint?: string
  constructor(error: Error | string)
}
type Invoke = (
  name: ToolName,
  args?: Record<string, unknown>,
  options?: CallOptions
) => Promise<unknown>
export declare function sessionFromTransport(identity: string, call: Invoke): BrowserSession
/** Use one client per independent task. Calls never retry failed mutations. */
export declare function createClient({
  clientId,
  clientName,
  bridgeFile
}?: ClientOptions): PersonaeClient
