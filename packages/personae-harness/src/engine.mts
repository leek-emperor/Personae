import { routeTab, tabInventory } from './tab-routing.mjs'
import { ToolResults } from './tool-results.mjs'
import { SkillRecorder } from './skill.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { BrowserSession, BrowserTab, PlanStep, Snapshot } from '../../personae-mcp/client.mjs'
import type {
  Action,
  Control,
  Decision,
  PriorTurn,
  Progress,
  RunOptions,
  RunResult,
  TaskContext,
  UsageMetrics
} from './contracts.mjs'
import { PageChanges, waitForChange } from './changes.mjs'
import {
  DEFAULT_MAX_CONTEXT_TOKENS,
  PromptCacheThread,
  estimateTextTokens
} from './context-window.mjs'
import type { Team } from './team.mjs'
import { systemPrompt } from './model.mjs'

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
  let view: Awaited<ReturnType<BrowserTab['observe']>> | undefined
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      view = await page.observe({}, { signal })
      break
    } catch (error) {
      signal.throwIfAborted()
      const transient =
        error instanceof Error &&
        /PAGE_LOADING|DOCUMENT_CHANGED|FRAME_NOT_FOUND|target navigated|execution context|cannot find context/i.test(
          ('code' in error && typeof error.code === 'string' ? error.code + ' ' : '') +
            error.message
        )
      if (!transient || attempt === 19) throw error
      await delay(250, undefined, { signal })
    }
  }
  if (!view) throw Error('PAGE_LOADING')
  if ('interrupted' in view) throw Error('DIALOG_OPEN')
  const url = new URL(view.url)
  if (!['http:', 'https:'].includes(url.protocol) || (origin && origin !== url.origin))
    throw Error('ORIGIN_CHANGED')
  return {
    reviewId: view.reviewId,
    url: view.url,
    title: view.title,
    text: view.text ?? '',
    elements: view.elements,
    snapshotId: view.snapshotId,
    truncated: view.truncated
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
  if (!quote) return false
  const corpus = [view.text ?? '', ...view.elements.map((el) => el.name)].map(normalize)
  if (corpus.some((value) => value.includes(quote))) return true
  const segments = quote
    .split(/(?:\.\.\.|…|[;；\n|])+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 4)
  return (
    segments.length >= 2 && segments.every((seg) => corpus.some((value) => value.includes(seg)))
  )
}

function priorTurns(turns?: PriorTurn[]): PriorTurn[] | undefined {
  if (!Array.isArray(turns) || !turns.length) return undefined
  const valid = new Set<RunResult['state']>(['done', 'blocked', 'budget', 'cancelled', 'timeout'])
  const items = turns
    .filter(
      (t) =>
        t &&
        typeof t.goal === 'string' &&
        t.goal.trim() &&
        typeof t.message === 'string' &&
        valid.has(t.state)
    )
    .slice(-8)
    .map((t) => ({
      goal: t.goal.trim().slice(0, 2000),
      state: t.state,
      message: t.message.trim().slice(0, 2000)
    }))
  return items.length ? items : undefined
}

