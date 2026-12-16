// MCP schemas, CLI flags, SDK validation and app chat all originate here.
const str = { type: 'string' }
const bool = { type: 'boolean' }
const num = { type: 'number' }
const identity = { ...str, description: 'Identity ID or unique name' }
const target = { ...str, description: 'Tab or popup ID. Defaults to active tab.' }
const frame = { ...str, description: 'CSS selector of the iframe' }
const snapshotId = { ...str, description: 'Required for @eN references' }
const page = { identity, target, frame }
const timeoutMs = { type: 'integer', minimum: 1 }
const commands = {
  type: 'array',
  minItems: 1,
  items: {
    anyOf: [
      {
        type: 'object',
        properties: { name: str, args: { type: 'object' } },
        additionalProperties: false,
        required: ['name']
      },
      str
    ]
  }
}

export const catalog = []
function tool(group, name, description, properties = {}, required = []) {
  catalog.push({
    group,
    name,
    description,
    inputSchema: {
      type: 'object',
      properties,
      additionalProperties: false,
      required: Object.hasOwn(properties, 'identity') ? ['identity', ...required] : required
    }
  })
}

tool('Workspace', 'list_identities', 'Discover identity IDs and open windows. Start here.')
tool('Workspace', 'open_identity', 'Open or focus this identity.', { identity })
tool('Workspace', 'identity_stats', 'Inspect per-identity resource usage.', { identity })
tool('Workspace', 'check_account', 'Estimate sign-in state. Unknown means inconclusive.', {
  identity,
  target
})
tool('Workspace', 'list_tabs', 'Find tab IDs for a specific identity.', { identity })
tool('Workspace', 'create_tab', 'Open a new tab, optionally in the background.', {
  identity,
  url: str,
  background: bool
})
tool('Workspace', 'activate_tab', 'Focus a tab by ID.', { identity, target }, ['target'])
tool('Workspace', 'close_tab', 'Close a tab by ID.', { identity, target }, ['target'])

tool('Sessions', 'list_sessions', 'See current owners and queues.')
tool('Sessions', 'get_session_status', 'Check for pause or user intervention.', { identity })
tool(
  'Sessions',
  'acquire_session',
  'Reserve one identity. Ordinary actions also acquire automatically.',
  {
    identity,
    waitMs: { type: 'integer', minimum: 0, maximum: 60000 },
    ttlMs: { type: 'integer', minimum: 10000, maximum: 300000 }
  }
)
tool('Sessions', 'request_takeover', 'Pause for a person to handle login or approval.', {
  identity,
  reason: str
})
tool('Sessions', 'release_session', 'Release your lease after finishing.', { identity })

tool('Read', 'observe', 'Inspect the current page state.', page)
tool(
  'Read',
  'snapshot',
  'Read interactive elements. Pass a previous snapshot ID as since for a diff.',
  { ...page, compact: bool, since: str }
)
tool(
  'Read',
  'frame_snapshot',
  'Read an iframe by CSS selector.',
  { ...page, compact: bool, since: str },
  ['frame']
)
tool(
  'Read',
  'get_text',
  'Read a CSS selector or a snapshot reference.',
  { ...page, ref: str, snapshotId },
  ['ref']
)
tool('Read', 'get_url', 'Read the page URL.', { identity, target })
tool('Read', 'screenshot', 'Capture PNG. Omit path for inline image.', {
  identity,
  target,
  path: str
})
tool('Read', 'get_dialog', 'Read a pending browser dialog.', { identity, target })

