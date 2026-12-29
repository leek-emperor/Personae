// MiniWoB++ owns scoring and timing. Only prompts and model output cross stdio.
import { createInterface } from 'node:readline'
import { createClient } from '../../personae-mcp/client.mjs'
import { runEngine } from './engine.mjs'
import { decisionMessages, parseDecision } from './model.mjs'

const [, , bridgeFile, url] = process.argv
if (!bridgeFile || !/^http:\/\/127\.0\.0\.1:\d+\/miniwob\/task\.html$/.test(url))
  throw Error('Expected a benchmark profile and local fixture')

const stop = new AbortController()
const { signal } = stop
const lines = createInterface({ input: process.stdin })
lines.once('close', () => stop.abort())
const reader = lines[Symbol.asyncIterator]()
const emit = (event: object): void => {
  process.stdout.write(JSON.stringify(event) + '\n')
}

async function receive<T>(): Promise<T> {
  const item = await reader.next()
  if (item.done) throw Error('BENCH_STOPPED')
  return JSON.parse(item.value)
}

const client = createClient({ bridgeFile, clientName: 'Personae Benchmark' })
try {
  await client.withSession(
    'bench',
    async (session) => {
      await session.openIdentity()
      const target = (await session.listTabs()).find((tab) => tab.active)?.tabId
      if (!target) throw Error('NO_BENCH_TAB')
      emit({ type: 'ready' })
      const { goal, steps, actions } = await receive<{
        goal: string
        steps: number
        actions: number
      }>()
      const turn = { revision: 1, goal, signal }
      await runEngine(
        session,
        {
          target,
          maxSteps: steps,
          maxActions: actions,
          approve: async (_, context) => context.url === url,
          model: {
            async decide(context, pending) {
              if (context.url !== url) throw Error('LEFT_BENCH_PAGE')
              emit({ type: 'decide', messages: decisionMessages(context) })
              const { reply } = await receive<{ reply: string }>()
              pending.throwIfAborted()
              try {
                return parseDecision(JSON.parse(reply))
              } catch {
                throw Error('INVALID_DECISION')
              }
            }
          }
        },
        {
          async waitReady() {
            signal.throwIfAborted()
            return turn
          }
        }
      )
    },
    { signal, ttlMs: 300000 }
  )
  emit({ type: 'finished' })
} catch {
  if (!signal.aborted) {
    emit({ type: 'error' })
    process.exitCode = 1
  }
} finally {
  lines.close()
}
