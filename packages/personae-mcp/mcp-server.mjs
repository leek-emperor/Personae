#!/usr/bin/env node
// JSON-RPC over stdio. Keep stdout exclusively for newline-delimited MCP frames.
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { createClient, catalog, diagnostic, version } from './client.mjs'

// A node may forward these tools to a remote Gateway. Restrict both discovery
// and invocation here even if the host ignores its own toolFilter.
const discoveryOnly = process.argv.slice(2).includes('--discovery-only')
const tools = catalog
  .filter(({ name }) => !discoveryOnly || name === 'doctor' || name === 'list_identities')
  .map(({ name, description, inputSchema }) => ({
    name,
    description,
    inputSchema
  }))
// Keep the default list stable for clients without dynamic tool discovery.
const compact = !discoveryOnly && process.env.PERSONAE_MCP_PROFILE === 'compact'
const visible = new Set([
  'doctor',
  'list_identities',
  'open_identity',
  'list_tabs',
  'snapshot',
  'act',
  'load_skill',
  'plan_receipt',
  'acquire_session',
  'release_session'
])
const pending = new Map()
const clientId = randomUUID()
let client = createClient({ clientId, clientName: 'MCP' })

function send(id, body) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...body }) + '\n')
}

async function handle({ id, method, params }) {
  if (id === undefined) {
    if (method === 'notifications/cancelled') pending.get(params?.requestId)?.abort()
    return
  }
  switch (method) {
    case 'initialize': {
      const info = params?.clientInfo?.name
      if (typeof info === 'string')
        client = createClient({ clientId, clientName: info.slice(0, 64) })
      const versions = ['2025-06-18', '2025-03-26', '2024-11-05']
      return send(id, {
        result: {
          protocolVersion: versions.includes(params?.protocolVersion)
            ? params.protocolVersion
            : versions[0],
          capabilities: { tools: compact ? { listChanged: true } : {} },
          serverInfo: { name: 'personae', version },
          instructions: discoveryOnly
            ? 'Discovery only. Run doctor and list_identities. Page details and automation are unavailable.'
            : (compact
                ? 'Call load_skill with section "browser" for operating rules, "agents" for delegation, "scenario" for role handoffs, "parallel" for replicas or an exact tool name to reveal it. '
                : '') +
              'Load the browser section of load_skill for account and tab rules, agents for delegation. Run doctor once, then list_identities. Pin identity and target. Use act for one identity, parallel for one shared plan, run_scenario for different roles. Pair @eN with snapshotId. Release sessions. For help use load_skill with section "personae".'
        }
      })
    }
    case 'ping':
      return send(id, { result: {} })
    case 'tools/list':
      return send(id, {
        result: { tools: compact ? tools.filter((t) => visible.has(t.name)) : tools }
      })
    case 'tools/call': {
      if (!tools.some((t) => t.name === params?.name))
        return send(id, { error: { code: -32602, message: 'Unknown tool' } })
      if (pending.has(id))
        return send(id, { error: { code: -32600, message: 'Duplicate request ID' } })
      const controller = new AbortController()
      pending.set(id, controller)
      try {
        let data = await client.call(params.name, params.arguments ?? {}, {
          signal: controller.signal
        })
        if (controller.signal.aborted) return
        if (discoveryOnly) {
          if (params.name === 'list_identities')
            data = data.map(({ id, name, isOpen }) => ({ id, name, isOpen }))
          else
            data = {
              connected: data.connected,
              clientVersion: data.clientVersion,
              desktopVersion: data.desktopVersion,
              commands: tools.length
            }
        }
        if (compact && params.name === 'load_skill' && data?.tools) {
          const before = visible.size
          for (const tool of data.tools) visible.add(tool.name)
          if (visible.size !== before)
            send(undefined, { method: 'notifications/tools/list_changed' })
        }
        // A completed, purely local count needs no generated run ID. Always
        // preserve explicit IDs, page turns, partial results and write receipts.
        const input = params.arguments
        const smallCount =
          compact &&
          params.name === 'act' &&
          input?.mode === 'plan' &&
          !input.runId &&
          data?.state === 'done' &&
          input.commands?.every((step) => step.name === 'collect' && !step.args?.pages)
        const content = []
        if ((params.name === 'watch_page' || params.name === 'screenshot') && data?.base64) {
          const { base64, mimeType, ...metadata } = data
          if (params.name === 'watch_page')
            content.push({ type: 'text', text: JSON.stringify(metadata) })
          content.push({ type: 'image', mimeType: mimeType || 'image/png', data: base64 })
        } else
          content.push({
            type: 'text',
            text:
              typeof data === 'string'
                ? data
                : JSON.stringify(smallCount ? { state: data.state, data: data.data } : data)
          })
        return send(id, { result: { content } })
      } catch (err) {
        if (controller.signal.aborted) return
        const { error, hint } = diagnostic(err)
        return send(id, {
          result: {
            content: [{ type: 'text', text: hint ? error + '\n' + hint : error }],
            isError: true
          }
        })
      } finally {
        pending.delete(id)
      }
    }
    default:
      return send(id, { error: { code: -32601, message: 'Method not found' } })
  }
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
lines.on('line', (line) => {
  if (!line.trim()) return
  let req
  try {
    req = JSON.parse(line)
  } catch {
    return send(null, { error: { code: -32700, message: 'Parse error' } })
  }
  if (req?.jsonrpc !== '2.0' || typeof req.method !== 'string')
    return send(null, { error: { code: -32600, message: 'Invalid request' } })
  handle(req).catch((err) => send(req.id, { error: { code: -32603, message: err.message } }))
})
