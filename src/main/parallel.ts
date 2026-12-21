import { createHash, randomUUID } from 'node:crypto'
import { parallelLimits, validateArgs } from '../../packages/personae-mcp/catalog.mjs'
import type {
  Parallel,
  ParallelItem,
  ParallelResult,
  PlanResult
} from '../../packages/personae-mcp/client.mjs'
import { identityManager } from './identity'
import { pageCommand } from './page-actions'
import { withSession, isAgentEnabled } from './sessions'
import { planReceipt } from './browser-plan'
import { isRecording } from './recorder'
import { prepareQuery } from './saved-query'

type Args = Record<string, unknown>
type Job = {
  owner: string
  fingerprint: string
  receipt: ParallelResult
  cancel?: (ids?: string[]) => void
  expires: number
}

// Retain only bounded status metadata. Page output belongs exclusively to the
// initial caller, including when a duplicate arrives during execution.
const jobs = new Map<string, Job>()
const retentionMs = 15 * 60_000

function reason(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  return message.match(/^[A-Z][A-Z_0-9]{0,63}(?=:|$)/)?.[0] ?? 'PLAN_FAILED'
}

function available(id: string): boolean {
  return identityManager.hasIdentity(id) && isAgentEnabled(id)
}

// Resolve all targets before workers start. Never activate or thaw queued tabs.
function prepare(
  input: Parallel,
  owner: string,
  clientName: string
): {
  items: ParallelItem[]
  execute: (item: ParallelItem, signal: AbortSignal) => Promise<PlanResult>
} {
  const source = input.identities[0]
  if (input.templateId && !available(source)) throw Error('UNKNOWN_IDENTITY')
  const query = input.templateId ? prepareQuery(source, input.templateId, input.params) : undefined
  const commands = query?.commands ?? input.commands
  const targets = new Map(Object.entries(input.targets ?? {}))
  const pins = new Map<string, ReturnType<typeof identityManager.pinTab>>()
  const items = input.identities.map((identity): ParallelItem => {
    try {
      if (!available(identity)) throw Error('UNKNOWN_IDENTITY')
      const pin = identityManager.pinTab(identity, targets.get(identity))
      pins.set(identity, pin)
      return { identity, target: pin.target, state: 'queued' }
    } catch (error) {
      return { identity, state: 'stopped', reason: reason(error) }
    }
  })
  async function execute(item: ParallelItem, stop: AbortSignal): Promise<PlanResult> {
    const { identity, target } = item
    const pin = pins.get(identity)
    if (!pin || !target) throw Error('TARGET_REQUIRED')
    pin.check(true)
    if (input.runId) item.runId = randomUUID()
    const args = {
      identity,
      target,
      commands,
      mode: 'plan',
      ...(item.runId ? { runId: item.runId } : {}),
      ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {})
    }
    return (await withSession(
      'act',
      args,
      owner,
      clientName,
      async (guard, lease) => {
        const signal = lease ? AbortSignal.any([stop, lease]) : stop
        pin.check(true)
        const page = identityManager.page(identity, target)
        const check = (): void => {
          signal.throwIfAborted()
          guard()
          pin.check()
          if (query && (!available(source) || new URL(page.getURL()).origin !== query.origin))
            throw Error('QUERY_ORIGIN_CHANGED')
        }
        check()
        if (isRecording(identity)) throw Error('RECORDING_ACTIVE')
        return pageCommand('act', args, check, signal, owner)
      },
      stop,
      true
    )) as PlanResult
  }
  return { items, execute }
}

function progress(job: Job): ParallelResult {
  const results = job.receipt.results.map((item) => {
    if (item.state !== 'running' || !item.runId) return item
    try {
      return { ...item, ...planReceipt(job.owner, item.identity, item.runId) }
    } catch {
      // The worker may still be acquiring the lease.
      return item
    }
  })
  return { ...job.receipt, results }
}

