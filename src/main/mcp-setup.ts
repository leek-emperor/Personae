import { clientProfiles, inspectClients } from './mcp-clients'
import type { ExtraClient } from '../preload/types'
import type { InstallResult } from '../preload/types'
import { randomUUID } from 'crypto'
import { app } from 'electron'
import { delimiter, dirname, join } from 'path'
import { execFile } from 'node:child_process'
import { existsSync } from 'fs'
import { readFile, writeFile, mkdir, rename, rm, lstat } from 'fs/promises'
import { homedir } from 'os'
import { agentBrowserPath, bridgeFilePath } from './agent-bridge'
import { spliceTomlSection } from './toml'

/**
 * 零依赖的 agent 接入配置。
 *
 * 核心问题：用户装了 codex，但机器上可能**没有 Node**，也没有 agent-browser。
 *
 * 两个依赖各自的解法：
 *   1. agent-browser  → 已捆绑在 resources/bin/，路径由 agentBrowserPath() 给出
 *   2. MCP 脚本的运行时 → 用 Electron 自带的 Node（ELECTRON_RUN_AS_NODE=1），
 *      即 process.execPath 本身就是一个完整的 Node 22 运行时，用户无需另装
 *
 * 于是 codex 的配置写成：
 *   command = "<app 的 Electron 可执行文件>"
 *   args    = ["<mcp-server.mjs 绝对路径>"]
 *   env     = { ELECTRON_RUN_AS_NODE = "1" }
 */

export type McpSetupInfo = {
  /** 用作 command 的可执行文件（打包后即 app 自身的二进制） */
  nodeRuntime: string
  /** MCP 脚本绝对路径 */
  scriptPath: string
  /** 捆绑的 agent-browser 路径 */
  agentBrowser: string
  /** codex 配置文件路径 */
  codexConfigPath: string
  /** 要写入的 TOML 片段 */
  codexToml: string
  /** claude code 的等价命令 */
  claudeConfigPath: string
  claudeCommand: string
  /** 脚本是否就位 */
  scriptExists: boolean
}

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

