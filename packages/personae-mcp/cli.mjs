#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { createClient, catalog, version } from './client.mjs'
import { lookup } from './catalog.mjs'

const aliases = {
  'identity list': 'list_identities',
  open: 'open_identity',
  'tab list': 'list_tabs',
  'tab create': 'create_tab',
  'tab activate': 'activate_tab',
  'tab close': 'close_tab',
  'session list': 'list_sessions',
  'session acquire': 'acquire_session',
  'session release': 'release_session',
  'session status': 'get_session_status',
  'session takeover': 'request_takeover',
  'skill list': 'list_skills',
  'skill get': 'get_skill',
  'skill run': 'run_skill'
}

function kebab(value) {
  return value.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())
}

function help(tool) {
  if (tool) {
    const { properties, required } = tool.inputSchema
    const rows = Object.entries(properties).map(([key, prop]) => {
      const flag = (prop.type === 'boolean' ? '--[no-]' : '--') + kebab(key)
      return (
        '  ' +
        flag.padEnd(18) +
        (required.includes(key) ? 'required ' : 'optional ') +
        prop.type.padEnd(9) +
        (prop.description ?? '')
      )
    })
    return [
      'personae ' + tool.name + '   ' + tool.description,
      ...rows,
      'Use --args JSON or --stdin for a JSON argument object.'
    ].join('\n')
  }
  const rows = [
    'Personae ' + version,
    'personae <tool> [--identity ID] [--target ID] [--session ID] [--json]',
    'personae <tool> --help    personae schema [tool]    personae --version',
    'Pass flags in kebab-case or use --args JSON / --stdin. JSON output is compact with --json.',
    'Example: personae identity list → personae open --identity work → personae snapshot --identity work',
    'Use a distinct --session per task across shells. Default: PERSONAE_SESSION or parent process ID.'
  ]
  let last
  for (const item of catalog) {
    if (item.group !== last) rows.push('\n' + item.group)
    last = item.group
    const alias = Object.keys(aliases).find((k) => aliases[k] === item.name)
    rows.push('  ' + item.name.padEnd(22) + (alias ?? '').padEnd(19) + item.description)
  }
  return rows.join('\n')
}

function asTool(words) {
  const raw = words.join(' ')
  return lookup(Object.hasOwn(aliases, raw) ? aliases[raw] : raw.replaceAll('-', '_'))
}

async function main(argv) {
  if (!argv.length || ['--help', '-h'].includes(argv[0])) return console.log(help())
  if (argv[0] === '--version') return console.log(version)
  if (argv[0] === 'help') return console.log(help(argv.length > 1 ? asTool(argv.slice(1)) : null))
  if (argv[0] === 'schema')
    return console.log(JSON.stringify(argv.length > 1 ? asTool(argv.slice(1)) : catalog))
  const words = [argv.shift()]
  if (argv[0] && !argv[0].startsWith('-')) words.push(argv.shift())
  const tool = asTool(words)
  const options = {
    session: { type: 'string' },
    args: { type: 'string' },
    stdin: { type: 'boolean' },
    json: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' }
  }
  for (const [key, prop] of Object.entries(tool.inputSchema.properties)) {
    options[kebab(key)] = { type: prop.type === 'boolean' ? 'boolean' : 'string' }
    if (prop.type === 'boolean') options['no-' + kebab(key)] = { type: 'boolean' }
  }
  // parseArgs treats negative numbers as flags unless bound with '='.
  const flags = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (
      arg.startsWith('--') &&
      options[arg.slice(2)]?.type === 'string' &&
      /^-\d/.test(argv[i + 1])
    )
      flags.push(arg + '=' + argv[++i])
    else flags.push(arg)
  }
  const { values } = parseArgs({ args: flags, options })
  if (values.help) return console.log(help(tool))
  if (values.stdin && values.args !== undefined) throw new Error('Choose --stdin or --args.')
  const raw = values.stdin ? readFileSync(0, 'utf8') : values.args
  const args = raw === undefined ? {} : JSON.parse(raw)
  if (!args || typeof args !== 'object' || Array.isArray(args))
    throw new Error('Expected a JSON argument object.')
  for (const [key, prop] of Object.entries(tool.inputSchema.properties)) {
    const negated = values['no-' + kebab(key)]
    if (negated && values[kebab(key)] !== undefined) throw new Error('Conflicting flags for ' + key)
    const value = negated ? false : values[kebab(key)]
    if (value === undefined) continue
    if (Object.hasOwn(args, key)) throw new Error('Duplicate argument: ' + key)
    args[key] = ['string', 'boolean'].includes(prop.type) ? value : JSON.parse(value)
  }
  const clientId = values.session ?? process.env.PERSONAE_SESSION ?? 'cli-' + process.ppid
  if (!clientId.trim()) throw new Error('Provide a non-empty --session ID.')
  const client = createClient({ clientId, clientName: 'Personae CLI' })
  const data = await client.call(tool.name, args)
  console.log(JSON.stringify(data, null, values.json ? 0 : 2))
}

main(process.argv.slice(2)).catch((err) => {
  console.error(JSON.stringify({ error: err.message }))
  process.exitCode = 1
})