export async function parallelCommand(
  name: string,
  args: Args,
  owner: string,
  clientName: string,
  disconnect?: AbortSignal
): Promise<ParallelResult> {
  validateArgs(name, args)
  disconnect?.throwIfAborted()
  const now = Date.now()
  for (const [key, job] of jobs) if (job.expires <= now) jobs.delete(key)
  const runId = String(args.runId ?? randomUUID())
  const prior = jobs.get(runId)
  if (name !== 'parallel') {
    if (prior?.owner !== owner) throw Error('RECEIPT_UNAVAILABLE')
    if (name === 'parallel_cancel') prior.cancel?.(args.identities as string[] | undefined)
    return progress(prior)
  }
  const input = args as Parallel
  const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('base64url')
  if (prior) {
    if (prior.owner !== owner || prior.fingerprint !== fingerprint) throw Error('RUN_ID_CONFLICT')
    return { ...progress(prior), replayed: true }
  }
  if (input.runId && jobs.size >= 512) throw Error('RECEIPT_CAPACITY')
  const { items, execute } = prepare(input, owner, clientName)
  const receipt: ParallelResult = {
    runId,
    state: 'running',
    total: items.length,
    completed: 0,
    results: items
  }
  const cancel = new AbortController()
  const active = new Map<string, AbortController>()
  function interrupt(ids?: string[]): void {
    if (ids?.some((id) => !input.identities.includes(id))) throw Error('UNKNOWN_IDENTITY')
    const reason = Error('PARALLEL_CANCELLED')
    if (!ids) cancel.abort(reason)
    for (const item of items) {
      if (ids && !ids.includes(item.identity)) continue
      if (item.state === 'queued') {
        item.state = 'cancelled'
        receipt.completed++
      } else active.get(item.identity)?.abort(reason)
    }
  }
  const job: Job = { owner, fingerprint, receipt, cancel: interrupt, expires: Infinity }
  if (input.runId) jobs.set(runId, job)
  const stop = disconnect ? AbortSignal.any([disconnect, cancel.signal]) : cancel.signal
  const output = new Map<string, Args>()
  let next = 0
  let halted = false
  const stopOnFailure = input.onError === 'stop'
  // A preflight failure is already known, even if it occurs late in the list.
  for (const item of items) {
    if (item.state === 'stopped') {
      receipt.completed++
      if (stopOnFailure) halted = true
    }
  }
  async function worker(): Promise<void> {
    while (!halted && !stop.aborted && next < items.length) {
      const item = items[next++]
      if (item.state !== 'queued') continue
      item.state = 'running'
      const controller = new AbortController()
      active.set(item.identity, controller)
      const signal = AbortSignal.any([stop, controller.signal])
      try {
        const { data, state, ...metadata } = await execute(item, signal)
        item.state = state
        Object.assign(item, metadata)
        if (!signal.aborted && available(item.identity)) output.set(item.identity, data)
      } catch (error) {
        item.reason = reason(error)
        item.state = item.reason === 'SESSION_INTERRUPTED' ? 'unknown' : 'stopped'
      }
      active.delete(item.identity)
      if (signal.aborted && item.state === 'stopped') item.state = 'cancelled'
      receipt.completed++
      if (stopOnFailure && !signal.aborted && item.state !== 'done') halted = true
    }
  }
  try {
    const concurrency = Math.min(
      items.length,
      input.concurrency ?? parallelLimits.defaultConcurrency
    )
    await Promise.all(Array.from({ length: concurrency }, worker))
    for (const item of items) {
      if (item.state === 'done' && !available(item.identity)) {
        item.state = 'stopped'
        item.reason = 'IDENTITY_UNAVAILABLE'
      }
      if (item.state === 'queued') {
        item.state = stop.aborted ? 'cancelled' : 'skipped'
        receipt.completed++
      }
    }
    receipt.state =
      stop.aborted || items.every((i) => i.state === 'cancelled')
        ? 'cancelled'
        : halted
          ? 'stopped'
          : items.every((i) => i.state === 'done')
            ? 'done'
            : 'partial'
    return {
      ...receipt,
      results: items.map((item) => {
        const data = output.get(item.identity)
        return data && available(item.identity) ? { ...item, data } : item
      })
    }
  } finally {
    job.expires = Date.now() + retentionMs
    delete job.cancel
  }
}
