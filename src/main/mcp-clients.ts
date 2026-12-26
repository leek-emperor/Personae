import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser'
import JSON5 from 'json5'
import { parseExpressionAt, type Token } from 'acorn'
import { isMap, isSeq, parseDocument } from 'yaml'
import type { ExtraClient } from '../preload/types'

type Entry = Record<string, unknown>
export type HarnessAdapter = {
  path: string
  skillPath: string
  bin: string
  initial: string
  snippet: string
  update: (raw: string) => string
  remove: (raw: string) => string
}

function mapping(v: unknown): v is Entry {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function moved(old: Entry, entry: Entry): boolean {
  const local = Array.isArray(entry.command)
  if (local !== Array.isArray(old.command)) return false
  const args = local ? (old.command as unknown[]).slice(1) : old.args
  return (
    Array.isArray(args) &&
    typeof args[0] === 'string' &&
    /[\\/]mcp-server\.mjs$/.test(args[0]) &&
    isDeepStrictEqual(args.slice(1), local ? [] : (entry.args as string[]).slice(1))
  )
}

// Only manage our own launcher. A same-named remote or hand-written server
// must not be overwritten, or silently deleted during a disconnect.
function change(old: unknown, entry: Entry, remove: boolean): Entry | undefined {
  if (old === undefined) return remove ? undefined : entry
  const env = 'environment' in entry ? 'environment' : 'env'
  if (
    !mapping(old) ||
    old.url ||
    old.serverUrl ||
    old.httpUrl ||
    (old.type !== undefined && entry.type !== undefined && old.type !== entry.type) ||
    !mapping(old[env]) ||
    old[env].ELECTRON_RUN_AS_NODE !== '1' ||
    ((!isDeepStrictEqual(old.args, entry.args) || !isDeepStrictEqual(old.command, entry.command)) &&
      !moved(old, entry))
  )
    throw Error('Another launcher uses the name personae. Merge the configuration manually.')
  if (remove) return undefined
  const next = { ...old, ...entry, [env]: old[env] }
  // Never widen an existing Copilot tool selection.
  if ('tools' in old) next.tools = old.tools
  return next
}

// OpenClaw accepts unquoted keys and single quotes. JSON5 validates the data
// first. Acorn only locates property boundaries, retaining comments verbatim.
function editExtendedJson(raw: string, keys: string[], next: Entry | undefined): string {
  const tokens: Token[] = []
  let node = parseExpressionAt(raw, 0, { ecmaVersion: 'latest', onToken: tokens })
  for (const [i, key] of keys.entries()) {
    if (node.type !== 'ObjectExpression') throw Error()
    const matches = node.properties.filter(
      (p) =>
        p.type === 'Property' &&
        (p.key.type === 'Identifier' ? p.key.name : p.key.type === 'Literal' && p.key.value) === key
    )
    if (matches.length > 1) throw Error()
    const prop = matches[0]
    if (!prop) {
      if (!next) throw Error()
      const nested = keys.slice(i + 1).reduceRight<Entry>((v, k) => ({ [k]: v }), next)
      const start = node.start + 1
      const comma = node.properties.length ? ',' : ''
      return (
        raw.slice(0, start) +
        JSON.stringify(key) +
        ': ' +
        JSON.stringify(nested) +
        comma +
        raw.slice(start)
      )
    }
    if (prop.type !== 'Property') throw Error()
    if (i < keys.length - 1) {
      node = prop.value
      continue
    }
    if (next)
      return raw.slice(0, prop.value.start) + JSON.stringify(next) + raw.slice(prop.value.end)
    const after = tokens.find((t) => t.start >= prop.end)
    const end = after?.type.label === ',' ? after.end : prop.end
    return raw.slice(0, prop.start) + raw.slice(end)
  }
  throw Error()
}

type Syntax = 'json' | 'jsonc' | 'json5'
function editJson(
  raw: string,
  keys: string[],
  entry: Entry,
  syntax: Syntax,
  remove: boolean
): string {
  const errors: ParseError[] = []
  let config = parse(raw, errors, {
    allowTrailingComma: syntax !== 'json',
    disallowComments: syntax === 'json'
  })
  if (errors.length) {
    if (syntax !== 'json5') throw Error('Invalid MCP config. Check JSON syntax.')
    try {
      config = JSON5.parse(raw)
      if (!isDeepStrictEqual(config, JSON.parse(JSON.stringify(config)))) throw Error()
    } catch {
      throw Error('Invalid or unsupported OpenClaw JSON5. Merge the configuration manually.')
    }
  }
  let current: unknown = config
  for (const key of keys) {
    if (current === undefined) break
    if (!mapping(current)) throw Error('Invalid MCP configuration section')
    current = current[key]
  }
  const next = change(current, entry, remove)
  if (isDeepStrictEqual(current, next)) return raw
  if (errors.length) {
    try {
      const result = editExtendedJson(raw, keys, next)
      JSON5.parse(result)
      return result
    } catch {
      throw Error('Unsupported OpenClaw JSON5. Merge the configuration manually.')
    }
  }
  return applyEdits(
    raw,
    modify(raw, keys, next, { formattingOptions: { insertSpaces: true, tabSize: 2 } })
  )
}

function editYaml(raw: string, entry: Entry, dsh: boolean, remove: boolean): string {
  try {
    return mergeYaml(raw, entry, dsh, remove)
  } catch {
    // YAML exceptions may include raw source lines containing credentials.
    throw Error('Check YAML syntax and existing personae entries, or merge manually.')
  }
}

function mergeYaml(raw: string, entry: Entry, dsh: boolean, remove: boolean): string {
  const empty = dsh ? '[]' : '{}'
  const doc = parseDocument(raw.trim() ? raw : empty, { prettyErrors: false })
  if (raw === empty && (isMap(doc.contents) || isSeq(doc.contents))) doc.contents.flow = false
  if (doc.errors.length) throw Error('Invalid MCP YAML syntax.')
  let keys: (string | number)[] = ['mcp_servers', 'personae']
  if (dsh) {
    if (!isSeq(doc.contents)) throw Error('Expected a Dsh YAML patch list.')
    // Dsh replaces the entire config at each matching patch. Edit the last override.
    const index = doc.contents.items.findLastIndex(
      (item) => isMap(item) && String(item.get('id')) === 'mcp-manager' && item.has('config')
    )
    if (index < 0) {
      if (remove) return raw
      doc.add({ id: 'mcp-manager', config: { servers: { personae: entry } } })
      return doc.toString({ lineWidth: 0 })
    }
    keys = [index, 'config', 'servers', 'personae']
  } else if (!isMap(doc.contents)) throw Error('Expected a Hermes YAML mapping.')
  for (let i = 1; i < keys.length; i++) {
    const parent = doc.getIn(keys.slice(0, i))
    if (parent !== undefined && !isMap(parent)) throw Error('Invalid YAML section')
  }
  const old = doc.getIn(keys)
  if (old !== undefined && !isMap(old)) throw Error('Invalid YAML personae entry')
  const current = isMap(old) ? old.toJSON() : undefined
  const next = change(current, entry, remove)
  if (isDeepStrictEqual(current, next)) return raw
  if (!next) {
    doc.deleteIn(keys)
    if (dsh && isSeq(doc.contents)) {
      const patch = doc.contents.items[Number(keys[0])]
      if (
        !doc.contents.items
          .slice(0, Number(keys[0]))
          .some((item) => isMap(item) && String(item.get('id')) === 'mcp-manager') &&
        isMap(patch) &&
        isDeepStrictEqual(patch.toJSON(), { id: 'mcp-manager', config: { servers: {} } })
      )
        doc.delete(keys[0])
    }
  } else if (!current) doc.setIn(keys, next)
  else {
    for (const [key, value] of Object.entries(next)) {
      if (!isDeepStrictEqual(current[key], value)) doc.setIn([...keys, key], value)
    }
  }
  return doc.toString({ lineWidth: 0 })
}

function profile(
  bin: string,
  path: string,
  skillRoot: string,
  initial: string,
  edit: (raw: string, remove: boolean) => string
): HarnessAdapter {
  const update = (raw: string): string => edit(raw, false)
  return {
    bin,
    path,
    initial,
    update,
    skillPath: skillRoot ? join(skillRoot, 'skills', 'personae', 'SKILL.md') : '',
    snippet: update(initial).trim(),
    remove: (raw) => edit(raw, true)
  }
}

export function clientProfiles(
  command: string,
  script: string
): Record<ExtraClient | 'claude', HarnessAdapter> {
  const home = homedir()
  const env = { ELECTRON_RUN_AS_NODE: '1' }
  const stdio = { command, args: [script], env }
  const dsh = { transport: 'stdio', ...stdio, enabled: true, toolCallTimeoutMs: 120000 }
  const xdg = process.env.XDG_CONFIG_HOME || join(home, '.config')
  const opencode = join(xdg, 'opencode')
  const json = join(opencode, 'opencode.json')
  const jsonc = json + 'c'
  const dshHome = process.env.DSH_HOME || join(home, '.dsh')
  const pi = process.env.PI_CODING_AGENT_DIR || join(home, '.pi', 'agent')
  const hermes = process.env.HERMES_HOME || join(home, '.hermes')
  const cursor = join(home, '.cursor')
  const agy = join(home, '.gemini', 'config')
  const qwen = join(home, '.qwen')
  const copilot = process.env.COPILOT_HOME || join(home, '.copilot')
  const code =
    process.platform === 'win32'
      ? process.env.APPDATA || join(home, 'AppData', 'Roaming')
      : process.platform === 'darwin'
        ? join(home, 'Library', 'Application Support')
        : xdg
  const clawState =
    process.env.OPENCLAW_STATE_DIR || join(process.env.OPENCLAW_HOME || home, '.openclaw')
  const claw = process.env.OPENCLAW_CONFIG_PATH || join(clawState, 'openclaw.json')
  const kimi = process.env.KIMI_CODE_HOME || join(home, '.kimi-code')
  // The archived Python CLI kept skills in ~/.kimi even when KIMI_SHARE_DIR moved.
  const legacy = join(home, '.kimi')
  const oldKimi =
    !process.env.KIMI_CODE_HOME &&
    !existsSync(kimi) &&
    (process.env.KIMI_SHARE_DIR || existsSync(legacy))
  const kimiRoot = oldKimi ? process.env.KIMI_SHARE_DIR || legacy : kimi

  function server(
    bin: string,
    path: string,
    skillRoot: string,
    entry: Entry = stdio,
    section = 'mcpServers',
    syntax: Syntax = 'json'
  ): HarnessAdapter {
    const keys = [...section.split('.'), 'personae']
    return profile(bin, path, skillRoot, '{}', (raw, remove) =>
      editJson(raw, keys, entry, syntax, remove)
    )
  }
  return {
    claude: server(
      'claude',
      join(process.env.CLAUDE_CONFIG_DIR || home, '.claude.json'),
      process.env.CLAUDE_CONFIG_DIR || join(home, '.claude'),
      { type: 'stdio', ...stdio }
    ),
    dsh: profile(
      'dsh',
      join(dshHome, 'profiles', 'web', 'cordis.patch.yml'),
      dshHome,
      '[]',
      (raw, remove) => editYaml(raw, dsh, true, remove)
    ),
    pi: server('pi', join(pi, 'mcp.json'), pi, { ...stdio, enabled: true }),
    opencode: server(
      'opencode',
      process.env.OPENCODE_CONFIG || (existsSync(jsonc) ? jsonc : json),
      opencode,
      {
        type: 'local',
        command: [command, script],
        environment: env,
        enabled: true,
        timeout: 120000
      },
      'mcp',
      'jsonc'
    ),
    openclaw: server(
      'openclaw',
      claw,
      process.env.OPENCLAW_STATE_DIR || dirname(claw),
      stdio,
      'mcp.servers',
      'json5'
    ),
    openclawNode: server(
      'openclaw',
      claw,
      '',
      {
        ...stdio,
        args: [script, '--discovery-only'],
        toolFilter: { include: ['doctor', 'list_identities'] }
      },
      'nodeHost.mcp.servers',
      'json5'
    ),
    hermes: profile('hermes', join(hermes, 'config.yaml'), hermes, '{}', (raw, remove) =>
      editYaml(raw, stdio, false, remove)
    ),
    cursor: server('cursor', join(cursor, 'mcp.json'), cursor),
    kimi: server('kimi', join(kimiRoot, 'mcp.json'), oldKimi ? legacy : kimi),
    antigravity: server('agy', join(agy, 'mcp_config.json'), agy),
    copilot: server('copilot', join(copilot, 'mcp-config.json'), copilot, {
      type: 'local',
      ...stdio,
      tools: ['*']
    }),
    vscode: server(
      'code',
      join(code, 'Code', 'User', 'mcp.json'),
      join(home, '.copilot'),
      { type: 'stdio', ...stdio },
      'servers',
      'jsonc'
    ),
    qwen: server('qwen', join(qwen, 'settings.json'), qwen)
  }
}
