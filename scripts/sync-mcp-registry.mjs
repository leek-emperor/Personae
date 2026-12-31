#!/usr/bin/env node
/**
 * Keeps the public npm launcher and MCP Registry metadata in lockstep with
 * the desktop application's release version. The launcher deliberately runs
 * the same dependency-free stdio server as the packaged app; it connects to a
 * separately installed, already running Personae application via its bridge.
 */
import { createHash } from 'node:crypto'
import { format } from 'prettier'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  catalog,
  batchNames,
  collectArgs,
  planNames,
  queryNames,
  triggerNames
} from '../packages/personae-mcp/catalog.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const version = pkg.version
const registryName = 'io.github.leek-emperor/personae'
const packageName = '@leek-emperor/personae-mcp'
const packageDir = join(root, 'packages', 'personae-mcp')

mkdirSync(packageDir, { recursive: true })
const check = process.argv.includes('--check')
function syncFile(path, content) {
  if (!check) return writeFileSync(path, content)
  if (readFileSync(path, 'utf8').replaceAll('\r\n', '\n') !== content.replaceAll('\r\n', '\n'))
    throw Error('Stale ' + path + '. Run npm run mcp:sync.')
}
syncFile(join(packageDir, 'LICENSE'), readFileSync(join(root, 'LICENSE'), 'utf8'))

syncFile(
  join(packageDir, 'package.json'),
  JSON.stringify(
    {
      name: packageName,
      version,
      description: 'Local MCP server, CLI and JavaScript SDK for the Personae browser.',
      license: 'MIT',
      author: pkg.author,
      repository: pkg.repository,
      homepage: pkg.homepage,
      bugs: pkg.bugs,
      type: 'module',
      mcpName: registryName,
      bin: { 'personae-mcp': 'mcp-server.mjs', personae: 'cli.mjs' },
      exports: { types: './client.d.mts', import: './client.mjs', default: './client.mjs' },
      files: ['*.mjs', 'skills/personae/SKILL.md', '*.d.mts', 'README.md', 'LICENSE'],
      engines: { node: '>=20' },
      keywords: [
        'mcp',
        'model-context-protocol',
        'browser-automation',
        'multi-identity',
        'personae'
      ]
    },
    null,
    2
  ) + '\n'
)

syncFile(
  join(root, 'server.json'),
  JSON.stringify(
    {
      $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
      name: registryName,
      title: 'Personae',
      description:
        'Control specific, already-open account-isolated Personae browser identities with MCP.',
      repository: { url: 'https://github.com/leek-emperor/Personae', source: 'github' },
      version,
      packages: [
        {
          registryType: 'npm',
          identifier: packageName,
          version,
          transport: { type: 'stdio' }
        }
      ]
    },
    null,
    2
  ) + '\n'
)

// Keep the installed guide, compact MCP help and embedded model in sync.
const skillPath = join(packageDir, 'skills/personae/SKILL.md')
const skill = readFileSync(skillPath, 'utf8').replaceAll('\r\n', '\n')
const rules = skill.match(/<!-- shared -->\n([\s\S]*?)\n<!-- \/shared -->/)?.[1]
if (!rules) throw Error('Missing Personae browser rules')
const index = catalog
  .map(({ name, inputSchema }) => {
    const fields = Object.keys(inputSchema.properties).map(
      (k) => k + (inputSchema.required.includes(k) ? '' : '?')
    )
    return '- `' + name + '(' + fields.join(', ') + ')`'
  })
  .join('\n')
const marker = '## Command reference'
syncFile(
  skillPath,
  skill.split(marker)[0].trimEnd() +
    '\n\n' +
    marker +
    ' · ' +
    version +
    '\n\n<!-- catalog ' +
    createHash('sha256').update(JSON.stringify(catalog)).digest('hex') +
    ' -->' +
    '\n\nGenerated from the catalog. Optional fields end in ?.\n\n' +
    index +
    '\n'
)
syncFile(
  join(root, 'packages/personae-harness/src/browser-rules.mts'),
  await format(
    '// Generated from the shared section of personae/SKILL.md by mcp:sync.\nexport const browserRules = ' +
      JSON.stringify(rules),
    { parser: 'typescript', singleQuote: true, semi: false, printWidth: 100 }
  )
)

