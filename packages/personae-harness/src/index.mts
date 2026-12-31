import { createClient } from '../../personae-mcp/client.mjs'
import { bindAgent, type BrowserAgent, type TaskOptions } from './agent.mjs'

export { replaySkill, type TaskSkill } from './skill.mjs'
export { describeActions, isHighRiskPlan } from './approval.mjs'
export {
  DEFAULT_MAX_CONTEXT_TOKENS,
  PromptCacheThread,
  estimateMessagesTokens,
  estimateTextTokens
} from './context-window.mjs'
export type * from './contracts.mjs'
export type { TaskOptions, BrowserAgent }
export { createModel, configuredModel, type ModelConfig } from './model.mjs'

export function createBrowserAgent(options: TaskOptions & { bridgeFile?: string }): BrowserAgent {
  const { bridgeFile, ...config } = options
  return bindAgent(createClient({ bridgeFile, clientName: 'Personae Harness' }), config)
}
