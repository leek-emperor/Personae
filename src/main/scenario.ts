import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { app, dialog } from 'electron'
import {
  mapScenarioValues,
  triggerNames,
  validateArgs,
  validateScenario
} from '../../packages/personae-mcp/catalog.mjs'
import type { PlanResult } from '../../packages/personae-mcp/client.mjs'
import type { ReplayResult } from '../shared/recording'
import type {
  Scenario,
  ScenarioControl,
  ScenarioItem,
  ScenarioRun,
  ScenarioStep
} from '../shared/scenario'
import { identityManager } from './identity'
import { pageCommand } from './page-actions'
import { isRecording, recorderCommand } from './recorder'
import { isAgentEnabled, withSession } from './sessions'
import { beginCapture, endCapture, captureStep } from './scenario-report'
import { saveScenario, savedScenarios } from './scenario-library'

export { saveScenario, savedScenarios, removeScenario } from './scenario-library'

type Args = Record<string, unknown>
type Job = {
  owner: string
  fingerprint: string
  run: ScenarioRun
  control?: (action: ScenarioControl, role?: string) => void
}
type Pin = ReturnType<typeof identityManager.pinTab>
const jobs = new Map<string, Job>()
const lifetime = 15 * 60_000

function prune(): void {
  const cutoff = Date.now() - lifetime
  for (const [key, { run }] of jobs) if (run.endedAt && run.endedAt <= cutoff) jobs.delete(key)
}

export function scenarioRuns(): ScenarioRun[] {
  prune()
  return Array.from(jobs.values(), (job) => job.run).reverse()
}

export function controlScenario(runId: string, action: ScenarioControl, role?: string): void {
  validateArgs('control_scenario', { runId, action, ...(role !== undefined ? { role } : {}) })
  const job = jobs.get(runId)
  if (!job?.control) throw Error('SCENARIO_NOT_RUNNING')
  if (role !== undefined && !Object.hasOwn(job.run.roles, role)) throw Error('UNKNOWN_ROLE')
  job.control(action, role)
}

function available(identity: string): boolean {
  return identityManager.hasIdentity(identity) && isAgentEnabled(identity)
}

function errorCode(error: unknown): string {
  return error instanceof Error && error.name === 'TimeoutError'
    ? 'SCENARIO_TIMEOUT'
    : ((error instanceof Error
        ? error.message.match(/^[A-Z][A-Z_0-9]{1,63}(?=:|$)/)?.[0]
        : undefined) ?? 'STEP_FAILED')
}

function firstAction(step: ScenarioStep): string {
  const commands = step.commands ?? []
  return (
    commands.find((c) => triggerNames.includes(c.name))?.name ?? commands[0]?.name ?? 'run_skill'
  )
}

// Resolve literal values once, without recursively expanding strings read from websites.
function bind(step: ScenarioStep, input: Scenario, outputs: Map<string, Args>): ScenarioStep {
  return mapScenarioValues(step, (raw: string) => {
    const slot = /^\$\{([^.{}]+)\.([^.{}]+)\}$/.exec(raw)
    if (!slot) return raw
    const [, source, key] = slot
    const value = source === 'input' ? input.inputs?.[key] : outputs.get(source)?.[key]
    if (typeof value !== 'string' || value.length > 8192) throw Error('INVALID_STEP_OUTPUT')
    return value
  }) as ScenarioStep
}

