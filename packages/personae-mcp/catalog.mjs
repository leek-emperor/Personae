// MCP schemas, CLI flags and SDK validation all originate here.
const str = { type: 'string' }
const bool = { type: 'boolean' }
const num = { type: 'number' }
const identity = { ...str, description: 'Identity ID or unique name' }
const target = { ...str, description: 'Tab or popup ID. Defaults to active tab.' }
const frame = { ...str, description: 'Iframe CSS selector. Chain nested frames with >>' }
const snapshotId = { ...str, description: 'Required for @eN references' }
const page = { identity, target, frame }
const timeoutMs = { type: 'integer', minimum: 1, maximum: 90000 }
export const planLimits = Object.freeze({
  maxSteps: 200,
  maxPages: 100,
  timeoutMs: timeoutMs.maximum
})
export const parallelLimits = Object.freeze({
  maxIdentities: 50,
  maxConcurrency: 8,
  defaultConcurrency: 4
})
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
const object = (properties, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false
})
const selector = { ...str, minLength: 1, maxLength: 1024 }
const attribute = { ...str, pattern: '^(?:id|data-[a-z0-9_-]{1,63})$' }
const fieldValue = { ...str, maxLength: 128 }
export const collectArgs = object(
  {
    rows: selector,
    key: attribute,
    reduce: { ...str, enum: ['countDistinct'] },
    where: object({ field: attribute, equals: fieldValue }),
    pages: object({
      next: selector,
      cursor: selector,
      end: selector,
      max: { type: 'integer', minimum: 1, maximum: planLimits.maxPages }
    }),
    version: selector,
    total: selector
  },
  ['rows', 'key', 'reduce']
)
collectArgs.dependentRequired = { pages: ['version', 'total'] }

export const queryNames = ['get_text', 'get_url', 'collect']
export const triggerNames = ['click', 'fill', 'press', 'select']
export const planNames = [...queryNames, ...triggerNames, 'hover', 'scroll', 'wait_for']
const label = { ...str, pattern: '^[A-Za-z][A-Za-z0-9_]{0,63}$' }
const keyId = { ...str, pattern: '^[a-zA-Z0-9_-]{1,128}$' }
const expect = { type: 'object', additionalProperties: object({ selector }) }
const args = { type: 'object' }
const step = (names) =>
  object({ name: { ...str, enum: names }, args, as: label, when: label, expect }, ['name'])
