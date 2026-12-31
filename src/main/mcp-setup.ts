import { clientProfiles, type HarnessAdapter } from './mcp-clients'
import type { Host, HostInfo, InstallResult, McpSetupInfo, SetupTarget } from '../preload/types'
import { createHash, randomUUID } from 'node:crypto'
import { app } from 'electron'
import { delimiter, dirname, join } from 'node:path'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, writeFile, mkdir, rename, rm, lstat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { agentBrowserPath, bridgeFilePath } from './agent-bridge'
import { spliceTomlSection } from './toml'

const SERVER_KEY = 'personae'

// 改名前用过的 key。安装时顺带清掉，否则 codex 里会残留一个指向
// 旧可执行文件路径的孤儿段，两个 server 同时注册且旧的必然连不上。
const LEGACY_SERVER_KEYS = ['multi_identity_browser', 'el_test_browser']

/**
 * MCP 脚本的落盘位置。
 *
 * 打包后 scripts/ 不在 asar 里（electron-builder 的 files 规则排除了源码），
 * 因此把脚本作为 extraResource 放到 resources/ 下；开发期回落到项目目录。
 */
export function mcpScriptPath(): string {
  const candidates = app.isPackaged
    ? [
        join(process.resourcesPath, 'mcp-server.mjs'),
        join(process.resourcesPath, 'scripts', 'mcp-server.mjs')
      ]
    : [join(app.getAppPath(), 'scripts', 'mcp-server.mjs')]

  for (const p of candidates) {
    if (existsSync(p)) return p
  }
  return candidates[0]
}

/**
 * 用作 MCP command 的运行时。
 *
 * 打包后 process.execPath 是 app 自己的二进制，配合 ELECTRON_RUN_AS_NODE=1
 * 就是一个可用的 Node，不依赖用户环境。
 */
export function nodeRuntimePath(): string {
  return process.execPath
}

export function codexConfigPath(): string {
  const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex')
  return join(codexHome, 'config.toml')
}

function buildCodexToml(runtime: string, script: string): string {
  return [
    `[mcp_servers.${SERVER_KEY}]`,
    `command = ${JSON.stringify(runtime)}`,
    `args = [${JSON.stringify(script)}]`,
    `startup_timeout_sec = 20`,
    `tool_timeout_sec = 120`,
    ``,
    `[mcp_servers.${SERVER_KEY}.env]`,
    // 让 app 的二进制以纯 Node 模式运行脚本，而不是启动 GUI
    `ELECTRON_RUN_AS_NODE = "1"`
  ].join('\n')
}

// Recognize the exact template, including after the app moves. Leave unrelated
// or customized sections intact so that removal cannot orphan extra TOML keys.
function managedCodexBlock(raw: string): string | undefined {
  const start = raw.search(/^\[mcp_servers\.personae\]\r?$/m)
  if (start < 0) return
  const section = raw.slice(start)
  const [, command, args] = section.split(/\r?\n/, 3)
  if (!command?.startsWith('command = ') || !args?.startsWith('args = ')) return
  const runtime = JSON.parse(command.slice(10))
  const [script] = JSON.parse(args.slice(7))
  if (
    typeof runtime !== 'string' ||
    typeof script !== 'string' ||
    !/[\\/]mcp-server\.mjs$/.test(script)
  )
    return
  const block = buildCodexToml(runtime, script).replaceAll(
    '\n',
    section.startsWith('[mcp_servers.personae]\r\n') ? '\r\n' : '\n'
  )
  if (!section.startsWith(block)) return
  const rest = section
    .slice(block.length)
    .split(/\r?\n/)
    .find((line) => line.trim() && !line.trim().startsWith('#'))
  if (rest && (!rest.trim().startsWith('[') || rest.trim().startsWith('[mcp_servers.personae.')))
    return
  return block
}

const quote = (value: string): string =>
  process.platform === 'win32'
    ? JSON.stringify(value).replaceAll('\\\\', '\\')
    : "'" + value.replaceAll("'", "'\\''") + "'"

function bundledSkill(): Promise<string> {
  return readFile(
    join(
      app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'packages', 'personae-mcp'),
      'skills',
      'personae',
      'SKILL.md'
    ),
    'utf8'
  )
}

