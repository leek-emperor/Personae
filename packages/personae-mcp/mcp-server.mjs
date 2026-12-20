#!/usr/bin/env node
// JSON-RPC over stdio. Keep stdout exclusively for newline-delimited MCP frames.
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { createClient, catalog, diagnostic, version } from './client.mjs'

const tools = catalog.map(({ name, description, inputSchema }) => ({
  name,
  description,
  inputSchema
}))
const clientId = randomUUID()
let client = createClient({ clientId, clientName: 'MCP' })

function send(id, body) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...body }) + '\n')
}

async function handle({ id, method, params }) {
  if (id === undefined) return // Notifications do not run tools or receive responses.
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
          capabilities: { tools: {} },
          serverInfo: { name: 'personae', version },
          instructions:
            'Run doctor once, then list_identities. Pin identity and target. Batch known steps with act. Pair @eN with snapshotId. Release sessions. For help use load_skill with section "personae".'
        }
      })
    }
    case 'ping':
      return send(id, { result: {} })
    case 'tools/list':
      return send(id, { result: { tools } })
    case 'tools/call': {
      if (!tools.some((t) => t.name === params?.name))
        return send(id, { error: { code: -32602, message: 'Unknown tool' } })
      try {
        const data = await client.call(params.name, params.arguments ?? {})
        const block =
          params.name === 'screenshot' && data?.base64
            ? { type: 'image', mimeType: data.mimeType || 'image/png', data: data.base64 }
            : { type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data) }
        return send(id, { result: { content: [block] } })
      } catch (err) {
        const { error, hint } = diagnostic(err)
        return send(id, {
          result: {
            content: [{ type: 'text', text: hint ? error + '\n' + hint : error }],
            isError: true
          }
        })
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