tool('Interact', 'navigate', 'Go to an HTTP(S) URL.', { identity, target, url: str }, ['url'])
tool('Interact', 'wait_for', 'Wait for a CSS selector, text or URL.', {
  ...page,
  selector: str,
  text: str,
  url: str,
  timeoutMs
})
tool('Interact', 'click', 'Click by visible text or a snapshot reference.', {
  ...page,
  text: str,
  ref: str,
  snapshotId
})
tool(
  'Interact',
  'fill',
  'Replace input text by label or snapshot reference.',
  { ...page, label: str, ref: str, snapshotId, text: str },
  ['text']
)
tool('Interact', 'press', 'Send a key such as Enter.', { ...page, key: str }, ['key'])
tool('Interact', 'scroll', 'Scroll by pixel deltas.', { ...page, x: num, y: num })
tool('Interact', 'hover', 'Hover over a CSS selector.', { ...page, selector: str }, ['selector'])
tool(
  'Interact',
  'select',
  'Choose a select option by value.',
  { ...page, selector: str, value: str },
  ['selector', 'value']
)
tool(
  'Interact',
  'handle_dialog',
  'Accept or dismiss a pending dialog.',
  { identity, target, accept: bool, text: str },
  ['accept']
)
tool(
  'Interact',
  'upload_file',
  'Choose a local file for a file input.',
  { ...page, selector: str, path: str },
  ['selector', 'path']
)
tool(
  'Interact',
  'download_file',
  'Click a download link and wait for the local save prompt.',
  { ...page, selector: str, timeoutMs },
  ['selector']
)

tool('Workflows', 'list_skills', 'Discover recorded workflows and parameters.', { identity })
tool(
  'Workflows',
  'get_skill',
  'Inspect steps and Markdown before running.',
  { identity, skillId: str },
  ['skillId']
)
tool(
  'Workflows',
  'run_skill',
  'Run a workflow with local confirmation. Optional from is one-based.',
  {
    identity,
    skillId: str,
    params: { type: 'object', additionalProperties: str },
    from: { type: 'integer', minimum: 1 }
  },
  ['skillId']
)
tool('Workflows', 'load_skill', 'Read batch syntax and usage guidance.', { section: str })
tool(
  'Workflows',
  'act',
  'Batch steps as [{name,args}] on one page. No implicit retries.',
  { ...page, commands },
  ['commands']
)
tool(
  'Workflows',
  'eval_js',
  'Evaluate JavaScript on this page with local permission.',
  { ...page, expression: str },
  ['expression']
)

export function lookup(name) {
  const tool = catalog.find((item) => item.name === name)
  if (!tool) throw new Error('UNKNOWN_TOOL: ' + name)
  return tool
}

// Validate the limited schema vocabulary above before issuing any side effect.
// The desktop remains authoritative for permissions and command semantics.
function validate(value, schema, path) {
  const bad = (message) => {
    throw new Error('INVALID_ARGUMENT: ' + path + ' ' + message)
  }
  if (schema.anyOf) {
    const match = schema.anyOf.find((s) => typeof value === s.type)
    if (!match) bad('expected a command object or string')
    return validate(value, match, path)
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value) || value.length < (schema.minItems ?? 0))
      bad('expected a nonempty array')
    return value.forEach((v, i) => validate(v, schema.items, path + '[' + i + ']'))
  }
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) bad('expected an object')
    for (const key of schema.required ?? []) if (!Object.hasOwn(value, key)) bad('requires ' + key)
    for (const [key, v] of Object.entries(value)) {
      const sub = Object.hasOwn(schema.properties ?? {}, key)
        ? schema.properties[key]
        : schema.additionalProperties
      if (sub === false) bad('unknown argument ' + key)
      if (sub) validate(v, sub, path + '.' + key)
    }
    return
  }
  if (schema.type === 'integer' ? !Number.isInteger(value) : typeof value !== schema.type)
    bad('expected ' + schema.type)
  if (
    typeof value === 'number' &&
    (!Number.isFinite(value) || value < schema.minimum || value > schema.maximum)
  )
    bad('out of range')
}

export function validateArgs(name, args) {
  validate(args, lookup(name).inputSchema, name)
  if (/^@?e\d+$/.test(args.ref) && !args.snapshotId)
    throw new Error('INVALID_ARGUMENT: include snapshotId with the ref')
}