// Generate input typings so new commands cannot drift across clients.
function tsType(schema) {
  if (schema.enum) return schema.enum.map((v) => JSON.stringify(v)).join(' | ')
  if (schema.anyOf) return schema.anyOf.map(tsType).join(' | ')
  if (schema.type === 'integer') return 'number'
  if (schema.type === 'array') return 'Array<' + tsType(schema.items) + '>'
  if (schema.type !== 'object') return schema.type
  if (!schema.properties || !Object.keys(schema.properties).length) {
    return (
      'Record<string, ' +
      (schema.additionalProperties === false
        ? 'never'
        : schema.additionalProperties
          ? tsType(schema.additionalProperties)
          : 'unknown') +
      '>'
    )
  }
  return (
    '{ ' +
    Object.entries(schema.properties)
      .map(([k, v]) => k + (schema.required.includes(k) ? '' : '?') + ': ' + tsType(v))
      .join(', ') +
    ' }'
  )
}
const fields = catalog
  .map(({ name, inputSchema }) => {
    if (name === 'act') return '  act: Batch | Plan'
    if (name === 'run_scenario')
      return '  run_scenario: {runId:string} & ({scenario: Scenario} | {name: string, roles?: Scenario["roles"], inputs?: Scenario["inputs"]})'
    if (name === 'save_scenario') return '  save_scenario: {scenario: Omit<Scenario, "inputs">}'
    if (name === 'parallel') return '  parallel: Parallel'
    if (name === 'save_query')
      return '  save_query: { identity: string, target: string, commands: QueryStep[] }'
    return '  ' + name + ': ' + tsType(inputSchema)
  })
  .join('\n')
const names = (list) => list.map((name) => "'" + name + "'").join(' | ')
const parallel = catalog.find((tool) => tool.name === 'parallel').inputSchema
const scenario = catalog.find((tool) => tool.name === 'save_scenario').inputSchema.properties
  .scenario
const interactions = planNames.filter((name) => !queryNames.includes(name))
syncFile(
  join(packageDir, 'commands.d.mts'),
  `// Generated by pnpm mcp:sync. Edit catalog.mjs instead.
export interface Commands {
${fields}
}
type CollectFields = ${tsType(collectArgs)}
export type CollectArgs = CollectFields & (
  | { pages?: never }
  | Required<Pick<CollectFields, 'pages' | ${names(collectArgs.dependentRequired.pages)}>>
)
export type QueryStep =
  | { name: 'get_text', args: { ref: string }, as: string }
  | { name: 'get_url', as: string }
  | { name: 'collect', args: Omit<CollectArgs, 'pages'> & { pages?: never }, as: string }
type Interaction = ${names(interactions)}
type StepArgs<K extends Interaction | 'get_text'> = Omit<Commands[K], 'identity' | 'target' | 'frame'>
export type PlanStep =
  | { [K in Interaction]: { name: K, args: StepArgs<K>, expect?: K extends ${names(triggerNames)} ? Record<string, { selector: string }> : never } }[Interaction]
  | { name: 'get_text', args?: StepArgs<'get_text'>, as: string, when?: never }
  | { name: 'get_text', args: { ref: string }, as: string, when: string }
  | { name: 'get_url', as: string }
  | { name: 'collect', args: CollectArgs, as: string }
export type Plan = { identity: string, target: string, mode: 'plan', runId?: string, timeoutMs?: number } & (
  | { commands: PlanStep[], frame?: string, templateId?: never, params?: never }
  | { templateId: string, params?: Record<string, string>, commands?: never, frame?: never }
)
type ParallelOptions = ${tsType({ ...parallel, properties: Object.fromEntries(Object.entries(parallel.properties).filter(([key]) => !['commands', 'params', 'templateId'].includes(key))) })}
type ParallelStep = PlanStep & { args?: { snapshotId?: never } }
type ParallelRead = Exclude<ParallelStep, { name: ${names(triggerNames)} | 'hover' | 'scroll' | 'collect' }> | Extract<QueryStep, { name: 'collect' }>
export type Parallel = ParallelOptions & (
  | { commands: ParallelRead[], templateId?: never, params?: never }
  | { commands: ParallelStep[], runId: string, targets: Record<string, string>, templateId?: never, params?: never }
  | { templateId: string, params?: Record<string, string>, commands?: never }
)
export type Batch = { identity: string, target?: string, frame?: string, mode?: never,
  commands: Array<{ name: ${names(batchNames)}, args?: Record<string, unknown> } | string> }
export type Scenario = ${tsType(scenario)}
export type ToolName = keyof Commands
`
)

console.log(`${check ? 'Checked' : 'Synced'} ${packageName} and ${registryName} at v${version}`)
