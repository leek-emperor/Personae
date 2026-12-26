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

const clients = ['codex', 'claude', 'dsh', 'pi', 'opencode'] as const
type Client = (typeof clients)[number]
export function Connections({ identities, info, mcp, lang, refresh }: Props): React.JSX.Element {
  const [selected, setClient] = useState<Client>()
  const client = selected ?? clients.find((k) => mcp?.hosts[k].detected) ?? 'codex'
  const [health, setHealth] = useState('')
  const [withSkill, setWithSkill] = useState(true)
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
    const result = await (client === 'codex'
      ? window.api.mcp.installCodex()
      : client === 'claude'
        ? window.api.mcp.installClaude()
        : window.api.mcp.installClient(client))
    setInstalled(result)
    if (!result.ok) throw Error(result.error || t.writeFailed)
    if (withSkill) {
      const skill = await window.api.mcp.installSkill(client)
      if (!skill.ok) throw Error(skill.error || t.writeFailed)
    }
    await refresh()
    await probe()
  }
  async function probe(): Promise<void> {
    setHealth('')
    const health = await window.api.mcp.verify()
    setHealth(
      (zh ? '本机桥接正常' : 'Local bridge connected') +
        ' · MCP ' +
        health.client +
        ' / Personae ' +
        health.desktop +
        (health.scenario ? ' · Scenarios' : '')
    )
  }
  async function inspect(): Promise<void> {
    const result = await window.api.agent.targets()
    if (result.error) throw Error(result.error)
    setTargets(result.targets ?? [])
  }
  async function copy(kind: string, value: string): Promise<void> {
    await navigator.clipboard.writeText(value)
    clearTimeout(timer.current)
    setCopied(kind)
    timer.current = setTimeout(() => setCopied(''), 2000)
  }
  if (!mcp || !info) return <p>{t.loading}</p>
  const titles = {
    codex: 'Codex',
    claude: 'Claude Code',
    dsh: 'Dsh',
    pi: 'pi',
    opencode: 'OpenCode'
  }
  const codex = client === 'codex'
  const title = titles[client]
  const claude = client === 'claude'
  const {
    installed: configured,
    path,
    snippet
  } = codex
    ? { installed: mcp.codexInstalled, path: mcp.codexConfigPath, snippet: mcp.codexToml }
    : claude
      ? { installed: mcp.claudeInstalled, path: mcp.claudeConfigPath, snippet: mcp.claudeCommand }
      : mcp.clients[client]
  const check = {
    codex: 'codex mcp get personae',
    claude: 'claude mcp list',
    dsh: 'dsh web --dump-config',
    pi: 'pi mcp list',
    opencode: 'opencode mcp list'
  }[client]
  const verify = zh
    ? '请调用 Personae 的 doctor 检查连接，再用 list_identities 告诉我有多少个浏览器身份。不要打开网页或修改设置。'
    : 'Run Personae’s doctor, then list_identities and tell me how many browser identities are available. Do not open pages or change settings.'
  function copyButton(
    kind: string,
    value: string,
    label: string,
    primary = false
  ): React.JSX.Element {
    return (
      <button
        className={primary ? 'primary' : ''}
        disabled={busy}
        onClick={() => void run(() => copy(kind, value))}
        aria-live="polite"
      >
        <Icon name={copied === kind ? 'check' : 'copy'} size={15} />
        {copied === kind ? t.copied : label}
      </button>
    )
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
              disabled={busy}
              onClick={() => {
                if (client === key) return
                setClient(key)
                setError('')
                setInstalled(null)
                setCopied('')
              }}
            >
              {titles[key]}
              {mcp.hosts[key].detected && (
                <span
                  className="ok-txt"
                  title={zh ? '已检测到客户端或配置' : 'Client or configuration detected'}
                >
                  {' '}
                  •
                </span>
              )}
            </button>
          ))}
        </div>
        <h2>
          {zh ? `1 · 配置 ${title}` : `1 · Set up ${title}`}
          {configured && (
            <small className="ok-txt">
              <Icon name="check" />
              {t.configured}
            </small>
          )}
        </h2>
        <p>
          {zh
            ? '将 Personae 添加到当前用户的 MCP 配置。更改前会备份原文件，无需填写 API Key。'
            : 'Add Personae to your user MCP configuration. Existing files are backed up before changes. No API key required.'}
        </p>
        <code className="path">{path}</code>
        <label className="row">
          <input
            type="checkbox"
            checked={withSkill}
            onChange={(e) => setWithSkill(e.target.checked)}
            disabled={busy}
          />
          {zh ? '同时安装或更新 Personae Skill' : 'Install or update the Personae skill'}{' '}
          {mcp.hosts[client].skill && '✓'}
        </label>
        {withSkill && <code className="path">{mcp.hosts[client].path}</code>}
        {client === 'dsh' && (
          <p>
            {zh
              ? '适用于 DeepSeek Harness 的 web 配置。先退出 Dsh，保存后运行 dsh web。手动合并时请保留 mcp-manager 下的其他服务。'
              : 'For the DeepSeek Harness web profile. Quit Dsh before setup and restart with dsh web. Preserve other mcp-manager servers when merging manually.'}
          </p>
        )}
        {client === 'pi' && (
          <p>
            {zh
              ? '需要支持 pi mcp 的版本。已打开的会话可执行 /reload。'
              : 'Requires a version with pi mcp. Use /reload in an open session.'}
          </p>
        )}
        {!mcp.scriptExists && (
          <div role="alert" className="err">
            {t.missing}
            {mcp.scriptPath}
          </div>
        )}
        <div className="row">
          <button
            className={configured ? '' : 'primary'}
            disabled={busy || !mcp.scriptExists}
            onClick={() => void run(install)}
          >
            {configured
              ? zh
                ? '重新配置'
                : 'Reconfigure'
              : zh
                ? `一键配置 ${title}`
                : `Configure ${title}`}
          </button>
          {copyButton(
            'prompt',
            buildAgentPrompt(identities, lang, title, path, snippet),
            zh ? '复制接入提示词' : 'Copy setup prompt'
          )}
        </div>
        {installed?.ok && (
          <div role="status" className="note ok">
            {
              {
                created: t.installedCreated,
                updated: t.installedUpdated,
                unchanged: t.installedUnchanged
              }[installed.action]
            }
            {installed.backup ? t.backupNote : ''}
          </div>
        )}
        <details key={client}>
          <summary>{zh ? '手动配置' : 'Manual setup'}</summary>
          <p>
            {!claude
              ? zh
                ? '将以下配置合并到上方文件。'
                : 'Merge this section into the file above.'
              : zh
                ? '在本机终端执行以下命令。'
                : 'Run this command in your terminal.'}
          </p>
          <pre className="snippet" tabIndex={0}>
            {snippet}
          </pre>
          {copyButton(
            'manual',
            snippet,
            codex ? t.copyToml : claude ? t.copyClaude : zh ? '复制配置' : 'Copy configuration'
          )}
        </details>
        <hr />
        <h2>{zh ? '2 · 验证连接' : '2 · Verify the connection'}</h2>
        <div className="row">
          <button disabled={busy} onClick={() => void run(probe)}>
            {zh ? '检查本地 MCP' : 'Check local MCP'}
          </button>
          {health && (
            <span role="status" className="ok-txt">
              {health}
            </span>
          )}
        </div>
        <p>
          {zh
            ? `保持 Personae 运行，重启 ${title}，在新对话中发送下面的提示。返回身份数量即表示连接成功，即使数量为 0。`
            : `Keep Personae running, restart ${title} and send this in a new conversation. An identity count, even zero, confirms the connection.`}
        </p>
        {claude && (
          <p>
            {zh
              ? '请在你信任的项目中打开 Claude Code，用 /mcp 查看状态。未信任的目录可能会跳过连接检查。'
              : 'Open Claude Code in a project you trust and check /mcp. Claude Code may skip the connection check in untrusted folders.'}
          </p>
        )}
        <p>
          {zh ? '终端检查配置' : 'Check configuration in a terminal'} <code>{check}</code>
        </p>
        <p className="verification">
          <Icon name="terminal" />
          {verify}
        </p>
        {copyButton(
          'verify',
          verify,
          zh ? '复制验证提示词' : 'Copy verification prompt',
          configured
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
          <p>
            {zh
              ? '已安装 Personae CLI 时也可以在终端检查连接。'
              : 'With the Personae CLI installed, check the connection in your terminal.'}
          </p>
          {copyButton(
            'cli',
            'personae doctor',
            zh ? '复制 personae doctor' : 'Copy personae doctor'
          )}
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