async function execute(
  job: Job,
  client: string,
  step: ScenarioStep,
  item: ScenarioItem,
  pins: Map<string, Pin>,
  stop: AbortSignal,
  sources: string[]
): Promise<Args> {
  const { role, commands } = step
  const { identity } = job.run.roles[role]
  const pin = pins.get(role)!
  const target = pin.target
  const name = commands ? 'act' : 'run_skill'
  const args = commands
    ? { identity, target, mode: 'plan', commands }
    : {
        identity,
        skillId: step.skillId,
        params: step.params,
        from: step.from,
        to: step.to,
        scenarioRunId: job.run.runId,
        scenarioTarget: target,
        lang: app.getLocale().startsWith('zh') ? 'zh' : 'en'
      }
  // Use the standard, permission-checked agent lane for desktop launches as well.
  const owner = job.owner === 'local' ? 'scenario:' + job.run.runId : job.owner
  const result = await withSession(
    name,
    args,
    owner,
    client,
    async (leaseGuard, leaseSignal) => {
      const signal = leaseSignal ? AbortSignal.any([stop, leaseSignal]) : stop
      const guard = (): void => {
        signal.throwIfAborted()
        leaseGuard()
        if (sources.some((id) => !available(id))) throw Error('IDENTITY_UNAVAILABLE')
        if (commands) pin.check()
        if (isRecording(identity)) throw Error('RECORDING_ACTIVE')
      }
      guard()
      // A continuation can return to a document opened by the preceding
      // recorded segment. The recorder verifies the original tab, skill and
      // run binding again before it sends any input.
      if ((step.from ?? 1) === 1) pin.check(true)
      else identityManager.page(identity, target)
      if (commands) {
        const plan = (await pageCommand(name, args, guard, signal, owner)) as PlanResult
        if (plan.state !== 'done') {
          item.outcome = plan.state
          throw Error(plan.reason ?? 'PLAN_FAILED')
        }
        item.outcome = plan.unverified?.length
          ? 'unverified'
          : (plan.outcome ?? (commands.some((c) => c.name === 'wait_for') ? 'matched' : undefined))
        return plan.data
      }
      if (
        (step.from ?? 1) === 1 &&
        identityManager.page(identity) !== identityManager.page(identity, target)
      )
        throw Error('TAB_CHANGED')
      const replay = (await recorderCommand(name, args, guard, signal)) as ReplayResult
      if (!replay.ok) throw Error(replay.reason ?? 'SKILL_FAILED')
      guard()
      // A final click can navigate. Wait only when a later step needs the
      // original tab. Never repeat the click or fall back to another tab.
      if (job.run.steps.some((s) => s.role === role && s.state === 'queued')) {
        const page = identityManager.page(identity, target)
        const deadline = Date.now() + 5000
        while (!page.isDestroyed() && page.isLoadingMainFrame() && Date.now() < deadline) {
          await delay(50, undefined, { signal })
          guard()
        }
        pins.set(role, identityManager.pinTab(identity, target))
      }
      return {}
    },
    stop,
    true
  )
  return result as Args
}

async function confirm(input: Scenario, save: boolean, signal?: AbortSignal): Promise<boolean> {
  const zh = app.getLocale().startsWith('zh')
  const names = new Map(identityManager.list().map((i) => [i.id, i.name]))
  const bindings = Object.entries(input.roles).map(([role, { identity, target }]) =>
    [role, names.get(identity), target].filter(Boolean).join(' · ')
  )
  const { response, checkboxChecked } = await dialog.showMessageBox({
    ...(!save
      ? {
          checkboxChecked: false,
          checkboxLabel: zh
            ? '在本机录下所选页面，可能包含隐私信息'
            : 'Record selected pages locally. They may contain private information.'
        }
      : {}),
    signal,
    type: 'warning',
    noLink: true,
    cancelId: 0,
    defaultId: 0,
    buttons: zh ? ['取消', '确认'] : ['Cancel', 'Confirm'],
    message: save
      ? zh
        ? '保存此场景并替换同名场景？'
        : 'Save this scenario and replace any with the same name?'
      : zh
        ? '允许跨角色执行？操作可能传递信息、提交表单或修改数据。'
        : 'Run across roles? This may transfer data between accounts, submit forms or change data.',
    detail: [
      input.name,
      ...bindings,
      ...input.steps.map((step) =>
        [
          step.role,
          step.title || step.id,
          step.commands?.map((c) => c.name).join(', ') ?? step.skillId
        ].join(' · ')
      )
    ].join('\n')
  })
  if (response !== 1) throw Error('SCENARIO_DECLINED')
  return checkboxChecked
}

