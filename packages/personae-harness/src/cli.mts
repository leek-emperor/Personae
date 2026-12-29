import { parseArgs } from 'node:util'
import { createInterface } from 'node:readline/promises'
import { createClient } from '../../personae-mcp/client.mjs'
import { bindAgent } from './agent.mjs'
import { describeActions } from './approval.mjs'
import { configuredModel } from './model.mjs'

async function main(): Promise<void> {
  const { values: v } = parseArgs({
    options: {
      help: { type: 'boolean', short: 'h' },
      list: { type: 'boolean' },
      identity: { type: 'string' },
      target: { type: 'string' },
      goal: { type: 'string' },
      model: { type: 'string' },
      planner: { type: 'string' },
      steps: { type: 'string' },
      timeout: { type: 'string' },
      visual: { type: 'boolean' }
    }
  })
  if (v.help) {
    console.log(`npm run agent -- --list [--identity ID]
npm run agent -- --identity ID --target TAB_ID --goal "..." --model gpt|deepseek|custom
  [--planner gpt|deepseek|custom] [--steps 20] [--timeout 120000] [--visual]
Timeout includes confirmation time (ms). --visual also sends screenshots to the model.
Page text is shared with the selected model. Actions require an interactive confirmation.`)
    return
  }
  const client = createClient({ clientName: 'Personae Harness' })
  const { identity, target, goal, model } = v
  if (v.list && !identity) {
    console.log(
      JSON.stringify(
        (await client.listIdentities()).map(({ id, name, isOpen }) => ({ id, name, isOpen }))
      )
    )
    return
  }
  if (!identity || (!v.list && (!target || !goal || !model))) throw Error('MISSING_ARGUMENTS')
  const tabs = await client.withSession(identity, (session) => session.listTabs())
  if (v.list) {
    console.log(
      JSON.stringify(
        tabs.map(({ tabId, active, suspended, url }) => ({
          tabId,
          active,
          suspended,
          origin: URL.canParse(url) ? new URL(url).origin : null
        }))
      )
    )
    return
  }
  const tab = tabs.find((t) => t.tabId === target && !t.suspended)
  if (!tab || !/^https?:\/\//.test(tab.url)) throw Error('INVALID_TASK_SCOPE')
  const origin = new URL(tab.url).origin
  const agent = bindAgent(client, {
    identity,
    target: tab.tabId,
    origin,
    model: configuredModel(model!),
    planner: v.planner ? configuredModel(v.planner) : undefined,
    maxSteps: v.steps === undefined ? undefined : Number(v.steps),
    timeoutMs: v.timeout === undefined ? undefined : Number(v.timeout),
    visual: v.visual,
    onProgress: (event) => console.error(JSON.stringify(event)),
    async approve(actions, context, signal) {
      if (!process.stdin.isTTY || !process.stderr.isTTY) return false
      console.error(origin, ...describeActions(actions, context))
      const ui = createInterface({ input: process.stdin, output: process.stderr })
      ui.once('SIGINT', () => agent.cancel())
      try {
        return (
          (await ui.question('Allow these actions? [y/N] ', { signal })).trim().toLowerCase() ===
          'y'
        )
      } finally {
        ui.close()
      }
    }
  })
  process.once('SIGINT', agent.cancel)
  try {
    const result = await agent.run(goal!)
    console.log(JSON.stringify(result))
    if (result.state !== 'done') process.exitCode = 1
  } finally {
    process.off('SIGINT', agent.cancel)
  }
}

main().catch((err) => {
  const code = err instanceof Error ? err.message.match(/^[A-Z][A-Z0-9_]+\b/)?.[0] : undefined
  console.error(code ?? 'TASK_FAILED', '· npm run agent -- --help')
  process.exitCode = 1
})