const commands = {
  type: 'array',
  minItems: 1,
  maxItems: planLimits.maxSteps,
  items: { anyOf: [step([...batchNames, 'collect']), str] }
}
const identityIds = {
  type: 'array',
  items: keyId,
  minItems: 1,
  maxItems: parallelLimits.maxIdentities,
  uniqueItems: true
}
const planOptions = {
  runId: keyId,
  timeoutMs,
  templateId: keyId,
  params: { type: 'object', additionalProperties: fieldValue }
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

tool(
  'Read',
  'watch_page',
  'Wait for a change on a pinned tab. Request visual frames only if needed.',
  {
    identity,
    target,
    since: str,
    timeoutMs,
    visual: bool
  },
  ['target']
)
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
  'Batch [{name,args}]. With mode=plan pin target, use commands or templateId and name reads with as. No implicit retries.',
  {
    ...page,
    commands,
    mode: { ...str, enum: ['plan'] },
    ...planOptions
  }
)
tool(
  'Workflows',
  'plan_receipt',
  'Check a plan before resuming. Do not retry writes blindly.',
  { identity, runId: keyId },
  ['runId']
)
tool(
  'Workflows',
  'parallel',
  'Run one plan on distinct identity IDs. Use commands or a saved templateId from the first identity. Interactions and pagination require runId and targets for every identity. No snapshot references.',
  {
    identities: identityIds,
    targets: {
      type: 'object',
      additionalProperties: str,
      description: 'Identity ID to stable tab ID'
    },
    concurrency: {
      type: 'integer',
      minimum: 1,
      maximum: parallelLimits.maxConcurrency,
      default: parallelLimits.defaultConcurrency
    },
    onError: { ...str, enum: ['continue', 'stop'], default: 'continue' },
    commands: { ...commands, items: step(planNames) },
    ...planOptions
  },
  ['identities']
)
tool(
  'Workflows',
  'parallel_status',
  'Check progress and per-identity receipts from the original client. No page data.',
  { runId: keyId },
  ['runId']
)
tool(
  'Workflows',
  'parallel_cancel',
  'Cancel this run or selected identities. Already dispatched actions cannot be undone.',
  { runId: keyId, identities: identityIds },
  ['runId']
)
tool(
  'Workflows',
  'save_query',
  'Save named read-only steps for this origin. Only collect.where.equals can use {{param}}.',
  {
    identity,
    target,
    commands: {
      ...commands,
      items: object({ name: { ...str, enum: queryNames }, args, as: label }, ['name', 'as'])
    }
  },
  ['target', 'commands']
)
tool('Workflows', 'list_queries', 'List saved queries and parameter names.', { identity })
tool('Workflows', 'delete_query', 'Remove a saved query.', { identity, templateId: keyId }, [
  'templateId'
])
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
    if (value.length > schema.maxItems) bad('exceeds ' + schema.maxItems + ' items')
    if (schema.uniqueItems && new Set(value).size !== value.length) bad('requires unique items')
    return value.forEach((v, i) => validate(v, schema.items, path + '[' + i + ']'))
  }
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) bad('expected an object')
    for (const key of schema.required ?? []) if (!Object.hasOwn(value, key)) bad('requires ' + key)
    if (schema.dependentRequired) {
      for (const [key, deps] of Object.entries(schema.dependentRequired)) {
        if (!Object.hasOwn(value, key)) continue
        for (const dep of deps) if (!Object.hasOwn(value, dep)) bad(key + ' requires ' + dep)
      }
    }
    for (const [key, v] of Object.entries(value)) {
      const sub = Object.hasOwn(schema.properties ?? {}, key)
        ? schema.properties[key]
        : schema.additionalProperties
      if (sub === false) bad('unknown argument ' + key)
      if (sub) validate(v, sub, path + '.' + key)
    }
    return
  }
  if (typeof value === 'string') {
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) bad('invalid format')
    if (value.length < schema.minLength || value.length > schema.maxLength) bad('invalid length')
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

function requireArg(condition, message) {
  if (!condition) throw Error('INVALID_ARGUMENT: ' + message)
}

const isRef = (value) => /^@?e\d+$/.test(value)
function checkLabel(value) {
  validate(value, label, 'name')
  requireArg(!Object.hasOwn(Object.prototype, value) && value !== 'prototype', 'reserved name')
}

function checkSelector(value) {
  validate(value, selector, 'selector')
  requireArg(
    value.trim() && !isRef(value.trim()) && !/{{|}}/.test(value),
    'expected a literal CSS selector'
  )
}

function validateCollect(input, saving) {
  validate(input, collectArgs, 'collect')
  const { rows, key, pages, version, total, where } = input
  requireArg(!saving || !pages, 'saved queries cannot paginate')
  for (const field of [key, where?.field]) {
    requireArg(!field || !/token|password|auth|cookie|secret/i.test(field), 'sensitive attribute')
  }
  for (const css of [rows, version, total, pages?.next, pages?.cursor, pages?.end]) {
    if (css !== undefined) checkSelector(css)
  }
  if (where && /{{|}}/.test(where.equals)) {
    const slot = /^{{([A-Za-z][A-Za-z0-9_]*)}}$/.exec(where.equals)
    requireArg(saving && slot, 'use {{param}} only as the entire saved where.equals value')
    checkLabel(slot[1])
  }
}

function validateParallel(input) {
  const { identities, targets = {}, commands } = input
  for (const [id, target] of Object.entries(targets)) {
    requireArg(identities.includes(id), 'target for unlisted identity')
    requireArg(
      target && target === target.trim() && !/^\d+$/.test(target),
      'expected a stable target ID'
    )
  }
  if (
    commands?.some(
      ({ name, args }) =>
        triggerNames.includes(name) || name === 'hover' || name === 'scroll' || args?.pages
    )
  ) {
    requireArg(input.runId, 'parallel writes and pagination require runId')
    requireArg(
      identities.every((id) => Object.hasOwn(targets, id)),
      'provide targets for every identity'
    )
  }
  // A shared plan has one command list. The desktop resolves each exact ID
  // and pins the corresponding tab before starting any worker.
  validateSteps({ ...input, mode: 'plan', identity: identities[0] }, false)
}

