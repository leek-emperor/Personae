import type { ChatMessage, PriorTurn, TabInfo } from './contracts.mjs'

export const DEFAULT_MAX_CONTEXT_TOKENS = 200_000
const DEFAULT_RESERVE_TOKENS = 8_000
const DEFAULT_KEEP_RECENT_PAIRS = 3

/**
 * Estimate token count for UTF-8 / CJK / JSON payloads without external tokenizer binaries.
 * Calibrated conservatively so compaction triggers safely before hitting hard provider limits.
 */
export function estimateTextTokens(text: string): number {
  if (!text) return 0
  let ascii = 0
  let nonAscii = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) < 128) ascii++
    else nonAscii++
  }
  return Math.ceil(ascii * 0.3 + nonAscii * 0.9)
}

export function estimateMessageTokens(msg: ChatMessage): number {
  let total = 4
  if (typeof msg.content === 'string') {
    total += estimateTextTokens(msg.content)
  } else {
    for (const part of msg.content) {
      if (part.type === 'text') total += estimateTextTokens(part.text)
      else total += 1100
    }
  }
  return total
}

export function estimateMessagesTokens(messages: readonly ChatMessage[]): number {
  let sum = 2
  for (const msg of messages) sum += estimateMessageTokens(msg)
  return sum
}

type TurnPair = {
  step: number
  goal: string
  url: string
  events: string[]
  userMsg: ChatMessage
  assistantMsg?: ChatMessage
  assistantSummary: string
  fullObservationPayload: Record<string, unknown>
}

export interface ObservationInput {
  currentTab?: string
  tabs?: TabInfo[]
  agents?: import('./contracts.mjs').WorkerStatus[]
  step: number
  revision: number
  goal: string
  url: string
  text: string
  elements: unknown[]
  truncated?: boolean
  fullResultPath?: string
  hasMore?: boolean
  changes: string[]
  events: string[]
  maxActions: number
  image?: { base64: string; mimeType: string }
}

export interface CompactionStats {
  compacted: boolean
  epoch: number
  beforeTokens: number
  afterTokens: number
}

function summarizeAssistant(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (parsed.type === 'plan' && Array.isArray(parsed.actions)) {
      const acts = parsed.actions
        .map((a) => {
          if (!a || typeof a !== 'object') return 'act'
          const item = a as Record<string, unknown>
          if (item.name === 'navigate') return `navigate(${String(item.url ?? '')})`
          if (item.name === 'fill') return `fill(${String(item.ref ?? '')})`
          if (item.name === 'click') return `click(${String(item.ref ?? '')})`
          if (item.name === 'scroll') return `scroll(${String(item.y ?? 0)})`
          return String(item.name ?? 'act')
        })
        .join(', ')
      return `plan: ${acts}`
    }
    if (parsed.type === 'ask') return `ask: ${String(parsed.question ?? '').slice(0, 120)}`
    if (parsed.type === 'wait') return 'wait'
    if (parsed.type === 'done') return `done: ${String(parsed.result ?? '').slice(0, 120)}`
  } catch {
    /* ignore */
  }
  return raw.slice(0, 140)
}

function makeUserMessage(
  payload: Record<string, unknown>,
  image?: { base64: string; mimeType: string }
): ChatMessage {
  const serialized = JSON.stringify(payload)
  if (!image) return { role: 'user', content: serialized }
  return {
    role: 'user',
    content: [
      { type: 'text', text: serialized },
      {
        type: 'image_url',
        image_url: { url: `data:${image.mimeType};base64,${image.base64}` }
      }
    ]
  }
}

/**
 * Append-only conversation builder with Prompt-Cache-Safe epoch compaction.
 *
 * Earlier messages in the current epoch are NEVER mutated, preserving 100% byte-identical
 * prefixes for provider KV prompt caching (DeepSeek, OpenAI, Anthropic-compatible proxies).
 * Only when total tokens exceed the 200k watermark does it fold older turns into a single
 * deterministic checkpoint anchor to start a fresh cache epoch.
 */