async function start(
  runId: string,
  input: Scenario,
  owner: string,
  client: string,
  disconnect?: AbortSignal
): Promise<ScenarioRun> {
  validateScenario(input)
  disconnect?.throwIfAborted()
  prune()
  const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('base64url')
  const previous = jobs.get(runId)
  if (previous) {
    if (previous.owner !== owner || previous.fingerprint !== fingerprint)
      throw Error('RUN_ID_CONFLICT')
    return previous.run
  }
  if (jobs.size >= 256) throw Error('RECEIPT_CAPACITY')
  const pins = new Map<string, Pin>()
  const roles = Object.fromEntries(
    Object.entries(input.roles).map(([role, { identity, target }]) => {
      if (!available(identity)) throw Error('UNKNOWN_IDENTITY')
      if (isRecording(identity)) throw Error('RECORDING_ACTIVE')
      const current =
        owner === 'local' && !target ? 'tab-' + identityManager.page(identity).id : target
      const pin = identityManager.pinTab(identity, current)
      pins.set(role, pin)
      return [role, { identity, target: pin.target }]
    })
  )
  const steps = input.steps.map(({ id, role, title }, index): ScenarioItem => ({
    id,
    role,
    title,
    state: 'queued',
    action: firstAction(input.steps[index]),
    // Record assertion labels only. Page selectors and bound input values stay private.
    checks: input.steps[index].commands?.flatMap((c) =>
      c.name === 'wait_for' ? ['wait_for'] : Object.keys(c.expect ?? {})
    )
  }))
  const run: ScenarioRun = {
    runId,
    name: input.name,
    roles,
    steps,
    startedAt: Date.now(),
    state: 'running',
    pausedRoles: []
  }
  const job: Job = { run, owner, fingerprint }
  jobs.set(runId, job)
  const byId = new Map(steps.map((item) => [item.id, item]))
  const outputs = new Map<string, Args>()
  const active = new Map<string, AbortController>()
  const cancellation = new AbortController()
  const signals = [cancellation.signal, AbortSignal.timeout(lifetime)]
  if (disconnect) signals.push(disconnect)
  const stop = AbortSignal.any(signals)
  let wake = (): void => {}
  const notify = (): void => wake()
  stop.addEventListener('abort', notify, { once: true })
  job.control = (action, role) => {
    if (action === 'cancel') {
      if (!role) cancellation.abort(Error('SCENARIO_CANCELLED'))
      else {
        active.get(role)?.abort(Error('ROLE_CANCELLED'))
        for (const item of steps)
          if (item.role === role && item.state === 'queued') item.state = 'cancelled'
      }
    } else if (role) {
      const paused = new Set(run.pausedRoles)
      if (action === 'pause') paused.add(role)
      else paused.delete(role)
      run.pausedRoles = [...paused]
    } else run.state = action === 'pause' ? 'paused' : 'running'
    notify()
  }
  async function perform(item: ScenarioItem, step: ScenarioStep): Promise<void> {
    item.state = 'running'
    item.startedAt = Date.now()
    const controller = new AbortController()
    active.set(item.role, controller)
    const signal = AbortSignal.any([stop, controller.signal])
    try {
      await captureStep(run, item)
      signal.throwIfAborted()
      const sources = (step.dependsOn ?? []).map((dep) => roles[byId.get(dep)!.role].identity)
      const data = await execute(
        job,
        client,
        bind(step, input, outputs),
        item,
        pins,
        signal,
        sources
      )
      outputs.set(item.id, data)
      item.state = 'done'
    } catch (error) {
      item.state = signal.aborted ? 'cancelled' : 'failed'
      item.reason = errorCode(signal.aborted ? signal.reason : error)
    } finally {
      item.endedAt = Date.now()
      await captureStep(run, item).catch(() => {})
      active.delete(item.role)
      notify()
    }
  }
  try {
    if (
      owner !== 'local' &&
      input.steps.some((step) =>
        step.commands?.some((c) => triggerNames.includes(c.name) || c.args?.pages)
      )
    ) {
      const capture = await confirm({ ...input, roles }, false, stop)
      stop.throwIfAborted()
      if (capture) await beginCapture(runId, { ...input, roles })
    }
    // One writer per role. Skip descendants of failed steps, but allow
    // independent branches to finish. Pauses apply between whole steps.
    while (active.size || steps.some((item) => item.state === 'queued')) {
      const changed = new Promise<void>((resolve) => {
        wake = resolve
      })
      let skipped = false
      for (const [i, item] of steps.entries()) {
        if (item.state !== 'queued') continue
        if (stop.aborted) {
          item.state = 'cancelled'
          item.reason = errorCode(stop.reason)
          continue
        }
        const step = input.steps[i]
        const dependencies = (step.dependsOn ?? []).map((id) => byId.get(id)!)
        if (dependencies.some((dep) => ['failed', 'skipped', 'cancelled'].includes(dep.state))) {
          item.state = 'skipped'
          item.reason = 'DEPENDENCY_FAILED'
          skipped = true
          continue
        }
        if (
          active.size >= 4 ||
          active.has(item.role) ||
          run.state === 'paused' ||
          run.pausedRoles.includes(item.role) ||
          !dependencies.every((dep) => dep.state === 'done')
        )
          continue
        void perform(item, step)
      }
      if (!skipped && (active.size || steps.some((item) => item.state === 'queued'))) await changed
    }
    run.state = stop.aborted
      ? 'cancelled'
      : steps.some((item) => item.state === 'failed')
        ? 'failed'
        : steps.every((item) => item.state === 'done')
          ? 'done'
          : 'cancelled'
  } catch (error) {
    run.state = 'cancelled'
    for (const item of steps) {
      if (item.state !== 'queued') continue
      item.state = 'cancelled'
      item.reason = errorCode(error)
    }
  } finally {
    stop.removeEventListener('abort', notify)
    if (owner !== 'local') endCapture(runId)
    run.endedAt = Date.now()
    delete job.control
  }
  return run
}

