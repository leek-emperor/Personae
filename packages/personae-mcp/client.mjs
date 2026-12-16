import { randomUUID } from 'node:crypto'
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { catalog, validateArgs } from './catalog.mjs'
export { catalog }

const here = dirname(fileURLToPath(import.meta.url))
export const version = JSON.parse(
  readFileSync(
    join(here, existsSync(join(here, 'mcp-version.json')) ? 'mcp-version.json' : 'package.json'),
    'utf8'
  )
).version

const APP_NAME_CANDIDATES = [
  'Personae',
  'personae',
  'MultiIdentityBrowser',
  'multi-identity-browser',
  'el-test'
]

function userDataBase() {
  return process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Application Support')
    : process.platform === 'win32'
      ? process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
      : process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
}

// 环境变量覆盖。PERSONAE_* 是当前前缀，MIB_* 是改名前的旧前缀，
// 保留是为了不破坏已经写好的配置。
function envOverride(name) {
  return process.env[`PERSONAE_${name}`] || process.env[`MIB_${name}`]
}

function bridgeFile() {
  const explicit = envOverride('BRIDGE_FILE')
  if (explicit) return explicit

  const base = userDataBase()
  const custom = envOverride('APP_NAME')
  const names = custom ? [custom, ...APP_NAME_CANDIDATES] : APP_NAME_CANDIDATES

  const found = []
  for (const n of names) {
    const f = join(base, n, 'agent-bridge.json')
    if (existsSync(f)) found.push(f)
  }

  // 优先选进程仍存活的那个。
  //
  // 为什么需要这一步：改过 productName / package.json name 之后，旧目录名下的
  // 发现文件不会被自动清掉。若只按固定顺序取第一个存在的，就可能连到一个
  // 已退出的 app（bridge 端口早已释放），表现为工具全部超时或返回空。
  // 发现文件里记了 pid，用 kill(pid, 0) 做零成本存活探测。
  for (const f of found) {
    try {
      const { pid } = JSON.parse(readFileSync(f, 'utf8'))
      if (typeof pid === 'number') {
        process.kill(pid, 0) // 不发信号，只探测进程是否存在
        return f
      }
    } catch {
      /* 进程已退出或文件损坏，试下一个 */
    }
  }

  // 都不存活时返回第一个存在的（让 readBridge 报出带上下文的错误），
  // 一个都没有则返回首选路径
  return found[0] ?? join(base, names[0], 'agent-bridge.json')
}

function readBridge() {
  const file = bridgeFile()
  let info
  try {
    info = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    throw new Error(
      'NO_BRIDGE: Start Personae or set PERSONAE_BRIDGE_FILE to the discovery file at ' + file
    )
  }
  if (
    !/^http:\/\/127\.0\.0\.1:\d+$/.test(info.bridgeUrl) ||
    typeof info.token !== 'string' ||
    !info.token
  ) {
    throw new Error('INVALID_BRIDGE: Start Personae v0.3 or later.')
  }
  return info
}

const guide = {
  start:
    'list_identities → open_identity → snapshot → click/fill → release_session. Use identity IDs. Optional target is a tab or popup ID. Never use the title to infer identity.',
  snapshot:
    'Pass snapshotId with @eN. Use since for a diff. On stale references, re-observe and check the intended target before acting.',
  act: 'Use commands as [{"name":"wait_for","args":{"selector":"main"}},{"name":"get_text","args":{"ref":"main"}}]. Identity and target belong to the outer call. Use page actions only, without nested batches, files, or eval. Legacy strings need raw permission and support snapshot -i, click REF, fill REF VALUE, press KEY, open URL, get url and get text REF. Check state before retrying any failed batch.',
  sessions:
    'One writer per identity. Use acquire_session with waitMs for contention. Use request_takeover for sign-in, then check get_session_status. Always release_session when done.',
  workflows:
    'list_skills → get_skill → run_skill. Check the parameters and target. A person confirms the replay. After a failure verify completed actions before resuming from a one-based step.'
}

function loadSkill(section = '') {
  const q = section.trim().toLowerCase()
  const exact = Object.hasOwn(guide, q) || catalog.some((t) => t.name === q)
  const entries = Object.entries(guide).filter(
    ([name, hint]) =>
      !q || (exact ? name === q : name.includes(q) || hint.toLowerCase().includes(q))
  )
  const tools = catalog
    .filter(
      (t) => q && ((exact ? t.name === q : t.name.includes(q)) || t.group.toLowerCase() === q)
    )
    .map((t) => ({ name: t.name, ...t.inputSchema }))
  return { sections: Object.keys(guide), guide: Object.fromEntries(entries), tools }
}

/** Use one client per independent task. Calls never retry failed mutations. */
export function createClient({ clientId = randomUUID(), clientName = 'Personae SDK' } = {}) {
  return {
    clientId,
    async call(name, args = {}, options = {}) {
      validateArgs(name, args)
      if (name === 'load_skill') return loadSkill(args.section)
      const { bridgeUrl, token } = readBridge()
      let response
      try {
        response = await fetch(bridgeUrl + '/command', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
          body: JSON.stringify({ name, args, clientId, clientName }),
          signal: options.signal ?? AbortSignal.timeout(120000),
          redirect: 'error'
        })
      } catch (err) {
        throw new Error('BRIDGE_UNAVAILABLE: ' + err.message + '. Check state before retrying.', {
          cause: err
        })
      }
      const payload = await response.json()
      if (!response.ok || payload.error)
        throw new Error(payload.error || 'Bridge HTTP ' + response.status)
      return payload.result ?? null
    }
  }
}