export class PromptCacheThread {
  private readonly systemMsg: ChatMessage
  private readonly priorAnchor: ChatMessage[]
  private readonly maxContextTokens: number
  private readonly watermarkTokens: number
  private readonly keepRecentPairs: number

  private checkpointSummary = ''
  private checkpointMsgs: ChatMessage[] = []
  private pairs: TurnPair[] = []
  private lastSnapshotSignature = ''
  private calibratedDelta = 0
  private currentEpoch = 0

  constructor(options: {
    systemPrompt: string
    conversation?: PriorTurn[]
    maxContextTokens?: number
    keepRecentPairs?: number
  }) {
    this.systemMsg = { role: 'system', content: options.systemPrompt }
    this.maxContextTokens = Math.max(4_096, options.maxContextTokens ?? DEFAULT_MAX_CONTEXT_TOKENS)
    const reserve = Math.min(DEFAULT_RESERVE_TOKENS, Math.floor(this.maxContextTokens * 0.1))
    this.watermarkTokens = Math.max(2_048, this.maxContextTokens - reserve)
    this.keepRecentPairs = Math.max(1, options.keepRecentPairs ?? DEFAULT_KEEP_RECENT_PAIRS)

    if (options.conversation?.length) {
      this.priorAnchor = [
        {
          role: 'user',
          content: JSON.stringify({
            type: 'session_history',
            turns: options.conversation
          })
        },
        {
          role: 'assistant',
          content: '{"type":"context_ack"}'
        }
      ]
    } else {
      this.priorAnchor = []
    }
  }

  get epoch(): number {
    return this.currentEpoch
  }

  get summary(): string | undefined {
    return this.checkpointSummary || undefined
  }

  /** Build the current immutable prefix + active turns without mutating any prior message. */
  buildMessages(): ChatMessage[] {
    const out: ChatMessage[] = [this.systemMsg, ...this.priorAnchor, ...this.checkpointMsgs]
    for (const pair of this.pairs) {
      out.push(pair.userMsg)
      if (pair.assistantMsg) out.push(pair.assistantMsg)
    }
    return out
  }

  estimateTotalTokens(): number {
    return Math.max(0, estimateMessagesTokens(this.buildMessages()) + this.calibratedDelta)
  }

  /** Align local token estimate with provider-reported prompt_tokens when available. */
  recordProviderUsage(promptTokens?: number): void {
    if (typeof promptTokens !== 'number' || !Number.isFinite(promptTokens) || promptTokens <= 0)
      return
    const rawEstimate = estimateMessagesTokens(this.buildMessages())
    this.calibratedDelta = promptTokens - rawEstimate
  }

  /**
   * Append a new step observation (immutable append-only) and run epoch compaction
   * ONLY if total context exceeds the 200k watermark.
   */
  appendObservation(input: ObservationInput): CompactionStats {
    const signature = JSON.stringify([input.currentTab, input.url, input.text, input.elements])
    const sameSnapshot =
      Boolean(this.lastSnapshotSignature) &&
      signature === this.lastSnapshotSignature &&
      this.pairs.length > 0 &&
      !input.fullResultPath &&
      !input.image

    const fullObservationPayload: Record<string, unknown> = {
      step: input.step,
      revision: input.revision,
      goal: input.goal,
      currentTab: input.currentTab,
      tabs: input.tabs,
      agents: input.agents,
      url: input.url,
      text: input.text,
      elements: input.elements,
      ...(input.fullResultPath
        ? { fullResultPath: input.fullResultPath, hasMore: input.hasMore }
        : {}),
      ...(input.truncated ? { truncated: true } : {}),
      ...(input.changes.length ? { changes: input.changes } : {}),
      ...(input.events.length ? { events: input.events } : {}),
      maxActions: input.maxActions
    }

    const wirePayload: Record<string, unknown> = sameSnapshot
      ? {
          step: input.step,
          revision: input.revision,
          goal: input.goal,
          url: input.url,
          currentTab: input.currentTab,
          tabs: input.tabs,
          agents: input.agents,
          unchangedFromPreviousStep: true,
          ...(input.changes.length ? { changes: input.changes } : {}),
          ...(input.events.length ? { events: input.events } : {}),
          maxActions: input.maxActions
        }
      : fullObservationPayload

    this.lastSnapshotSignature = signature
    this.pairs.push({
      step: input.step,
      goal: input.goal,
      url: input.url,
      events: [...input.events],
      userMsg: makeUserMessage(wirePayload, input.image),
      assistantSummary: '',
      fullObservationPayload
    })

    const total = this.estimateTotalTokens()
    if (total <= this.watermarkTokens) {
      return {
        compacted: false,
        epoch: this.currentEpoch,
        beforeTokens: total,
        afterTokens: total
      }
    }
    return this.forceCompact(total)
  }