function adapters(): Record<Host, HarnessAdapter> {
  const command = nodeRuntimePath()
  const script = mcpScriptPath()
  const toml = buildCodexToml(command, script)
  const profiles = clientProfiles(command, script)
  return {
    codex: {
      bin: 'codex',
      path: codexConfigPath(),
      initial: '',
      snippet: toml,
      skillPath: join(homedir(), '.agents', 'skills', 'personae', 'SKILL.md'),
      update(raw) {
        for (const key of LEGACY_SERVER_KEYS) raw = spliceTomlSection(raw, key, null)
        const previous = managedCodexBlock(raw)
        if (previous)
          return raw.replace(previous, () =>
            toml.replaceAll('\n', previous.includes('\r\n') ? '\r\n' : '\n')
          )
        if (/^\s*\[\s*mcp_servers\s*\.\s*["']?personae["']?\s*[.\]]/m.test(raw))
          throw Error('Custom personae section detected. Merge the TOML snippet manually.')
        return (raw.trim() ? raw.trimEnd() + '\n\n' : '') + toml + '\n'
      },
      remove: (raw) => raw.replace(managedCodexBlock(raw) ?? '', '')
    },
    ...profiles,
    claude: {
      ...profiles.claude,
      snippet: `claude mcp add --scope user personae --env ELECTRON_RUN_AS_NODE=1 -- ${quote(command)} ${quote(script)}`
    }
  }
}

const digest = (value: string): string => createHash('sha256').update(value).digest('hex')
const fingerprint = (value: string | undefined): string =>
  value === undefined ? 'missing' : digest(value)

async function readLocal(path: string): Promise<string | undefined> {
  try {
    if (!(await lstat(path)).isFile()) throw Error('Please configure linked files manually')
    return await readFile(path, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw e
  }
}

// Backups may contain unrelated account credentials. Keep them outside skill
// search paths, and accept only the exact before/after pair for this host.
function receiptPath(key: Host, kind: SetupTarget, path: string): string {
  return join(app.getPath('userData'), 'mcp-backups', key + '-' + kind + '-' + digest(path))
}
async function recovery(receipt: string, current: string | undefined): Promise<string | undefined> {
  const record = await readLocal(receipt)
  if (!record) return
  const [after, before] = record.split('\n')
  if (after !== fingerprint(current) || !/^[a-f0-9]{64}$/.test(before)) return
  const backup = await readLocal(join(dirname(receipt), before + '.bak'))
  if (backup !== undefined && digest(backup) === before) return backup
  return undefined
}

const privateFile = { flag: 'wx', mode: 0o600 }
async function replace(
  path: string,
  current: string | undefined,
  next: string | undefined
): Promise<void> {
  if (current === undefined && next !== undefined) {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await writeFile(path, next, privateFile)
    return
  }
  const temp = path + '.tmp-' + randomUUID()
  try {
    if (next !== undefined) await writeFile(temp, next, privateFile)
    if ((await readLocal(path)) !== current)
      throw Error('File changed during setup. Refresh and try again.')
    if (next === undefined) await rm(path)
    else await rename(temp, path)
  } finally {
    await rm(temp, { force: true }).catch(() => {})
  }
}

async function backupBefore(
  receipt: string,
  raw: string,
  next: string | undefined
): Promise<string> {
  await mkdir(dirname(receipt), { recursive: true, mode: 0o700 })
  const before = digest(raw)
  const path = join(dirname(receipt), before + '.bak')
  const previous = await readLocal(path)
  if (previous === undefined) await writeFile(path, raw, privateFile)
  else if (previous !== raw) throw Error('Invalid configuration backup')
  await replace(receipt, await readLocal(receipt), fingerprint(next) + '\n' + before)
  return path
}

const changing = new Set<string>()
export async function changeHost(
  key: Host,
  kind: SetupTarget,
  op: 'install' | 'remove' | 'restore',
  expected?: string
): Promise<InstallResult> {
  const profiles = adapters()
  if (
    typeof key !== 'string' ||
    !Object.hasOwn(profiles, key) ||
    (kind !== 'config' && kind !== 'skill')
  )
    throw Error('Unsupported MCP client')
  const profile = profiles[key]
  const path = kind === 'skill' ? profile.skillPath : profile.path
  if (!path) throw Error('Unsupported setup target')
  if (changing.has(path)) throw Error('Setup in progress')
  changing.add(path)
  try {
    const raw = await readLocal(path)
    if (expected !== undefined && raw !== expected) throw Error('Skill changed during update')
    const receipt = receiptPath(key, kind, path)
    let next: string | undefined
    if (op === 'restore') {
      next = await recovery(receipt, raw)
      if (next === undefined)
        throw Error('Backup unavailable or file changed. Refresh and check your configuration.')
    } else if (op === 'remove') {
      if (raw === undefined) return { ok: true, path, action: 'unchanged' }
      if (kind === 'skill' ? raw !== (await bundledSkill()) : profile.update(raw) !== raw)
        throw Error('The installed entry has changed. Check your configuration.')
      next = kind === 'skill' ? undefined : profile.remove(raw)
    } else {
      if (!existsSync(mcpScriptPath())) throw Error('Missing Personae MCP server')
      next = kind === 'skill' ? await bundledSkill() : profile.update(raw ?? profile.initial)
    }
    if (raw === next) return { ok: true, path, action: 'unchanged' }
    const backup = raw === undefined ? undefined : await backupBefore(receipt, raw, next)
    await replace(path, raw, next)
    if (kind === 'skill') {
      const marker = receipt + '.managed'
      await mkdir(dirname(marker), { recursive: true, mode: 0o700 })
      if (op === 'install' && next) await replace(marker, await readLocal(marker), digest(next))
      else if (op === 'restore') await replace(marker, await readLocal(marker), 'restored')
      else await rm(marker, { force: true })
    }
    if (op === 'restore' || raw === undefined) await rm(receipt, { force: true }).catch(() => {})
    const action =
      op === 'remove'
        ? 'removed'
        : op === 'restore'
          ? 'restored'
          : raw === undefined
            ? 'created'
            : 'updated'
    return { ok: true, path, action, backup }
  } catch (e) {
    return {
      ok: false,
      path,
      action: 'unchanged',
      error:
        e instanceof SyntaxError
          ? 'Invalid client configuration'
          : e instanceof Error
            ? e.message
            : String(e)
    }
  } finally {
    changing.delete(path)
  }
}

// Track exact installed bytes. A user edit, deleted file or symlink opts out.
export async function refreshManagedSkills(): Promise<void> {
  const profiles = adapters()
  for (const key of Object.keys(profiles) as Host[]) {
    const path = profiles[key].skillPath
    if (!path) continue
    try {
      const raw = await readLocal(path)
      if (!raw) continue
      const receipt = receiptPath(key, 'skill', path)
      const installed = await readLocal(receipt + '.managed')
      const legacy = 'd3e20fd3fabf84ddc5f2fea375859909006c03b83549a8d6fb446ebd2aeae4cf'
      if (digest(raw) !== (installed ?? legacy)) {
        if (!installed && raw === (await bundledSkill())) {
          await mkdir(dirname(receipt), { recursive: true, mode: 0o700 })
          await replace(receipt + '.managed', undefined, digest(raw))
        }
        continue
      }
      const result = await changeHost(key, 'skill', 'install', raw)
      if (!result.ok) console.warn('Skill update skipped', key)
    } catch {
      console.warn('Skill update unavailable', key)
    }
  }
}

export async function getMcpSetupInfo(): Promise<McpSetupInfo> {
  const profiles = adapters()
  const roots = [
    ...new Set([
      ...(process.env.PATH ?? '').split(delimiter),
      join(homedir(), '.local', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin'
    ])
  ].filter(Boolean)
  const extensions = process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : ['']
  const source = await bundledSkill().catch(() => undefined)
  const entries = await Promise.all(
    (Object.keys(profiles) as Host[]).map(async (key) => {
      const { path: configPath, skillPath: path, bin, snippet, update } = profiles[key]
      const [config, skillFile] = await Promise.all([
        readLocal(configPath).catch(() => undefined),
        path ? readLocal(path).catch(() => undefined) : undefined
      ])
      const [canRestore, canRestoreSkill] = await Promise.all([
        recovery(receiptPath(key, 'config', configPath), config)
          .then((v) => v !== undefined)
          .catch(() => false),
        path
          ? recovery(receiptPath(key, 'skill', path), skillFile)
              .then((v) => v !== undefined)
              .catch(() => false)
          : false
      ])
      let installed = false
      try {
        installed = config !== undefined && update(config) === config
      } catch {
        // Surface syntax problems on explicit setup, without sending the user's file to the UI.
      }
      const skill = !!source && skillFile === source
      const detected =
        config !== undefined ||
        roots.some((root) => extensions.some((ext) => existsSync(join(root, bin + ext))))
      const state: HostInfo = {
        detected,
        skill,
        path,
        configPath,
        installed,
        snippet,
        canRestore,
        canRestoreSkill,
        canRemoveSkill: skill
      }
      return [key, state] as const
    })
  )
  return {
    nodeRuntime: nodeRuntimePath(),
    scriptPath: mcpScriptPath(),
    scriptExists: existsSync(mcpScriptPath()),
    agentBrowser: agentBrowserPath(),
    skillText: source,
    customSnippet: profiles.claude.update('{}').trim(),
    hosts: Object.fromEntries(entries) as Record<Host, HostInfo>
  }
}

// Probe the shipped stdio server in its own process with the same environment
// as our launchers. No browser page or credential is read by this handshake.
export async function verifyMcp(): Promise<{ desktop: string; client: string; scenario: boolean }> {
  const input = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'doctor', arguments: {} }
  })
  const stdout = await new Promise<string>((resolve, reject) => {
    const child = execFile(
      nodeRuntimePath(),
      [mcpScriptPath()],
      {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PERSONAE_BRIDGE_FILE: bridgeFilePath() },
        timeout: 8000,
        windowsHide: true,
        maxBuffer: 256 * 1024
      },
      (error, output) => (error ? reject(Error('MCP_START_FAILED')) : resolve(output))
    )
    child.stdin?.on('error', () => reject(Error('MCP_STDIN_FAILED')))
    child.stdin?.end(input + '\n')
  })
  const packet = JSON.parse(stdout.trim())
  if (packet.result?.isError || !packet.result?.content?.[0]?.text)
    throw Error('BRIDGE_UNREACHABLE')
  const data = JSON.parse(packet.result.content[0].text)
  if (!data.connected) throw Error('BRIDGE_UNREACHABLE')
  return {
    desktop: data.desktopVersion,
    client: data.clientVersion,
    scenario: data.capabilities?.scenario === 1
  }
}
