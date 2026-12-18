import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser'
import { isMap, isSeq, parseDocument, stringify } from 'yaml'
import type { ExtraClient, ClientSetup } from '../preload/types'

type Entry = Record<string, unknown>
type Profile = Omit<ClientSetup, 'installed'> & { initial: string; update: (raw: string) => string }

function jsonEntry(raw: string, key: string, entry: Entry, comments: boolean): string {
  const errors: ParseError[] = []
  const config = parse(raw, errors, { allowTrailingComma: comments, disallowComments: !comments })
  const mapping = (v: unknown): v is Entry => !!v && typeof v === 'object' && !Array.isArray(v)
  if (errors.length || !mapping(config)) throw Error('Invalid MCP config. Check JSON syntax.')
  const servers = config[key]
  if (servers !== undefined && !mapping(servers)) throw Error('Invalid ' + key + ' section')
  const old = servers?.personae
  if (old !== undefined && !mapping(old)) throw Error('Invalid personae entry')
  if (old?.url) throw Error('A remote server already uses the name personae.')
  const env = comments ? 'environment' : 'env'
  if (old?.[env] !== undefined && !mapping(old[env])) throw Error('Invalid server environment')
  const next = { ...old, ...entry, [env]: { ...old?.[env], ...(entry[env] as Entry) } }
  if (isDeepStrictEqual(old, next)) return raw
  return applyEdits(
    raw,
    modify(raw, [key, 'personae'], next, { formattingOptions: { insertSpaces: true, tabSize: 2 } })
  )
}

function dshEntry(raw: string, entry: Entry): string {
  const doc = parseDocument(raw, { prettyErrors: false })
  if (doc.errors.length || !isSeq(doc.contents)) throw Error('Expected a Dsh YAML patch list')
  // Dsh replaces the entire config at each matching patch. Edit the last override in place.
  const index = doc.contents.items.findLastIndex(
    (item) => isMap(item) && String(item.get('id')) === 'mcp-manager' && item.has('config')
  )
  if (index < 0) doc.add({ id: 'mcp-manager', config: { servers: { personae: entry } } })
  else {
    const path = [index, 'config', 'servers', 'personae']
    const old = doc.getIn(path)
    if (old !== undefined && !isMap(old)) throw Error('Invalid Dsh personae entry')
    if (isMap(old)) {
      if (old.get('transport') !== 'stdio')
        throw Error('Another Dsh transport uses the name personae.')
      let changed = false
      for (const [key, value] of Object.entries(entry)) {
        const field = key === 'env' ? [...path, 'env', 'ELECTRON_RUN_AS_NODE'] : [...path, key]
        const expected = key === 'env' ? '1' : value
        const current = doc.getIn(field)
        if (isDeepStrictEqual(isSeq(current) ? current.toJSON() : current, expected)) continue
        doc.setIn(field, expected)
        changed = true
      }
      if (!changed) return raw
    } else doc.setIn(path, entry)
  }
  return doc.toString({ lineWidth: 0 })
}

export function clientProfiles(command: string, script: string): Record<ExtraClient, Profile> {
  const home = homedir()
  const env = { ELECTRON_RUN_AS_NODE: '1' }
  const stdio = { command, args: [script], env }
  const pi = { ...stdio, enabled: true }
  const opencode = {
    type: 'local',
    command: [command, script],
    environment: env,
    enabled: true,
    timeout: 120000
  }
  const dsh = { transport: 'stdio', ...stdio, enabled: true, toolCallTimeoutMs: 120000 }
  const folder = join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'opencode')
  const json = join(folder, 'opencode.json')
  const jsonc = json + 'c'
  return {
    dsh: {
      path: join(process.env.DSH_HOME || join(home, '.dsh'), 'profiles', 'web', 'cordis.patch.yml'),
      initial: '[]',
      snippet: stringify([{ id: 'mcp-manager', config: { servers: { personae: dsh } } }]),
      update: (raw) => dshEntry(raw, dsh)
    },
    pi: {
      path: join(process.env.PI_CODING_AGENT_DIR || join(home, '.pi', 'agent'), 'mcp.json'),
      initial: '{}',
      snippet: JSON.stringify({ mcpServers: { personae: pi } }, null, 2),
      update: (raw) => jsonEntry(raw, 'mcpServers', pi, false)
    },
    opencode: {
      path: process.env.OPENCODE_CONFIG || (existsSync(jsonc) ? jsonc : json),
      initial: '{}',
      snippet: JSON.stringify({ mcp: { personae: opencode } }, null, 2),
      update: (raw) => jsonEntry(raw, 'mcp', opencode, true)
    }
  }
}

export async function inspectClients(
  profiles: Record<ExtraClient, Profile>
): Promise<Record<ExtraClient, ClientSetup>> {
  const result = {} as Record<ExtraClient, ClientSetup>
  await Promise.all(
    (Object.keys(profiles) as ExtraClient[]).map(async (key) => {
      const { path, snippet, update } = profiles[key]
      let installed = false
      try {
        const raw = await readFile(path, 'utf8')
        installed = update(raw) === raw
      } catch {
        /* Missing or invalid files are reported on setup. */
      }
      result[key] = { path, snippet, installed }
    })
  )
  return result
}