  appendAssistantDecision(rawJson: string): void {
    const latest = this.pairs.at(-1)
    if (!latest) return
    latest.assistantMsg = { role: 'assistant', content: rawJson }
    latest.assistantSummary = summarizeAssistant(rawJson)
  }

  /**
   * Fold older turns into a new immutable checkpoint anchor, starting a fresh cache-safe epoch.
   */
  forceCompact(knownBeforeTokens?: number): CompactionStats {
    const beforeTokens = knownBeforeTokens ?? this.estimateTotalTokens()
    // Keep at least the current in-flight observation + N recent completed pairs
    const keepCount = Math.min(this.pairs.length, this.keepRecentPairs + 1)
    const splitIndex = Math.max(0, this.pairs.length - keepCount)

    if (splitIndex === 0) {
      // Single giant observation exceeds budget: trim oldest text bulk inside a fresh checkpoint
      const current = this.pairs.at(-1)
      if (current) {
        const trimmedPayload = {
          ...current.fullObservationPayload,
          text: String(current.fullObservationPayload.text ?? '').slice(0, 24_000),
          truncated: true
        }
        current.userMsg = makeUserMessage(trimmedPayload)
      }
      this.calibratedDelta = 0
      const after = this.estimateTotalTokens()
      return {
        compacted: after < beforeTokens,
        epoch: this.currentEpoch,
        beforeTokens,
        afterTokens: after
      }
    }

    const folded = this.pairs.slice(0, splitIndex)
    const retained = this.pairs.slice(splitIndex)

    const visitedUrls = Array.from(new Set(folded.map((p) => p.url))).slice(-20)
    const traceDigest = folded.slice(-40).map((p) => {
      const ev = p.events.length ? ` [${p.events.join('; ')}]` : ''
      return `#${p.step} @ ${p.url}${ev} -> ${p.assistantSummary || 'observed'}`
    })

    this.currentEpoch++
    const summaryLines = [
      ...(this.checkpointSummary ? [this.checkpointSummary] : []),
      `[Epoch ${this.currentEpoch} · steps ${folded[0].step}..${folded.at(-1)!.step}]`,
      `Visited: ${visitedUrls.join(' -> ')}`,
      `Actions & findings:\n${traceDigest.join('\n')}`
    ]
    // Cap cumulative summary length so multi-epoch compactions stay bounded
    this.checkpointSummary = summaryLines.join('\n').slice(-16_000)

    this.checkpointMsgs = [
      {
        role: 'user',
        content: JSON.stringify({
          type: 'compacted_checkpoint',
          epoch: this.currentEpoch,
          latestGoal: retained.at(-1)?.goal ?? folded.at(-1)?.goal ?? '',
          summary: this.checkpointSummary
        })
      },
      {
        role: 'assistant',
        content: '{"type":"checkpoint_ack"}'
      }
    ]

    // Ensure the first retained turn after compaction carries a self-contained snapshot
    // (in case it previously relied on `unchangedFromPreviousStep: true`).
    if (retained.length > 0) {
      retained[0] = {
        ...retained[0],
        userMsg: makeUserMessage(retained[0].fullObservationPayload)
      }
    }

    this.pairs = retained
    this.calibratedDelta = 0
    const afterTokens = this.estimateTotalTokens()
    return {
      compacted: true,
      epoch: this.currentEpoch,
      beforeTokens,
      afterTokens
    }
  }
}
