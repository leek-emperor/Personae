import { createHash, randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'
import { planLimits, triggerNames } from '../../packages/personae-mcp/catalog.mjs'
import { world, type PageWorld } from './page-context'
import { arm } from './page-watch'
import { collect } from './collect'
import { expandQuery } from './saved-query'

type Args = Record<string, unknown>
type Step = {
  name: string
  args?: Args
  expect?: Record<string, { selector: string }>
  as?: string
  when?: string
}
type Receipt = {
  runId: string
  state: 'running' | 'done' | 'partial' | 'stopped' | 'unknown'
  step: number
  outcome?: string
  reason?: string
  unverified?: number[]
}
type Execute = (name: string, args: Args, guard: () => void, ctx: PageWorld) => Promise<unknown>

// No page data, arguments or URLs in the replay fence. Clients supply a run ID
// before submitting writes so an interrupted request can be reconciled.
const records = new Map<
  string,
  { owner: string; expires: number; receipt: Receipt; fingerprint: string }
>()
function lookup(
  owner: string,
  identity: string,
  runId: string,
  fingerprint?: string
): Receipt | undefined {
  const now = Date.now()
  for (const [key, row] of records) {
    if (row.expires >= now) break
    records.delete(key)
  }
  const row = records.get(JSON.stringify([identity, runId]))
  if (row && (row.owner !== owner || (fingerprint && row.fingerprint !== fingerprint)))
    throw Error('RUN_ID_CONFLICT')
  return row?.receipt
}
export function planReceipt(owner: string, identity: string, runId: string): Receipt {
  const receipt = lookup(owner, identity, runId)
  if (!receipt) throw Error('RECEIPT_UNAVAILABLE: inspect the page before retrying')
  return { ...receipt }
}

function selectors(steps: Step[]): string[] {
  const css = new Set<string>()
  for (const { args = {}, expect } of steps) {
    const pages = args.pages as Args | undefined
    for (const field of [
      args.selector,
      args.rows,
      args.version,
      args.total,
      pages?.cursor,
      pages?.end,
      pages?.next,
      ...Object.values(expect ?? {}).map((item) => item.selector)
    ])
      if (typeof field === 'string') css.add(field)
    if (typeof args.ref === 'string' && !/^@?e\d+$/.test(args.ref)) css.add(args.ref)
  }
  return [...css]
}

export async function runPlan(
  wc: WebContents,
  input: Args,
  owner: string,
  guard: () => void,
  signal: AbortSignal,
  execute: Execute
): Promise<unknown> {
  const identity = String(input.identity)
  const runId = String(input.runId ?? randomUUID())
  const fingerprint = input.runId
    ? createHash('sha256').update(JSON.stringify(input)).digest('base64url')
    : ''
  const prior = lookup(owner, identity, runId, fingerprint)
  if (prior) return { ...prior, replayed: true, data: {} }
  const track =
    input.runId ||
    (input.commands as Step[] | undefined)?.some(
      (step) => triggerNames.includes(step.name) || step.args?.pages
    )
  if (track && records.size >= 4096) throw Error('RECEIPT_CAPACITY')
  const receipt: Receipt = { runId, state: 'running', step: 0 }
  if (track)
    records.set(JSON.stringify([identity, runId]), {
      owner,
      fingerprint,
      expires: Date.now() + 900000,
      receipt
    })
  const data: Args = Object.create(null)
  const deadline = AbortSignal.timeout(Number(input.timeoutMs ?? planLimits.timeoutMs))
  const stop = AbortSignal.any([signal, deadline])
  const check = (): void => {
    stop.throwIfAborted()
    guard()
    if (wc.isDestroyed()) throw Error('TARGET_CLOSED')
  }
  let bytes = 0
  function project(key: string, value: unknown): void {
    bytes += Buffer.byteLength(JSON.stringify(value))
    if (bytes > 65536 || (typeof value === 'string' && value.length >= 50000))
      throw Error('OUTPUT_LIMIT')
    data[key] = value
  }
  let pending = false
  let cancel!: () => void
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(stop.reason)
    stop.addEventListener('abort', cancel, { once: true })
  })
  async function run(): Promise<void> {
    check()
    const frame = input.frame as string | undefined
    const pinned = await world(wc, frame)
    check()
    const plan = input.templateId ? expandQuery(wc, input) : input
    const steps = plan.commands as Step[]
    const css = selectors(steps)
    // Parse every selector, including dormant branches, before the first click.
    if (
      css.length &&
      (steps.length > 1 || steps[0].name !== 'collect' || steps[0].args?.pages) &&
      !(await pinned.evaluate(
        '(()=>{try{const el=document.createElement("div");for(const s of ' +
          JSON.stringify(css) +
          ')el.querySelector(s);return true}catch{return false}})()'
      ))
    )
      throw Error('INVALID_SELECTOR')
    const context = async (): Promise<PageWorld> => {
      check()
      const current = await world(wc, frame)
      check()
      if (!pinned.sameDocument(current)) throw Error('DOCUMENT_CHANGED')
      return current
    }
    const perform = async (name: string, args: Args): Promise<unknown> => {
      const ctx = await context()
      check()
      if (triggerNames.includes(name)) pending = true
      return execute(name, { ...args, frame }, check, ctx)
    }
    for (let i = 0; i < steps.length; i++) {
      check()
      const step = steps[i]
      const args = step.args ?? {}
      receipt.step = i + 1
      if (step.name === 'collect') {
        const result = await collect(args, {
          signal: stop,
          guard: check,
          operate: perform,
          evaluate: async (expression) => {
            const ctx = await context()
            check()
            return ctx.evaluate(expression)
          }
        })
        check()
        project(step.as!, result)
        if (!result.complete) {
          if (pending) (receipt.unverified ??= []).push(receipt.step)
          receipt.reason = result.reason
          receipt.state = 'partial'
          return
        }
        pending = false
        continue
      }
      if (step.name === 'get_text' && steps[i + 1]?.name === 'get_text') {
        const reads: Step[] = []
        while (steps[i + reads.length]?.name === 'get_text' && reads.length < 32)
          reads.push(steps[i + reads.length])
        const ctx = await context()
        check()
        const result = (await ctx.run('read_many', {
          refs: reads.map((read) => read.args ?? {})
        })) as { values: string[]; error?: string }
        check()
        for (const value of result.values) {
          receipt.step = i + 1
          project(steps[i++].as!, value)
        }
        if (result.error) {
          receipt.step = i + 1
          throw Error(result.error)
        }
        i--
        continue
      }
      const reads: { when: string; ref: string; as: string }[] = []
      if (step.expect) {
        delete receipt.outcome
        while (steps[i + 1]?.when) {
          const read = steps[++i]
          reads.push({ when: read.when!, ref: String(read.args?.ref), as: read.as! })
        }
      }
      const watch = step.expect ? await arm(wc, frame, step.expect, check, stop) : undefined
      try {
        const value = await perform(
          step.name,
          watch ? { ...args, watch: { id: watch.id, reads } } : args
        )
        check()
        if (watch) {
          const result = await watch.confirm()
          check()
          receipt.outcome = result.outcome
          for (const [key, text] of Object.entries(result.data)) project(key, text)
        } else if (step.as) project(step.as, value)
        else if (pending) (receipt.unverified ??= []).push(receipt.step)
        pending = false
        receipt.step = i + 1
      } finally {
        await watch?.dispose()
      }
    }
    await context()
    check()
    receipt.state = 'done'
  }
  try {
    await Promise.race([run(), cancelled])
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const reason = deadline.aborted
      ? 'PLAN_TIMEOUT'
      : (message.match(/^[A-Z][A-Z_0-9]+(?=:|$)/)?.[0] ?? 'PLAN_FAILED')
    receipt.state =
      pending && reason !== 'EXPECT_ALREADY_MATCHED'
        ? 'unknown'
        : reason === 'OUTPUT_LIMIT'
          ? 'partial'
          : 'stopped'
    receipt.reason = reason
  } finally {
    stop.removeEventListener('abort', cancel)
  }
  return { ...receipt, data }
}