export async function runEngine(
  session: BrowserSession,
  options: RunOptions,
  control: Control,
  team?: Team,
  agentId?: string
): Promise<RunResult> {
  let target = options.target
  let page = session.tab(target)
  const results = new ToolResults(options.toolResultDir)
  const conversation = priorTurns(options.conversation)
  const maxSteps = options.maxSteps ?? Number.POSITIVE_INFINITY
  const maxContextTokens = options.maxContextTokens ?? DEFAULT_MAX_CONTEXT_TOKENS
  const thread = new PromptCacheThread({
    systemPrompt: systemPrompt(!!team && !agentId),
    conversation,
    maxContextTokens
  })
  const usage: UsageMetrics = {
    contextTokens: thread.estimateTotalTokens(),
    maxContextTokens,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    cacheHitTokens: 0,
    cacheMissTokens: 0,
    compactions: 0,
    requests: 0
  }
  let changes = new PageChanges()
  let watching = agentId ? Promise.resolve() : changes.follow(page)
  let steps = 0
  let completedPlans = 0
  let recoveries = 0
  let recorder = options.recordSkill ? new SkillRecorder() : undefined
  let revision = -1
  let origin = options.origin
  let history: string[] = []
  let stepEvents: string[] = []
  let usePlanner = true
  const sent = new Set<string>()
  let beforeWrite: Snapshot | undefined
  let didNavigate = false
  let readOnlyDoneRetries = 0
  let goal: string | undefined
  const result = (state: RunResult['state'], message: string): RunResult => ({
    state,
    message,
    steps,
    revision,
    usage: { ...usage }
  })
  const report = (type: Progress['type'], detail?: string): void =>
    options.onProgress?.({ type, step: steps, revision, detail, usage: { ...usage } })
  const recover = (detail: string): void => {
    usePlanner = true
    recorder = undefined
    recoveries++
    history.push(detail)
    stepEvents.push(detail)
    report('recovery', detail)
  }
  try {
    while (steps < maxSteps) {
      const turn = await untilAborted(control.waitReady(), changes.signal)
      const signal = AbortSignal.any([turn.signal, changes.signal])
      if (revision !== turn.revision) {
        if (revision !== -1) {
          recorder = undefined
          stepEvents.push(`Goal updated by user: ${turn.goal}`)
        }
        if (turn.goal !== goal) beforeWrite = undefined
        goal = turn.goal
        revision = turn.revision
        history = []
        readOnlyDoneRetries = 0
        usePlanner = true
      }
      try {
        report('observe')
        signal.throwIfAborted()
        const pulse = changes.current
        const view = await observe(page, signal, origin)
        origin ??= new URL(view.url).origin
        const tabs = await session.listTabs({}, { signal })
        const current = tabs.find((tab) => tab.tabId === target || tab.targetId === target)
        if (!current) return result('blocked', 'TARGET_NOT_FOUND')
        if (current.url !== view.url) {
          recover('Page changed. Observe again.')
          continue
        }
        const currentChanges = changes.consume()
        const context: TaskContext = {
          ...(conversation ? { conversation } : {}),
          ...(thread.summary ? { compactedSummary: thread.summary } : {}),
          goal: turn.goal,
          currentTab: current.tabId,
          tabs: tabInventory(tabs),
          agentId,
          agents: agentId ? undefined : team?.list(),
          maxActions: options.maxActions,
          truncated: view.truncated,
          completedPlans,
          revision,
          recoveries,
          url: origin + new URL(view.url).pathname,
          text: view.text ?? '',
          elements: view.elements,
          history: history.slice(-8),
          changes: currentChanges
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
        const preview = await results.preview({
          url: context.url,
          text: context.text,
          elements: context.elements
        })
        const compaction = thread.appendObservation({
          step: steps,
          revision,
          goal: turn.goal,
          truncated: context.truncated,
          ...preview,
          currentTab: context.currentTab,
          tabs: context.tabs,
          agents: context.agents,
          changes: currentChanges,
          events: stepEvents,
          maxActions: options.maxActions,
          image: context.image
        })
        stepEvents = []
        usage.contextTokens = compaction.afterTokens
        if (compaction.compacted) {
          usage.compactions++
          report(
            'compact',
            `${Math.round(compaction.beforeTokens / 1000)}k → ${Math.max(1, Math.round(compaction.afterTokens / 1000))}k tokens`
          )
          context.compactedSummary = thread.summary
        }
        report('decision', `${new URL(view.url).pathname} · ${view.elements.length}`)
        signal.throwIfAborted()
        let decision: Decision
        if (model.decideMessages) {
          let outcome
          try {
            outcome = await untilAborted(
              model.decideMessages(thread.buildMessages(), signal),
              signal
            )
          } catch (err) {
            if (err instanceof Error && err.message === 'MODEL_CONTEXT_EXCEEDED') {
              const forced = thread.forceCompact()
              usage.compactions++
              usage.contextTokens = forced.afterTokens
              report(
                'compact',
                `${Math.round(forced.beforeTokens / 1000)}k → ${Math.max(1, Math.round(forced.afterTokens / 1000))}k tokens`
              )
              outcome = await untilAborted(
                model.decideMessages(thread.buildMessages(), signal),
                signal
              )
            } else {
              throw err
            }
          }
          const estimatedPrompt = thread.estimateTotalTokens()
          thread.appendAssistantDecision(outcome.rawContent)
          thread.recordProviderUsage(outcome.promptTokens)
          const pTok = outcome.promptTokens ?? estimatedPrompt
          const cTok =
            outcome.completionTokens ?? Math.max(1, estimateTextTokens(outcome.rawContent))
          const hitTok = Math.min(pTok, Math.max(0, outcome.cacheHitTokens ?? 0))
          const missTok = Math.max(0, outcome.cacheMissTokens ?? pTok - hitTok)
          usage.requests++
          usage.promptTokens += pTok
          usage.completionTokens += cTok
          usage.totalTokens = usage.promptTokens + usage.completionTokens
          usage.cacheHitTokens += hitTok
          usage.cacheMissTokens += missTok
          usage.contextTokens = pTok + cTok
          report('decision', `${new URL(view.url).pathname} · ${view.elements.length}`)
          decision = outcome.decision
        } else {
          const estimatedPrompt = thread.estimateTotalTokens()
          decision = await untilAborted(
            model.decide(structuredClone({ ...context, ...preview }), signal),
            signal
          )
          const serialized = JSON.stringify(decision)
          thread.appendAssistantDecision(serialized)
          const cTok = Math.max(1, estimateTextTokens(serialized))
          usage.requests++
          usage.promptTokens += estimatedPrompt
          usage.completionTokens += cTok
          usage.totalTokens = usage.promptTokens + usage.completionTokens
          usage.cacheMissTokens += estimatedPrompt
          usage.contextTokens = thread.estimateTotalTokens()
        }
        signal.throwIfAborted()
        if (
          decision.type === 'spawn_agent' ||
          decision.type === 'message_agent' ||
          decision.type === 'interrupt_agent' ||
          decision.type === 'agent_status' ||
          decision.type === 'wait_agent'
        ) {
          if (!team || agentId) return result('blocked', 'DELEGATION_UNAVAILABLE')
          try {
            const status = await untilAborted(team.command(decision, tabs), signal)
            const note = decision.type + ' ' + status.map((s) => s.id + ' ' + s.state).join(', ')
            history.push(note)
            stepEvents.push(note)
            report('wait', note)
          } catch (error) {
            signal.throwIfAborted()
            recover(error instanceof Error ? error.message : 'AGENT_ERROR')
          }
          continue
        }
        if (decision.type === 'read') {
          results.readNext()
          continue
        }
        if (decision.type === 'ask') {
          if (!options.ask) return result('blocked', decision.question)
          const answer = await untilAborted(
            options.ask(decision.question, structuredClone(context), signal),
            signal
          )
          signal.throwIfAborted()
          const cleanAnswer = answer?.trim()
          if (!cleanAnswer) return result('blocked', decision.question)
          const note = `Clarification: ${JSON.stringify(decision.question.slice(0, 240))} -> User answered: ${JSON.stringify(cleanAnswer.slice(0, 400))}`
          history.push(note)
          stepEvents.push(note)
          usePlanner = true
          continue
        }
        if (decision.type === 'wait') {
          report('wait')
          await waitForChange(pulse, signal, 2000)
          const waitNote = pulse.aborted ? 'Page updated' : 'No change after waiting'
          history.push(waitNote)
          stepEvents.push(waitNote)
          continue
        }
        if (decision.type === 'done') {
          if (
            !agentId &&
            team &&
            (context.agents?.some((a) => a.state === 'running') || team.busy())
          ) {
            await untilAborted(team.settle(), signal)
            stepEvents.push('Review worker results before finishing.')
            continue
          }
          const latest = await observe(page, signal, origin)
          signal.throwIfAborted()
          const hasPageContent = Boolean(latest.text?.trim() || latest.elements.length)
          const verifiedQuote =
            typeof decision.evidence === 'string' &&
            supports(latest, decision.evidence) &&
            (!beforeWrite || !supports(beforeWrite, decision.evidence))
          if (
            verifiedQuote ||
            (!beforeWrite &&
              hasPageContent &&
              Boolean(decision.result?.trim()) &&
              readOnlyDoneRetries >= 1)
          )
            return {
              ...result('done', decision.result),
              ...(beforeWrite && recorder ? { skill: recorder.finish(decision.evidence) } : {}),
              verification: beforeWrite || didNavigate ? 'changed' : 'observed'
            }
          if (!beforeWrite) readOnlyDoneRetries++
          recover('Missing evidence. Quote newly visible page text or ask the user to verify.')
          continue
        }
        if (decision.type !== 'plan') throw Error('INVALID_DECISION')
        if (
          team?.claimed(current.tabId, agentId) &&
          !decision.actions.every((a) => a.name === 'switch_tab' || a.name === 'navigate')
        )
          return result('blocked', 'TAB_IN_USE')
        const destination = decision.actions.find(
          (a) => a.name === 'navigate' || a.name === 'switch_tab'
        )
        if (destination) {
          if (decision.actions.length !== 1) throw Error('INVALID_DECISION')
          const route = routeTab(destination, tabs, current.tabId, origin)
          if (
            route.kind !== 'open' &&
            team?.claimed(route.kind === 'switch' ? route.tab.tabId : current.tabId, agentId)
          )
            return result('blocked', 'TAB_IN_USE')
          const action: Action =
            route.kind === 'switch' ? { name: 'switch_tab', target: route.tab.tabId } : destination
          const approved =
            options.approve &&
            (await untilAborted(
              options.approve([structuredClone(action)], structuredClone(context), signal),
              signal
            ))
          signal.throwIfAborted()
          if (!approved) return result('blocked', 'APPROVAL_REQUIRED')
          // Approval can outlive either page. Never substitute a different tab after it.
          const live = await session.listTabs({}, { signal })
          if (live.find((tab) => tab.tabId === current.tabId)?.url !== view.url)
            return result('blocked', 'TARGET_NOT_FOUND')
          const confirmed = routeTab(action, live, current.tabId, origin)
          if (confirmed.kind === 'switch' && team?.claimed(confirmed.tab.tabId, agentId))
            return result('blocked', 'TAB_IN_USE')
          if (
            route.kind !== confirmed.kind ||
            (route.kind === 'switch' &&
              confirmed.kind === 'switch' &&
              route.tab.url !== confirmed.tab.url)
          )
            return result('blocked', 'TARGET_NOT_FOUND')
          signal.throwIfAborted()
          let landed: URL
          if (route.kind === 'navigate') {
            const navKey = createHash('sha256')
              .update(JSON.stringify(['navigate', target, context.url, route.url.href]))
              .digest('hex')
            if (sent.has(navKey)) return result('blocked', 'REPEATED_ACTION')
            report('action', 'navigate ' + route.url.origin + route.url.pathname)
            const navOut = await page.navigate({ url: route.url.href }, { signal })
            if (typeof navOut === 'object' && navOut && 'interrupted' in navOut)
              return result('blocked', 'DIALOG_OPEN')
            landed =
              typeof navOut === 'string' && URL.canParse(navOut) ? new URL(navOut) : route.url
            sent.add(navKey)
            didNavigate = true
          } else {
            const url = route.kind === 'switch' ? new URL(route.tab.url) : route.url
            report(
              'action',
              (route.kind === 'switch' ? 'switch_tab ' : 'create_tab ') + url.origin + url.pathname
            )
            const next =
              route.kind === 'switch'
                ? await session.activateTab({ target: route.tab.tabId }, { signal })
                : await session.createTab({ url: url.href }, { signal })
            signal.throwIfAborted()
            if (
              !next ||
              !URL.canParse(next.url) ||
              (route.kind === 'switch' &&
                (next.tabId !== route.tab.tabId || next.url !== route.tab.url))
            )
              return result('blocked', 'TARGET_NOT_FOUND')
            landed = new URL(next.url)
            if (!['http:', 'https:'].includes(landed.protocol))
              return result('blocked', 'ORIGIN_CHANGED')
            target = next.tabId
            page = session.tab(target)
            changes.stop()
            await watching
            changes = new PageChanges()
            watching = agentId ? Promise.resolve() : changes.follow(page)
          }
          if (!['http:', 'https:'].includes(landed.protocol))
            return result('blocked', 'ORIGIN_CHANGED')
          origin = landed.origin
          options.onTarget?.(target, origin)
          recorder = undefined
          beforeWrite = undefined
          readOnlyDoneRetries = 0
          completedPlans++
          const navNote = `Now on ${target} at ${landed.origin}${landed.pathname}. Use fresh refs.`
          history.push(navNote)
          stepEvents.push(navNote)
          if (route.kind === 'navigate') await waitForChange(pulse, signal, 120)
          continue
        }
        const commands = compile(decision.actions, view, options.maxActions)
        // Compare the actual URL locally, including query and fragment. Never
        // send them to the model. Ignore ticking text only for deduplication.
        const keys = decision.actions.flatMap((action) => {
          if (
            action.name === 'scroll' ||
            action.name === 'navigate' ||
            action.name === 'switch_tab'
          )
            return []
          const el = view.elements.find((el) => el.ref === action.ref)!
          return [
            createHash('sha256')
              .update(
                JSON.stringify([
                  current.tabId,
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
        if (keys.length) {
          beforeWrite = view
          readOnlyDoneRetries = 0
        }
        const actNote = 'Dispatched ' + names + '. Verify the effect before repeating.'
        history.push(actNote)
        stepEvents.push(actNote)
        await waitForChange(pulse, signal, 100)
      } catch (error) {
        if (turn.signal.aborted) continue
        if (error instanceof Error) {
          const code = 'code' in error ? error.code : error.message
          if (code === 'TAB_LIMIT' || code === 'TARGET_NOT_FOUND' || code === 'AMBIGUOUS_TAB')
            return result('blocked', code)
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
