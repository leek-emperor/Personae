import { browserRules } from './browser-rules.mjs'
import type {
  Action,
  ChatMessage,
  Decision,
  DecisionModel,
  DecisionOutcome,
  TaskContext
} from './contracts.mjs'

export interface ModelConfig {
  model: string
  baseUrl?: string
  apiKey?: string
  parameters?: {
    temperature?: number
    reasoning_effort?: string
    thinking?: { type: 'disabled' | 'enabled' }
  }
}

const delegation =
  'When agents is present, you may use {"type":"spawn_agent","goal":"...","target":"tab-2"} (up to four workers), or type agent_status, wait_agent, interrupt_agent or message_agent with id and for messages a message string. Review results before done.'
export const SYSTEM_INSTRUCTIONS = [
  browserRules,
  'Return one JSON object in the user’s language:',
  '{"type":"plan","actions":[{"name":"fill","ref":"@e1","text":"..."},{"name":"click","ref":"@e2"}]}',
  'Act on currentTab even if in the background. Use a standalone {"name":"switch_tab","target":"tab-2"} action.',
  'Use current enabled refs only. Click once at most, last. You may scroll (name: scroll, y: 480) or navigate alone (name: navigate, url) when requested. The host handles approvals.',
  '{"type":"wait"} while loading. {"type":"read"} for the next part of fullResultPath when hasMore is true.',
  '{"type":"ask","question":"..."} only for missing user input.',
  '{"type":"done","result":"concise Markdown","evidence":"one exact quote from the current tab"} only after verification. After writes, cite new evidence and never resubmit.'
].join('\n')

export function systemPrompt(supervisor: boolean): string {
  return (
    SYSTEM_INSTRUCTIONS +
    (supervisor ? '\n' + delegation : '\nWork directly. Delegation is unavailable.')
  )
}

export function decisionMessages(
  context: TaskContext
): [{ role: 'system'; content: string }, { role: 'user'; content: string }] {
  const { goal, url, text, elements, history, changes, conversation, compactedSummary } = context
  return [
    {
      role: 'system' as const,
      content: systemPrompt(!!context.agents)
    },
    {
      role: 'user' as const,
      content: JSON.stringify({
        ...(conversation?.length ? { conversation } : {}),
        ...(compactedSummary ? { compactedSummary } : {}),
        goal,
        currentTab: context.currentTab,
        tabs: context.tabs,
        agents: context.agents,
        url,
        text,
        elements,
        ...(context.fullResultPath
          ? { fullResultPath: context.fullResultPath, hasMore: context.hasMore, truncated: true }
          : {}),
        history,
        changes,
        maxActions: context.maxActions ?? 5
      })
    }
  ]
}

function invalid(): never {
  throw Error('INVALID_DECISION')
}
function field(value: unknown): string {
  return typeof value === 'string' && value.length <= 8192 ? value : invalid()
}
function action(value: unknown): Action {
  if (!value || typeof value !== 'object') return invalid()
  const a = value as Record<string, unknown>
  switch (a.name) {
    case 'click':
      return { name: 'click', ref: field(a.ref) }
    case 'fill':
      return { name: 'fill', ref: field(a.ref), text: field(a.text) }
    case 'scroll':
      return typeof a.y === 'number' ? { name: 'scroll', y: a.y } : invalid()
    case 'switch_tab':
      return { name: 'switch_tab', target: field(a.target) }
    case 'navigate': {
      const raw = field(a.url).trim()
      if (!URL.canParse(raw)) return invalid()
      const parsed = new URL(raw)
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password)
        return invalid()
      return { name: 'navigate', url: parsed.href }
    }
    default:
      return invalid()
  }
}

export function parseDecision(value: unknown): Decision {
  if (!value || typeof value !== 'object') return invalid()
  const d = value as Record<string, unknown>
  switch (d.type) {
    case 'spawn_agent':
      return { type: d.type, goal: field(d.goal), target: field(d.target) }
    case 'agent_status':
      return { type: d.type, id: d.id === undefined ? undefined : field(d.id) }
    case 'wait_agent':
    case 'interrupt_agent':
      return { type: d.type, id: field(d.id) }
    case 'message_agent':
      return { type: d.type, id: field(d.id), message: field(d.message) }
    case 'plan':
      return Array.isArray(d.actions) && d.actions.length > 0 && d.actions.length <= 10
        ? { type: 'plan', actions: d.actions.map(action) }
        : invalid()
    case 'ask':
      return { type: 'ask', question: field(d.question) }
    case 'read':
      return { type: 'read' }
    case 'wait':
      return { type: 'wait' }
    case 'done':
      return { type: 'done', result: field(d.result), evidence: field(d.evidence) }
    default:
      return invalid()
  }
}

