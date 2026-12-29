import { SkillRecorder } from './skill.mjs'
import { createHash, randomUUID } from 'node:crypto'
import type { BrowserSession, BrowserTab, PlanStep, Snapshot } from '../../personae-mcp/client.mjs'
import type { Action, Control, Progress, RunOptions, RunResult, TaskContext } from './contracts.mjs'
import { PageChanges, waitForChange } from './changes.mjs'

// A remote model or an approval UI may ignore AbortSignal. Never wait for a
// stale reply before accepting a corrected goal, and never execute that reply.
async function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort!: () => void
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
  try {
    return await Promise.race([promise, stopped])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

async function observe(
  page: BrowserTab,
  signal: AbortSignal,
  origin?: string
): Promise<Snapshot & { reviewId?: string }> {
  const view = await page.observe({}, { signal })
  if ('interrupted' in view) throw Error('DIALOG_OPEN')
  const url = new URL(view.url)
  if (!['http:', 'https:'].includes(url.protocol) || (origin && origin !== url.origin))
    throw Error('ORIGIN_CHANGED')
  return {
    reviewId: view.reviewId,
    url: view.url,
    title: view.title,
    text: view.text ?? '',
    elements: view.elements.slice(0, 120),
    snapshotId: view.snapshotId,
    truncated: view.truncated || view.elements.length > 120
  }
}

// Rebuild commands rather than forwarding arbitrary model-supplied SDK arguments.
function compile(actions: Action[], view: Snapshot, maxActions: number): PlanStep[] {
  if (!Array.isArray(actions) || !actions.length || actions.length > maxActions)
    throw Error('INVALID_DECISION')
  const targets = new Set<string>()
  return actions.map((action): PlanStep => {
    switch (action?.name) {
      case 'fill':
      case 'click': {
        const element = view.elements.find((el) => el.ref === action.ref && !el.disabled)
        if (!element || !/^@e\d+$/.test(action.ref)) throw Error('UNKNOWN_REF')
        if (element.role === 'password' || element.role === 'file')
          throw Error('USER_INPUT_REQUIRED')
        const args = { ref: element.ref, snapshotId: view.snapshotId }
        if (targets.has(action.ref)) throw Error('REPEATED_ACTION')
        targets.add(action.ref)
        if (action.name === 'click') {
          if (action !== actions.at(-1)) throw Error('INVALID_DECISION')
          return { name: 'click', args }
        }
        if (typeof action.text !== 'string') throw Error('INVALID_DECISION')
        return { name: 'fill', args: { ...args, text: action.text } }
      }
      case 'scroll':
        if (!Number.isSafeInteger(action.y) || Math.abs(action.y) > 5000)
          throw Error('INVALID_DECISION')
        return { name: 'scroll', args: { y: action.y } }
      default:
        throw Error('INVALID_DECISION')
    }
  })
}

function supports(view: Snapshot, evidence: string): boolean {
  const normalize = (s: string): string => s.replace(/\s+/g, ' ').trim()
  const quote = normalize(evidence)
  return (
    !!quote &&
    [view.text ?? '', ...view.elements.map((el) => el.name)].some((value) =>
      normalize(value).includes(quote)
    )
  )
}

export async function runEngine(
  session: BrowserSession,
  options: RunOptions,
  control: Control
): Promise<RunResult> {
  const page = session.tab(options.target)
  const changes = new PageChanges()
  const watching = changes.follow(page)
  let steps = 0
  let completedPlans = 0
  let recoveries = 0
  let recorder = options.recordSkill ? new SkillRecorder() : undefined
  let revision = -1
  let origin = options.origin
  let history: string[] = []
  let usePlanner = true
  const sent = new Set<string>()
  let beforeWrite: Snapshot | undefined
  let goal: string | undefined
  const result = (state: RunResult['state'], message: string): RunResult => ({
    state,
    message,
    steps,
    revision
  })
  const report = (type: Progress['type'], detail?: string): void =>
    options.onProgress?.({ type, step: steps, revision, detail })
  const recover = (detail: string): void => {
    usePlanner = true
    recorder = undefined
    recoveries++
    history.push(detail)
    report('recovery', detail)
  }
  try {
    while (steps < options.maxSteps) {
      const turn = await untilAborted(control.waitReady(), changes.signal)
      const signal = AbortSignal.any([turn.signal, changes.signal])
      if (revision !== turn.revision) {
        if (revision !== -1) recorder = undefined
        if (turn.goal !== goal) beforeWrite = undefined
        goal = turn.goal
        revision = turn.revision
        history = []
        usePlanner = true
      }
      try {
        report('observe')
        signal.throwIfAborted()
        const pulse = changes.current
        const view = await observe(page, signal, origin)
        origin ??= new URL(view.url).origin
        const context: TaskContext = {
          goal: turn.goal,
          maxActions: options.maxActions,
          truncated: view.truncated,
          completedPlans,
          revision,
          recoveries,
          url: origin + new URL(view.url).pathname,
          text: view.text ?? '',
          elements: view.elements,
          history: history.slice(-5),
          changes: changes.consume()
        }
        if (options.visual) {
          const frame = await page.screenshot({}, { signal })
          if (!('base64' in frame)) return result('blocked', 'CAPTURE_INTERRUPTED')
          if (new URL(await page.getUrl({}, { signal })).origin !== origin)
            return result('blocked', 'ORIGIN_CHANGED')
          context.image = frame
        }
        const model = usePlanner && options.planner ? options.planner : options.model
        usePlanner = false
        signal.throwIfAborted()
        ++steps
        report('decision')
        signal.throwIfAborted()
        const decision = await untilAborted(model.decide(structuredClone(context), signal), signal)
        signal.throwIfAborted()
        if (decision.type === 'ask') return result('blocked', decision.question)
        if (decision.type === 'wait') {
          report('wait')
          await waitForChange(pulse, signal, 2000)
          history.push(pulse.aborted ? 'Page updated' : 'No change after waiting')
          continue
        }
        if (decision.type === 'done') {
          const latest = await observe(page, signal, origin)
          signal.throwIfAborted()
          if (
            typeof decision.evidence === 'string' &&
            supports(latest, decision.evidence) &&
            (!beforeWrite || !supports(beforeWrite, decision.evidence))
          )
            return {
              ...result('done', decision.result),
              ...(beforeWrite && recorder ? { skill: recorder.finish(decision.evidence) } : {}),
              verification: beforeWrite ? 'changed' : 'observed'
            }
          recover('Missing evidence. Quote newly visible page text or ask the user to verify.')
          continue
        }
        if (decision.type !== 'plan') throw Error('INVALID_DECISION')
        const commands = compile(decision.actions, view, options.maxActions)
        // Compare the actual URL locally, including query and fragment. Never
        // send them to the model. Ignore ticking text only for deduplication.
        const keys = decision.actions.flatMap((action) => {
          if (action.name === 'scroll') return []
          const el = view.elements.find((el) => el.ref === action.ref)!
          return [
            createHash('sha256')
              .update(
                JSON.stringify([
                  context.url,
                  action.name,
                  el.role,
                  el.name,
                  !el.name ||
                  view.elements.some(
                    (other) =>
                      other.ref !== el.ref && other.role === el.role && other.name === el.name
                  )
                    ? el.ref
                    : undefined,
                  action.name === 'fill' ? action.text : undefined
                ])
              )
              .digest('hex')
          ]
        })
        if (keys.some((key) => sent.has(key))) return result('blocked', 'REPEATED_ACTION')
        const approved =
          options.approve &&
          (await untilAborted(
            options.approve(structuredClone(decision.actions), structuredClone(context), signal),
            signal
          ))
        signal.throwIfAborted()
        if (!approved) return result('blocked', 'APPROVAL_REQUIRED')
        const latest = await observe(page, signal, origin)
        if (
          latest.reviewId !== view.reviewId ||
          latest.url !== view.url ||
          latest.title !== view.title ||
          latest.text !== view.text ||
          JSON.stringify(latest.elements) !== JSON.stringify(view.elements)
        ) {
          recover('Page changed. Reconsider the current controls.')
          continue
        }
        const names = commands
          .map((c) =>
            c.name === 'click' || c.name === 'fill' ? c.name + ' ' + c.args.ref : c.name
          )
          .join(', ')
        report('action', names)
        signal.throwIfAborted()
        const runId = randomUUID()
        const receipt = await page
          .plan({ runId, commands }, { signal })
          .catch(() =>
            session.receipt(runId, { signal: AbortSignal.timeout(1500) }).catch(() => undefined)
          )
        // Resolution failed before the first trigger. Other unknown outcomes
        // may already have changed the page and must not be retried.
        if (receipt?.step === 1 && receipt.reason === 'STALE_SNAPSHOT') {
          recover('Old element reference. Observe the page again.')
          continue
        }
        if (!receipt || receipt.state === 'running' || receipt.state === 'unknown')
          return result('blocked', 'ACTION_OUTCOME_UNKNOWN')
        const navigated =
          receipt.state === 'stopped' &&
          receipt.reason === 'DOCUMENT_CHANGED' &&
          receipt.step === commands.length &&
          receipt.unverified?.includes(receipt.step)
        if (receipt.state !== 'done' && !navigated)
          return result('blocked', receipt.reason ?? receipt.state)
        completedPlans++
        recorder?.record(decision.actions, context)
        for (const key of keys) sent.add(key)
        if (keys.length) beforeWrite = view
        history.push('Dispatched ' + names + '. Verify the effect before repeating.')
        await waitForChange(pulse, signal, 100)
      } catch (error) {
        if (turn.signal.aborted) continue
        if (error instanceof Error) {
          if (['INVALID_DECISION', 'UNKNOWN_REF'].includes(error.message)) {
            recover(error.message)
            continue
          }
          if (
            ['USER_INPUT_REQUIRED', 'ORIGIN_CHANGED', 'DIALOG_OPEN', 'REPEATED_ACTION'].includes(
              error.message
            )
          )
            return result('blocked', error.message)
        }
        throw error
      }
    }
    return result('budget', 'STEP_LIMIT')
  } finally {
    changes.stop()
    await watching
  }
}
