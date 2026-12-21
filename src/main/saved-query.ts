import { app, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { validateArgs } from '../../packages/personae-mcp/catalog.mjs'
import { identityManager } from './identity'

type Args = Record<string, unknown>
type Query = {
  version: 1
  origin: string
  commands: { name: string; args?: { where?: { equals: string } }; as: string }[]
}
function directory(id: string): string {
  return join(app.getPath('userData'), 'queries', Buffer.from(id).toString('base64url'))
}
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
function file(id: string, templateId: string): string {
  if (!uuid.test(templateId)) throw Error('QUERY_NOT_FOUND')
  return join(directory(id), templateId + '.json')
}
function origin(wc: WebContents): string {
  const url = new URL(wc.getURL())
  if (!['http:', 'https:'].includes(url.protocol)) throw Error('QUERY_NEEDS_HTTP_ORIGIN')
  return url.origin
}
function read(id: string, templateId: string): Query {
  const path = file(id, templateId)
  if (!existsSync(path)) throw Error('QUERY_NOT_FOUND')
  const query = JSON.parse(readFileSync(path, 'utf8')) as Query
  if (query.version !== 1) throw Error('QUERY_VERSION_UNSUPPORTED')
  validateArgs('save_query', { identity: id, target: 'validation', commands: query.commands })
  return query
}
function slot(value: string): string | undefined {
  return /^{{([A-Za-z][A-Za-z0-9_]*)}}$/.exec(value)?.[1]
}
function describe(templateId: string, query: Query): Args {
  const params = new Set<string>()
  for (const step of query.commands) {
    const key = slot(step.args?.where?.equals ?? '')
    if (key) params.add(key)
  }
  return { templateId, origin: query.origin, params: [...params] }
}
export function queryCommand(name: string, args: Args): unknown {
  validateArgs(name, args)
  const id = String(args.identity)
  const root = directory(id)
  if (name === 'delete_query') {
    rmSync(file(id, String(args.templateId)), { force: true })
    return { deleted: true }
  }
  const ids = existsSync(root)
    ? readdirSync(root)
        .filter((n) => n.endsWith('.json') && uuid.test(n.slice(0, -5)))
        .map((n) => n.slice(0, -5))
    : []
  if (name === 'list_queries') return ids.map((key) => describe(key, read(id, key)))
  if (ids.length >= 100) throw Error('QUERY_LIMIT')
  const wc = identityManager.page(id, String(args.target))
  const query: Query = {
    version: 1,
    origin: origin(wc),
    commands: args.commands as Query['commands']
  }
  const json = JSON.stringify(query)
  if (Buffer.byteLength(json) > 65536) throw Error('QUERY_TOO_LARGE')
  const templateId = randomUUID()
  mkdirSync(root, { recursive: true, mode: 0o700 })
  writeFileSync(file(id, templateId), json, { mode: 0o600, flag: 'wx' })
  return describe(templateId, query)
}

// Saved commands are immutable. Parameters are literal comparison values, never selectors.
export function prepareQuery(
  id: string,
  templateId: string,
  inputs: Record<string, string> = {}
): Query {
  const query = read(id, templateId)
  const used = new Set<string>()
  for (const step of query.commands) {
    const where = step.args?.where
    if (!where) continue
    const key = slot(where.equals)
    if (!key) continue
    if (!Object.hasOwn(inputs, key)) throw Error('MISSING_QUERY_PARAMETER')
    used.add(key)
    where.equals = inputs[key]
  }
  if (used.size !== Object.keys(inputs).length) throw Error('UNUSED_QUERY_PARAMETER')
  return query
}

export function expandQuery(wc: WebContents, args: Args): Args {
  const { templateId, params, ...scope } = args
  const query = prepareQuery(
    String(args.identity),
    String(templateId),
    params as Record<string, string>
  )
  if (origin(wc) !== query.origin) throw Error('QUERY_ORIGIN_CHANGED')
  const plan = { ...scope, commands: query.commands }
  validateArgs('act', plan)
  return plan
}
export function forgetQueries(id: string): void {
  if (id) rmSync(directory(id), { recursive: true, force: true })
}
