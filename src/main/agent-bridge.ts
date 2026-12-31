import {
  validateArgs,
  planLimits,
  parallelLimits,
  catalog
} from '../../packages/personae-mcp/catalog.mjs'
import { app } from 'electron'
import { loadBrowserSdk } from './browser-sdk'
import http from 'http'
import { join } from 'path'
import { existsSync } from 'fs'
import { writeFile, mkdir, rename } from 'fs/promises'
import { dispatch } from './runtime'
import { randomBytes } from 'node:crypto'
const token = randomBytes(32).toString('hex')

// One process-local token per launch. Action routing stays inside Electron.
const HOST = '127.0.0.1'
let server: http.Server | null = null
let boundPort = 0

/** 捆绑的 agent-browser 二进制路径；开发期回落到 PATH 上的可执行文件 */
export function agentBrowserPath(): string {
  const platformDir = `${process.platform}-${process.arch}`
  const exe = process.platform === 'win32' ? 'agent-browser.exe' : 'agent-browser'

  // 打包后同时兼容两种位置：
  //   · Resources/bin/…            ← extraResources（当前配置，推荐）
  //   · app.asar.unpacked/resources/bin/… ← 仅靠 asarUnpack 时的落点
  // 两者路径不同，只认一个会在改配置后静默失效。
  const candidates = app.isPackaged
    ? [
        join(process.resourcesPath, 'bin', platformDir, exe),
        join(process.resourcesPath, 'bin', exe),
        join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'bin', platformDir, exe),
        join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'bin', exe)
      ]
    : [
        join(app.getAppPath(), 'resources', 'bin', platformDir, exe),
        join(app.getAppPath(), 'resources', 'bin', exe)
      ]

  for (const p of candidates) {
    if (existsSync(p)) return p
  }
  // 开发期兜底：用 PATH 上的
  return exe
}

/**
 * 捆绑的官方 skill 目录（来自 agent-browser 的 skill-data/ + skills/）。
 *
 * agent-browser 有 `skills get <name>` 子命令，用来输出**与当前二进制版本匹配**的
 * 操作说明。这一点很重要：它的 SKILL.md 刻意不写命令语法，就是为了避免 agent
 * 凭过时文档猜 flag（实测本机 0.25.4 就没有官方 electron skill 里提到的
 * `tab --url` 和 `--pin-tab`）。
 *
 * 注意：agent-browser 默认会从二进制所在位置向上查找 `skills/` 目录，
 * 可能撞到无关项目的同名目录，所以必须显式传 AGENT_BROWSER_SKILLS_DIR。
 */
export function skillsDir(): string | null {
  // 同 agentBrowserPath：打包后兼容 extraResources 与 asarUnpack 两种落点
  const candidates = app.isPackaged
    ? [
        join(process.resourcesPath, 'skills'),
        join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'skills')
      ]
    : [join(app.getAppPath(), 'resources', 'skills')]

  for (const p of candidates) {
    if (existsSync(p)) return p
  }
  return null
}

function sendJson(res: http.ServerResponse, code: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store'
  })
  res.end(payload)
}

export async function startAgentBridge(): Promise<number> {
  if (server) return boundPort

  server = http.createServer((req, res) => {
    void (async () => {
      if (
        req.headers.host !== HOST + ':' + boundPort ||
        req.headers.origin ||
        req.headers.authorization !== 'Bearer ' + token
      )
        return sendJson(res, 403, { error: 'UNAUTHORIZED' })
      if (req.url === '/info')
        return sendJson(res, 200, {
          app: app.getName(),
          version: app.getVersion(),
          capabilities: {
            commands: catalog.map((t) => t.name),
            agents: 1,
            plan: 1,
            parallel: 1,
            scenario: 1,
            parallelLimits,
            collect: 1,
            queries: 1,
            watchPage: 1,
            limits: planLimits
          }
        })
      if (req.url !== '/command' || req.method !== 'POST')
        return sendJson(res, 404, { error: 'UNKNOWN_ROUTE' })
      try {
        const chunks: Buffer[] = []
        let size = 0
        for await (const chunk of req) {
          size += chunk.length
          if (size > 1048576) return sendJson(res, 413, { error: 'REQUEST_TOO_LARGE' })
          chunks.push(chunk)
        }
        const { name, args, clientId, clientName } = JSON.parse(Buffer.concat(chunks).toString())
        if (typeof clientId !== 'string' || !clientId || clientId.length > 160)
          throw Error('INVALID_CLIENT')
        validateArgs(name, args ?? {})
        if (name === 'load_skill') {
          const sdk = await loadBrowserSdk()
          return sendJson(res, 200, { result: await sdk.createClient().loadSkill(args ?? {}) })
        }
        const disconnect = new AbortController()
        res.once('close', () => {
          if (!res.writableEnded) disconnect.abort(Error('CLIENT_DISCONNECTED'))
        })
        if (res.destroyed) return
        const result = await dispatch(
          name,
          args ?? {},
          'bridge:' + clientId,
          String(clientName || 'MCP').slice(0, 64),
          disconnect.signal
        )
        sendJson(res, 200, { result: result ?? null })
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) })
      }
    })()
  })

  await new Promise<void>((resolve, reject) => {
    server!.once('error', reject)
    // 端口 0：系统分配，避免固定端口冲突
    server!.listen(0, HOST, () => resolve())
  })

  const addr = server.address()
  boundPort = typeof addr === 'object' && addr ? addr.port : 0

  // 把接入信息写到固定位置，让 codex / MCP 脚本能发现本次运行的端口
  await writeBridgeFile()

  console.log(`[agent-bridge] http://${HOST}:${boundPort}/info`)
  return boundPort
}

/** 固定路径的发现文件：外部进程据此找到本次运行的 bridge 端口 */
export function bridgeFilePath(): string {
  return join(app.getPath('userData'), 'agent-bridge.json')
}

async function writeBridgeFile(): Promise<void> {
  try {
    const file = bridgeFilePath()
    await mkdir(join(file, '..'), { recursive: true })
    const temp = file + '.' + randomBytes(8).toString('hex')
    await writeFile(
      temp,
      JSON.stringify({
        bridgeUrl: 'http://' + HOST + ':' + boundPort,
        token,
        pid: process.pid,
        updatedAt: new Date().toISOString()
      }),
      { mode: 0o600, flag: 'wx' }
    )
    await rename(temp, file)
  } catch (err) {
    console.error('[agent-bridge] 写发现文件失败:', err)
  }
}

export function bridgePort(): number {
  return boundPort
}

export function stopAgentBridge(): void {
  server?.close()
  server = null
}