// Preflight the entire plan, including inactive branches, before any action.
function validateSteps(input, saving) {
  const plan = saving || input.mode === 'plan'
  if (plan) {
    if (!input.identities)
      requireArg(
        input.target && !/^\d+$/.test(input.target.trim()),
        'plan requires a stable target ID'
      )
    if (input.templateId) {
      requireArg(!input.commands && !input.frame, 'templateId excludes commands and frame')
      for (const key of Object.keys(input.params ?? {})) checkLabel(key)
      return
    }
    requireArg(!input.params, 'params requires templateId')
  } else {
    requireArg(
      !input.templateId && !input.params && !input.runId && !input.timeoutMs,
      'plan options require mode=plan'
    )
  }
  requireArg(input.commands, 'commands required')
  const outputs = new Set()
  let branches
  let hasSnapshot = false
  input.commands.forEach((step, index) => {
    const path = 'act step ' + (index + 1)
    if (typeof step === 'string') {
      requireArg(!plan, path + ' requires a structured command')
      if (/^snapshot(?:\s|$)/.test(step.trim())) hasSnapshot = true
      return
    }
    const { name, args: inner = {}, as, when, expect } = step
    try {
      requireArg(
        !Object.hasOwn(inner, 'identity') && !Object.hasOwn(inner, 'target'),
        'must use the outer identity and target'
      )
      if (plan) {
        requireArg(
          planNames.includes(name) && !Object.hasOwn(inner, 'frame'),
          'invalid plan command or frame override'
        )
        if (input.identities)
          requireArg(
            !Object.hasOwn(inner, 'snapshotId') && !isRef(String(inner.ref).trim()),
            'parallel does not support snapshot references'
          )
        if (queryNames.includes(name)) {
          checkLabel(as)
          requireArg(!outputs.has(as), 'duplicate output')
          outputs.add(as)
        } else requireArg(!as, 'as requires a read')
        if (when) {
          requireArg(!expect, 'branch reads cannot define expect')
          requireArg(
            name === 'get_text' && branches && Object.hasOwn(branches, when),
            'when requires a preceding expect and get_text'
          )
          checkSelector(inner.ref)
          requireArg(!inner.snapshotId, 'branch reads require CSS')
        } else {
          branches = expect
          if (expect) {
            requireArg(
              triggerNames.includes(name) && Object.keys(expect).length,
              'expect requires a trigger and at least one condition'
            )
            for (const [key, condition] of Object.entries(expect)) {
              checkLabel(key)
              checkSelector(condition.selector)
            }
          }
        }
        if (name === 'collect') return validateCollect(inner, saving)
        if (saving && name === 'get_text') {
          checkSelector(inner.ref)
          requireArg(!inner.snapshotId, 'saved reads require CSS')
        }
        if (name === 'press')
          requireArg(
            /^(?:[a-z0-9]|Enter|Tab|Backspace|Delete|Escape|Space|Home|End|Arrow(?:Up|Down|Left|Right))$/i.test(
              inner.key
            ),
            'unsupported key'
          )
      } else {
        requireArg(batchNames.includes(name) && !as && !when && !expect, 'requires mode=plan')
      }
      const args = { identity: input.identity, ...inner }
      if (input.frame && 'frame' in lookup(name).inputSchema.properties) args.frame ??= input.frame
      if (hasSnapshot && isRef(args.ref)) args.snapshotId ??= 'previous'
      validateArgs(name, args)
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
  if (isRef(args.ref) && !args.snapshotId)
    throw new Error('INVALID_ARGUMENT: include snapshotId with the ref')
  if (name === 'click' || name === 'fill') {
    const key = name === 'click' ? 'text' : 'label'
    if (Boolean(args[key]?.trim()) === Boolean(args.ref))
      throw Error('INVALID_ARGUMENT: ' + name + ' requires exactly one of ' + key + ' or ref')
  }
  if (name === 'wait_for' && !(args.text?.trim() || args.selector || args.url?.trim()))
    throw Error('INVALID_ARGUMENT: wait_for requires selector, text or url')
  if (name === 'watch_page')
    requireArg(!/^\d+$/.test(args.target.trim()), 'watch_page requires a stable target ID')
  if (name === 'parallel') validateParallel(args)
  if (name === 'act' || name === 'save_query') validateSteps(args, name === 'save_query')
}
