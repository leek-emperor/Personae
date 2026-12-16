// MCP schemas, CLI flags, SDK validation and app chat all originate here.
const str = { type: 'string' }
const bool = { type: 'boolean' }
const num = { type: 'number' }
const identity = { ...str, description: 'Identity ID or unique name' }
const target = { ...str, description: 'Tab or popup ID. Defaults to active tab.' }
const frame = { ...str, description: 'Iframe CSS selector. Chain nested frames with >>' }
const snapshotId = { ...str, description: 'Required for @eN references' }
const page = { identity, target, frame }
const timeoutMs = { type: 'integer', minimum: 1, maximum: 90000 }
export const batchNames = [
  'navigate',
  'snapshot',
  'get_url',
  'get_text',
  'observe',
  'wait_for',
  'frame_snapshot',
  'scroll',
  'fill',
  'select',
  'press',
  'hover',
  'click'
]
const commands = {
  type: 'array',
  minItems: 1,
  maxItems: 200,
  items: {
    anyOf: [
      {
        type: 'object',
        properties: { name: { ...str, enum: batchNames }, args: { type: 'object' } },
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

tool('Workspace', 'doctor', 'Check the desktop connection and versions without opening any pages.')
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
tool('Read', 'get_text', 'Read page text, a CSS selector or a snapshot reference.', {
  ...page,
  ref: str,
  snapshotId
})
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
    if (value.length > schema.maxItems) bad('exceeds ' + schema.maxItems + ' steps')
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
  if (schema.enum && !schema.enum.includes(value)) bad('must be one of ' + schema.enum.join(', '))
  if (schema.type === 'integer' ? !Number.isInteger(value) : typeof value !== schema.type)
    bad('expected ' + schema.type)
  if (
    typeof value === 'number' &&
    (!Number.isFinite(value) || value < schema.minimum || value > schema.maximum)
  )
    bad('out of range')
}

// Reject a malformed later step before starting an earlier action. The desktop
// validates again after translating legacy commands and resolving the target.
function validateBatch(args) {
  let hasSnapshot = false
  args.commands.forEach((step, index) => {
    if (typeof step === 'string') {
      if (/^snapshot(?:\s|$)/.test(step.trim())) hasSnapshot = true
      return
    }
    const { name, args: inner = {} } = step
    const path = 'act step ' + (index + 1)
    if (Object.hasOwn(inner, 'identity') || Object.hasOwn(inner, 'target'))
      throw Error('INVALID_ARGUMENT: ' + path + ' must use the outer identity and target')
    const input = { identity: args.identity, ...inner }
    if (args.frame && 'frame' in lookup(name).inputSchema.properties) input.frame ??= args.frame
    if (hasSnapshot && /^@?e\d+$/.test(input.ref)) input.snapshotId ??= 'previous'
    try {
      validateArgs(name, input)
    } catch (error) {
      throw Error(
        'INVALID_ARGUMENT: ' + path + ' ' + error.message.replace(/^INVALID_ARGUMENT: /, '')
      )
    }
    if (['snapshot', 'observe', 'frame_snapshot'].includes(name)) hasSnapshot = true
  })
}

export function validateArgs(name, args) {
  validate(args, lookup(name).inputSchema, name)
  for (const key of ['identity', 'target', 'frame', 'ref', 'selector', 'snapshotId', 'skillId']) {
    if (args[key] !== undefined && !args[key].trim())
      throw Error('INVALID_ARGUMENT: ' + name + ' requires nonempty ' + key)
  }
  if (/^@?e\d+$/.test(args.ref) && !args.snapshotId)
    throw new Error('INVALID_ARGUMENT: include snapshotId with the ref')
  if (name === 'click' || name === 'fill') {
    const key = name === 'click' ? 'text' : 'label'
    if (Boolean(args[key]?.trim()) === Boolean(args.ref))
      throw Error('INVALID_ARGUMENT: ' + name + ' requires exactly one of ' + key + ' or ref')
  }
  if (name === 'wait_for' && !(args.text?.trim() || args.selector || args.url?.trim()))
    throw Error('INVALID_ARGUMENT: wait_for requires selector, text or url')
  if (name === 'act') validateBatch(args)
}
