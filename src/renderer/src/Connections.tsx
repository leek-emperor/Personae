import { useState, useRef, useEffect } from 'react'
import type {
  AgentInfo,
  IdentityState,
  InstallResult,
  McpSetupInfo,
  CdpTarget
} from '../../preload/types'
import { DICTS, type Lang } from './i18n'
import { buildAgentPrompt } from './agent-prompt'
import { Icon } from './ShellIcons'

interface Props {
  identities: IdentityState[]
  info: AgentInfo | null
  mcp: McpSetupInfo | null
  lang: Lang
  refresh: () => Promise<void>
}

const clients = ['codex', 'claude', 'prompt', 'cli'] as const
type Client = (typeof clients)[number]
export function Connections({ identities, info, mcp, lang, refresh }: Props): React.JSX.Element {
  const [client, setClient] = useState<Client>('codex')
  const [targets, setTargets] = useState<CdpTarget[] | null>(null)
  const [installed, setInstalled] = useState<InstallResult | null>(null)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState('')
  const [busy, setBusy] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const t = DICTS[lang],
    zh = lang === 'zh'
  async function run(action: () => Promise<void>): Promise<void> {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  async function install(): Promise<void> {
    const result = await window.api.mcp.installCodex()
    setInstalled(result)
    if (!result.ok) throw Error(result.error || t.writeFailed)
    await refresh()
  }
  async function inspect(): Promise<void> {
    const result = await window.api.agent.targets()
    if (result.error) throw Error(result.error)
    setTargets(result.targets ?? [])
  }
  async function copy(kind: Client, value: string): Promise<void> {
    await navigator.clipboard.writeText(value)
    clearTimeout(timer.current)
    setCopied(kind)
    timer.current = setTimeout(() => setCopied(''), 2000)
  }
  if (!mcp || !info) return <p>{t.loading}</p>
  const titles = {
    codex: 'Codex',
    claude: 'Claude Code',
    prompt: zh ? '交给 Agent 配置' : 'Agent setup',
    cli: 'CLI'
  }
  const snippets = {
    codex: mcp.codexToml,
    claude: mcp.claudeCommand,
    prompt: buildAgentPrompt(mcp, identities, lang),
    cli: 'personae identity list\npersonae schema click\npersonae --help'
  }
  const descriptions = {
    codex: zh
      ? '一键更新下方文件中的 Personae 配置。若已有配置，改写前会备份。也可以复制 TOML 手动添加。'
      : 'Update the Personae section in the file below. Existing settings are backed up before changes. For manual setup, copy the TOML.',
    claude: zh
      ? '在本机终端执行命令，添加 Personae MCP 服务。'
      : 'Run this command in a local terminal to add Personae to Claude Code.',
    prompt: t.selfServeHint,
    cli: zh
      ? '下面的命令适用于已安装同版本 personae CLI 的终端。源码开发时，在仓库根目录用 node packages/personae-mcp/cli.mjs 替换 personae。'
      : 'Use the matching Personae CLI. In a source checkout, replace personae with node packages/personae-mcp/cli.mjs from the repository root.'
  }
  const labels = {
    codex: t.copyToml,
    claude: t.copyClaude,
    prompt: zh ? '复制接入提示' : 'Copy setup prompt',
    cli: zh ? '复制命令' : 'Copy commands'
  }
  const runtime = [
    [t.runtime, mcp.nodeRuntime],
    [t.mcpScript, mcp.scriptPath],
    ['Bridge', info.bridgeUrl],
    [t.discoveryFile, info.bridgeFile],
    [t.cdpPort, info.cdpPort || (zh ? '外部调试已关闭' : 'External debugging off')],
    ['agent-browser', info.agentBrowserPath]
  ]
  return (
    <>
      <section className="card setup">
        <div
          role="group"
          aria-label={zh ? '连接方式' : 'Connection method'}
          className="pick-client"
        >
          {clients.map((key) => (
            <button
              key={key}
              className="quiet"
              aria-pressed={client === key}
              onClick={() => setClient(key)}
            >
              {titles[key]}
            </button>
          ))}
        </div>
        <h2>
          {titles[client]}
          {client === 'codex' && mcp.codexInstalled && (
            <small className="ok-txt">
              <Icon name="check" />
              {t.configured}
            </small>
          )}
        </h2>
        <p>{descriptions[client]}</p>
        {client === 'codex' && <code className="path">{mcp.codexConfigPath}</code>}
        {!mcp.scriptExists && (
          <div role="alert" className="err">
            {t.missing}
            {mcp.scriptPath}
          </div>
        )}
        <div className="row">
          {client === 'codex' && (
            <button
              className="primary"
              disabled={busy || !mcp.scriptExists}
              onClick={() => void run(install)}
            >
              {mcp.codexInstalled ? t.rewriteCodex : t.installCodex}
            </button>
          )}
          <button
            className={client === 'codex' ? '' : 'primary'}
            disabled={busy}
            onClick={() => void run(() => copy(client, snippets[client]))}
            aria-live="polite"
          >
            <Icon name={copied === client ? 'check' : 'copy'} size={15} />
            {copied === client ? t.copied : labels[client]}
          </button>
        </div>
        {client === 'codex' && installed?.ok && (
          <div role="status" className="note ok">
            {
              {
                created: t.installedCreated,
                updated: t.installedUpdated,
                unchanged: t.installedUnchanged
              }[installed.action]
            }
            {installed.backup ? t.backupNote : ''}
            {t.restartCodex}
          </div>
        )}
        <pre className="snippet" tabIndex={0}>
          {snippets[client]}
        </pre>
        {client !== 'cli' && (
          <p className="verification">
            <Icon name="terminal" />
            <span>
              {zh
                ? '重启客户端后，让 Agent 调用 '
                : 'Restart the client, then ask your agent to call '}
              <code>list_identities</code>
              {zh ? '。能返回身份列表即表示连接成功。' : ' to verify the identity list.'}
            </span>
          </p>
        )}
        {error && (
          <div className="err" role="alert">
            {error}
          </div>
        )}
      </section>
      <section className="card setup">
        <div className="row">
          <h2>{zh ? '本地服务' : 'Local runtime'}</h2>
          <span className={info.bridgePort ? 'ok-txt' : 'bad'}>
            {info.bridgePort ? t.ready : t.notReady}
          </span>
          <button className="ghost" disabled={busy} onClick={() => void run(refresh)}>
            {t.refresh}
          </button>
        </div>
        <details>
          <summary>{zh ? '路径与诊断' : 'Paths and diagnostics'}</summary>
          <dl>
            {runtime.map(([title, value]) => (
              <div key={title}>
                <dt>{title}</dt>
                <dd>
                  <code>{value}</code>
                </dd>
              </div>
            ))}
          </dl>
          {info.cdpError && <p className="bad">{info.cdpError}</p>}
          {info.cdpPort && (
            <button disabled={busy} onClick={() => void run(inspect)}>
              {t.viewRawTargets}
            </button>
          )}
          {targets && (
            <pre className="snippet">
              {targets
                .map((t) => '[' + t.type + '] ' + t.id + '\n' + t.title + '\n' + t.url)
                .join('\n\n') || t.noTargets}
            </pre>
          )}
        </details>
      </section>
    </>
  )
}