export function runLocalScenario(runId: string, input: Scenario): Promise<ScenarioRun> {
  return start(runId, input, 'local', 'Personae')
}

export async function scenarioCommand(
  name: string,
  args: Args,
  owner: string,
  client: string,
  disconnect?: AbortSignal
): Promise<unknown> {
  validateArgs(name, args)
  if (args.runId && name !== 'run_scenario') {
    prune()
    const job = jobs.get(String(args.runId))
    if (job?.owner !== owner) throw Error('RECEIPT_UNAVAILABLE')
    if (name === 'control_scenario')
      controlScenario(
        job.run.runId,
        args.action as ScenarioControl,
        args.role as string | undefined
      )
    return job.run
  }
  if (name === 'save_scenario') {
    const input = args.scenario as Scenario
    if (Object.values(input.roles).some((role) => !available(role.identity)))
      throw Error('UNKNOWN_IDENTITY')
    await confirm(input, true, disconnect)
    disconnect?.throwIfAborted()
    if (Object.values(input.roles).some((role) => !available(role.identity)))
      throw Error('UNKNOWN_IDENTITY')
    saveScenario(input)
    return { name: input.name }
  }
  if (args.scenario)
    return start(String(args.runId), args.scenario as Scenario, owner, client, disconnect)
  const saved = savedScenarios().filter((input) =>
    Object.values(input.roles).every((role) => available(role.identity))
  )
  if (!args.name)
    return saved.map(({ name, roles, steps }) => ({ name, roles, steps: steps.length }))
  const input = saved.find((s) => s.name === args.name)
  if (!input) throw Error('SCENARIO_NOT_FOUND')
  if (name === 'get_scenario') return input
  if (args.inputs) input.inputs = args.inputs as Record<string, string>
  if (args.roles) {
    const roles = args.roles as Scenario['roles']
    if (
      Object.keys(roles).length !== Object.keys(input.roles).length ||
      Object.keys(input.roles).some((role) => !Object.hasOwn(roles, role))
    )
      throw Error('ROLE_MISMATCH')
    input.roles = roles
  }
  return start(String(args.runId), input, owner, client, disconnect)
}