export function createModel(config: ModelConfig): DecisionModel {
  const endpoint = new URL(config.baseUrl ?? 'https://api.openai.com/v1')
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)
  if (
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    (endpoint.protocol !== 'https:' && !(local && endpoint.protocol === 'http:'))
  )
    throw Error('INVALID_MODEL_URL')
  if (
    !config.model?.trim() ||
    (!local && !config.apiKey?.trim()) ||
    (config.apiKey && /[^!-~]/.test(config.apiKey))
  )
    throw Error('MODEL_CONFIG_REQUIRED')
  endpoint.pathname = endpoint.pathname.replace(/\/+$/, '') + '/chat/completions'

  async function requestMessages(
    messages: ChatMessage[],
    signal: AbortSignal
  ): Promise<DecisionOutcome> {
    const response = await fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        'Content-Type': 'application/json',
        ...(config.apiKey ? { Authorization: 'Bearer ' + config.apiKey } : {})
      },
      body: JSON.stringify({
        ...config.parameters,
        model: config.model,
        messages,
        response_format: { type: 'json_object' }
      })
    }).catch(() => {
      signal.throwIfAborted()
      throw Error('MODEL_REQUEST_FAILED')
    })
    if (!response.ok) {
      const errBody = await response.text().catch(() => '')
      if (response.status === 400 && /context|token|length|maximum/i.test(errBody)) {
        throw Error('MODEL_CONTEXT_EXCEEDED')
      }
      throw Error('MODEL_HTTP_' + response.status)
    }
    const data = (await response.json().catch(() => {
      signal.throwIfAborted()
      throw Error('INVALID_MODEL_RESPONSE')
    })) as {
      choices?: Array<{ message?: { content?: string } }>
      usage?: {
        prompt_tokens?: number
        completion_tokens?: number
        prompt_cache_hit_tokens?: number
        prompt_cache_miss_tokens?: number
        prompt_tokens_details?: { cached_tokens?: number }
      }
    }
    const raw = data?.choices?.[0]?.message?.content
    if (typeof raw !== 'string') throw Error('INVALID_MODEL_RESPONSE')
    let parsed: Decision
    try {
      parsed = parseDecision(JSON.parse(raw))
    } catch {
      return invalid()
    }
    return {
      decision: parsed,
      rawContent: raw,
      promptTokens: data.usage?.prompt_tokens,
      completionTokens: data.usage?.completion_tokens,
      cacheHitTokens:
        data.usage?.prompt_cache_hit_tokens ?? data.usage?.prompt_tokens_details?.cached_tokens,
      cacheMissTokens: data.usage?.prompt_cache_miss_tokens
    }
  }

  return {
    decideMessages: requestMessages,
    async decide(context, signal) {
      const [system, user] = decisionMessages(context)
      const content: ChatMessage['content'] = context.image
        ? [
            { type: 'text', text: user.content },
            {
              type: 'image_url',
              image_url: {
                url: 'data:' + context.image.mimeType + ';base64,' + context.image.base64
              }
            }
          ]
        : user.content
      const out = await requestMessages([system, { role: 'user', content }], signal)
      return out.decision
    }
  }
}

export function configuredModel(name: string, env: NodeJS.ProcessEnv = process.env): DecisionModel {
  if (name === 'gpt')
    return createModel({
      model: env.PERSONAE_GPT_MODEL || 'gpt-5.4-mini',
      apiKey: env.OPENAI_API_KEY,
      parameters: { reasoning_effort: 'low' }
    })
  if (name === 'deepseek')
    return createModel({
      model: env.PERSONAE_DEEPSEEK_MODEL || 'deepseek-flash',
      baseUrl: 'https://api.deepseek.com',
      apiKey: env.DEEPSEEK_API_KEY,
      parameters: { thinking: { type: 'disabled' } }
    })
  if (name === 'custom' && env.PERSONAE_MODEL_URL && env.PERSONAE_MODEL)
    return createModel({
      model: env.PERSONAE_MODEL,
      baseUrl: env.PERSONAE_MODEL_URL,
      apiKey: env.PERSONAE_MODEL_KEY
    })
  throw Error('MODEL_CONFIG_REQUIRED')
}