function tomlEscape(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

export function buildCodexToml(): string {
  const runtime = tomlEscape(nodeRuntimePath())
  const script = tomlEscape(mcpScriptPath())
  return [
    `[mcp_servers.${SERVER_KEY}]`,
    `command = "${runtime}"`,
    `args = ["${script}"]`,
    `startup_timeout_sec = 20`,
    `tool_timeout_sec = 120`,
    ``,
    `[mcp_servers.${SERVER_KEY}.env]`,
    // 让 app 的二进制以纯 Node 模式运行脚本，而不是启动 GUI
    `ELECTRON_RUN_AS_NODE = "1"`
  ].join('\n')
}

export function getMcpSetupInfo(): McpSetupInfo {
  const script = mcpScriptPath()
  const runtime = nodeRuntimePath()
  const quote = (value: string): string =>
    process.platform === 'win32'
      ? JSON.stringify(value).replaceAll('\\\\', '\\')
      : "'" + value.replaceAll("'", "'\\''") + "'"
  return {
    nodeRuntime: runtime,
    scriptPath: script,
    agentBrowser: agentBrowserPath(),
    codexConfigPath: codexConfigPath(),
    codexToml: buildCodexToml(),
    claudeConfigPath: claudeConfigPath(),
    claudeCommand: `claude mcp add --scope user ${SERVER_KEY} --env ELECTRON_RUN_AS_NODE=1 -- ${quote(runtime)} ${quote(script)}`,
    scriptExists: existsSync(script)
  }
}

/**
 * 把配置写入 codex 的 config.toml。
 *
 * 幂等：若已存在同名 server 段，整段替换而不是重复追加。
 * 写入前备份原文件，避免破坏用户既有配置。
 */
export function installCodexConfig(): Promise<InstallResult> {
  return install(codexConfigPath(), (raw) => {
    const block = buildCodexToml()
    if (matchesCodex(raw) && !LEGACY_SERVER_KEYS.some((k) => raw.includes(`[mcp_servers.${k}]`)))
      return raw
    for (const key of LEGACY_SERVER_KEYS) raw = spliceTomlSection(raw, key, null)
    const next = spliceTomlSection(raw, SERVER_KEY, block)
    if (next !== raw || matchesCodex(raw)) return next
    if (/^\s*\[\s*mcp_servers\s*\.\s*["']?personae["']?\s*[.\]]/m.test(raw)) {
      throw Error('Custom personae section detected. Merge the TOML snippet manually.')
    }
    return (raw.trim() ? raw.trimEnd() + '\n\n' : '') + block + '\n'
  })
}

function matchesCodex(raw: string): boolean {
  return raw.replace(/\r\n/g, '\n').includes(buildCodexToml())
}

export async function isCodexConfigured(): Promise<boolean> {
  try {
    return matchesCodex(await readFile(codexConfigPath(), 'utf8'))
  } catch {
    return false
  }
}

function claudeConfigPath(): string {
  return join(process.env.CLAUDE_CONFIG_DIR || homedir(), '.claude.json')
}

function claudeServer(): {
  type: string
  command: string
  args: string[]
  env: Record<string, unknown>
} {
  return {
    type: 'stdio',
    command: nodeRuntimePath(),
    args: [mcpScriptPath()],
    env: { ELECTRON_RUN_AS_NODE: '1' }
  }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('Invalid Claude Code configuration')
  return value as Record<string, unknown>
}

function configureClaude(raw: string): string {
  const config = object(JSON.parse(raw))
  const servers = config.mcpServers === undefined ? {} : object(config.mcpServers)
  const current = servers[SERVER_KEY]
  const desired = claudeServer()
  if (current !== undefined) {
    const old = object(current)
    const env = old.env === undefined ? {} : object(old.env)
    if (
      (old.type ?? 'stdio') === 'stdio' &&
      old.command === desired.command &&
      JSON.stringify(old.args) === JSON.stringify(desired.args) &&
      env.ELECTRON_RUN_AS_NODE === '1'
    )
      return raw
    desired.env = { ...env, ...desired.env }
  }
  config.mcpServers = { ...servers, [SERVER_KEY]: desired }
  return JSON.stringify(config, null, 2) + '\n'
}

export async function isClaudeConfigured(): Promise<boolean> {
  try {
    const raw = await readFile(claudeConfigPath(), 'utf8')
    return configureClaude(raw) === raw
  } catch {
    return false
  }
}

export function installClaudeConfig(): Promise<InstallResult> {
  return install(claudeConfigPath(), configureClaude, '{}')
}

async function install(
  path: string,
  update: (raw: string) => string,
  initial = ''
): Promise<InstallResult> {
  const temp = path + '.tmp-' + randomUUID()
  try {
    if (!existsSync(mcpScriptPath())) throw Error('Missing Personae MCP server')
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    let raw: string | undefined
    try {
      if (!(await lstat(path)).isFile()) throw Error('Please configure linked files manually')
      raw = await readFile(path, 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
    const next = update(raw ?? initial)
    if (raw === next) return { ok: true, path, action: 'unchanged' }
    const options = { flag: 'wx', mode: 0o600 }
    if (raw === undefined) {
      await writeFile(path, next, options)
      return { ok: true, path, action: 'created' }
    }
    const backup = path + '.bak-' + Date.now()
    await writeFile(backup, raw, options)
    await writeFile(temp, next, options)
    if ((await readFile(path, 'utf8')) !== raw)
      throw Error('Configuration changed during setup. Try again.')
    await rename(temp, path)
    return { ok: true, path, action: 'updated', backup }
  } catch (e) {
    return {
      ok: false,
      path,
      action: 'unchanged',
      error: e instanceof Error ? e.message : String(e)
    }
  } finally {
    await rm(temp, { force: true }).catch(() => {})
  }
}

export function extraClientInfo(): ReturnType<typeof inspectClients> {
  return inspectClients(clientProfiles(nodeRuntimePath(), mcpScriptPath()))
}
export function installClient(key: ExtraClient): Promise<InstallResult> {
  const profiles = clientProfiles(nodeRuntimePath(), mcpScriptPath())
  if (!Object.hasOwn(profiles, key)) throw Error('Unsupported MCP client')
  const profile = profiles[key]
  return install(profile.path, profile.update, profile.initial)
}

type Host = 'codex' | 'claude' | ExtraClient
function skillPath(key: Host): string {
  const home = homedir()
  const folder = {
    claude: process.env.CLAUDE_CONFIG_DIR || join(home, '.claude'),
    codex: join(home, '.agents'),
    dsh: process.env.DSH_HOME || join(home, '.dsh'),
    pi: process.env.PI_CODING_AGENT_DIR || join(home, '.pi', 'agent'),
    opencode: join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'opencode')
  }
  if (!Object.hasOwn(folder, key)) throw Error('Unsupported client')
  return join(folder[key], 'skills', 'personae', 'SKILL.md')
}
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

export async function inspectHosts(): Promise<
  Record<Host, { detected: boolean; skill: boolean; path: string }>
> {
  const profiles = clientProfiles(nodeRuntimePath(), mcpScriptPath())
  const files = {
    codex: codexConfigPath(),
    claude: claudeConfigPath(),
    dsh: profiles.dsh.path,
    pi: profiles.pi.path,
    opencode: profiles.opencode.path
  }
  const roots = [
    ...new Set([
      ...(process.env.PATH ?? '').split(delimiter),
      join(homedir(), '.local', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin'
    ])
  ].filter(Boolean)
  const extensions = process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : ['']
  const skill = await bundledSkill().catch(() => null)
  const entries = await Promise.all(
    (Object.keys(files) as Host[]).map(async (key) => {
      const path = skillPath(key)
      const detected =
        existsSync(files[key]) ||
        roots.some((root) => extensions.some((ext) => existsSync(join(root, key + ext))))
      const installed = !!skill && (await readFile(path, 'utf8').catch(() => '')) === skill
      return [key, { detected, skill: installed, path }] as const
    })
  )
  return Object.fromEntries(entries) as Awaited<ReturnType<typeof inspectHosts>>
}

export async function installHostSkill(key: Host): Promise<InstallResult> {
  const source = await bundledSkill()
  return install(skillPath(key), () => source)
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
