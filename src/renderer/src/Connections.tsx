import { useState, useRef, useEffect } from 'react'
import type {
  AgentInfo,
  IdentityState,
  InstallResult,
  SetupTarget,
  McpSetupInfo,
  CdpTarget
} from '../../preload/types'
import { DICTS, type Lang } from './i18n'
import { buildAgentPrompt } from './agent-prompt'
import { Icon } from './ShellIcons'
import { Checkbox } from './components/ui/checkbox'
import { Button } from './components/ui/button'
import { HostPicker } from './HostPicker'
import { HostRecovery } from './HostRecovery'
import { clients, titles, checkHint, type Client } from './hosts'

interface Props {
  identities: IdentityState[]
  info: AgentInfo | null
  mcp: McpSetupInfo | null
  lang: Lang
  refresh: () => Promise<void>
}

export function Connections({ identities, info, mcp, lang, refresh }: Props): React.JSX.Element {
  const [selected, setClient] = useState<Client>()
  const client = selected ?? clients.find((k) => mcp?.hosts[k].detected) ?? 'codex'
  const key = client === 'vscode' ? 'copilot' : client === 'vscodeLocal' ? 'vscode' : client
  const host = key === 'custom' ? undefined : mcp?.hosts[key]
  const [health, setHealth] = useState<Awaited<ReturnType<typeof window.api.mcp.verify>>>()
  const [withSkill, setWithSkill] = useState(true)
  const [targets, setTargets] = useState<CdpTarget[] | null>(null)
  const [results, setResults] = useState<Partial<Record<SetupTarget, InstallResult>>>({})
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
  function select(next: Client): void {
    setClient(next)
    setResults({})
    setError('')
    setCopied('')
  }
  async function apply(
    operation: 'install' | 'remove' | 'restore',
    kind: SetupTarget = 'config'
  ): Promise<void> {
    if (key === 'custom') return
    setClient(client)
    setResults({})
    function report(target: SetupTarget, result: InstallResult): void {
      if (!result.ok)
        throw Error((target === 'skill' ? 'Skill · ' : 'MCP · ') + (result.error || t.writeFailed))
      setResults((prev) => ({ ...prev, [target]: result }))
    }
    try {
      if (operation === 'install') {
        report('config', await window.api.mcp.installClient(key))
        if (withSkill && host?.path) report('skill', await window.api.mcp.installSkill(key))
      } else report(kind, await window.api.mcp[operation](key, kind))
    } finally {
      await refresh()
    }
    if (operation === 'install') await probe()
  }
  async function probe(): Promise<void> {
    setHealth(undefined)
    setHealth(await window.api.mcp.verify())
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
  const node = client === 'openclawNode'
  const custom = client === 'custom'
  const title = node
    ? 'OpenClaw Node Host'
    : custom
      ? 'MCP'
      : client === 'vscodeLocal'
        ? 'VS Code Local'
        : titles[client]
  const configured = host?.installed ?? false
  const snippet = host?.snippet ?? mcp.customSnippet
  const check = checkHint(client, zh)
  const messages = {
    created: zh ? '已创建' : 'Created',
    updated: zh ? '已更新' : 'Updated',
    unchanged: zh ? '已是最新' : 'Up to date',
    removed: zh ? '已移除' : 'Removed',
    restored: zh ? '已恢复' : 'Restored'
  }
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
      <Button
        variant={primary ? 'default' : 'outline'}
        disabled={busy}
        onClick={() => void run(() => copy(kind, value))}
        aria-live="polite"
      >
        <Icon name={copied === kind ? 'check' : 'copy'} size={15} />
        {copied === kind ? t.copied : label}
      </Button>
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
        <HostPicker client={client} hosts={mcp.hosts} zh={zh} busy={busy} onSelect={select} />
        <h2>
          {zh ? `1 · 配置 ${title}` : `1 · Set up ${title}`}
          {configured && (
            <small className="ok-txt">
              <Icon name="check" />
              {t.configured}
            </small>
          )}
        </h2>
        {custom ? (
          <p>
            {zh
              ? '适用于同一台电脑上的 stdio 客户端。将 personae 合并到客户端的 mcpServers 中，保留已有服务。'
              : 'For local stdio clients. Merge personae into mcpServers and keep existing servers.'}
          </p>
        ) : node ? (
          <p>
            {zh
              ? '仅用于已配对的可信网关。此配置允许远端通过本机节点调用 doctor 和 list_identities，查看身份 ID、名称和打开状态。'
              : 'Only for a trusted, paired gateway. This entry lets the gateway call doctor and list_identities on this node, including identity IDs, names and open status.'}
          </p>
        ) : (
          <p>
            {zh
              ? '将 Personae 添加到当前用户的 MCP 配置。更改前会备份原文件，无需填写 API Key。'
              : 'Add Personae to your user MCP configuration. Existing files are backed up before changes. No API key required.'}
          </p>
        )}
        {host && <code className="path">{host.configPath}</code>}
        {host?.path && (
          <>
            <label className="row">
              <Checkbox
                checked={withSkill}
                onCheckedChange={(next) => setWithSkill(next === true)}
                disabled={busy}
              />
              {zh ? '同时安装或更新 Personae Skill' : 'Install or update the Personae skill'}
              {host.skill && (
                <small className="ok-txt">
                  <Icon name="check" />
                  {zh ? '已安装' : 'Installed'}
                </small>
              )}
            </label>
            {withSkill && <code className="path">{host.path}</code>}
          </>
        )}
        {client === 'vscode' && (
          <p>
            {zh
              ? '与 GitHub Copilot CLI 共用用户配置。使用旧版 Local 会话时，请切换到 Local。'
              : 'Shares user settings with GitHub Copilot CLI. For legacy Local sessions, select Local.'}
          </p>
        )}
        {client === 'vscodeLocal' && (
          <p>
            {zh
              ? '此选项配置 VS Code 用户级 mcp.json。如果使用 Copilot CLI 会话，请选择 Copilot。'
              : 'This updates the VS Code user mcp.json. For Copilot CLI sessions, select Copilot.'}
          </p>
        )}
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
        {host && (
          <div className="row">
            <Button
              variant={configured ? 'outline' : 'default'}
              disabled={busy || !mcp.scriptExists}
              onClick={() => void run(() => apply('install'))}
            >
              {configured
                ? zh
                  ? '重新配置'
                  : 'Reconfigure'
                : node
                  ? zh
                    ? '启用只读接入'
                    : 'Enable read-only access'
                  : zh
                    ? `一键配置 ${title}`
                    : `Configure ${title}`}
            </Button>
            {!node &&
              copyButton(
                'prompt',
                buildAgentPrompt(identities, lang, title, host.configPath, snippet),
                zh ? '复制接入提示词' : 'Copy setup prompt'
              )}
          </div>
        )}
        <details key={client} open={custom}>
          <summary>{zh ? '手动配置' : 'Manual setup'}</summary>
          {!custom && (
            <p>
              {client === 'claude'
                ? zh
                  ? '在本机终端执行以下命令。'
                  : 'Run this command in your terminal.'
                : zh
                  ? '将以下配置合并到上方文件。'
                  : 'Merge this section into the file above.'}
            </p>
          )}
          <pre className="snippet" tabIndex={0}>
            {snippet}
          </pre>
          <div className="row">
            {copyButton(
              'manual',
              snippet,
              client === 'codex'
                ? t.copyToml
                : client === 'claude'
                  ? t.copyClaude
                  : zh
                    ? '复制配置'
                    : 'Copy configuration',
              custom
            )}
            {custom &&
              copyButton(
                'prompt',
                buildAgentPrompt(
                  identities,
                  lang,
                  title,
                  zh ? '当前客户端的用户配置' : 'Current client user settings',
                  snippet
                ),
                zh ? '复制接入提示词' : 'Copy setup prompt'
              )}
            {custom &&
              mcp.skillText &&
              copyButton('skill', mcp.skillText, zh ? '复制 SKILL.md' : 'Copy SKILL.md')}
          </div>
        </details>
        {host && (
          <HostRecovery
            key={client + lang + host.configPath + host.path}
            host={host}
            zh={zh}
            busy={busy}
            onApply={(operation, kind) => void run(() => apply(operation, kind))}
          />
        )}
        {(results.config || results.skill) && (
          <div role="status" className="note ok">
            {Object.entries(results).map(([kind, result]) => (
              <div key={kind}>
                {kind === 'skill' ? 'Skill' : 'MCP'} · {messages[result.action]}
                {result.backup ? t.backupNote : ''}
              </div>
            ))}
          </div>
        )}
        {error && (
          <div className="err" role="alert">
            {error}
          </div>
        )}
        <hr />
        <h2>{zh ? '2 · 验证连接' : '2 · Verify the connection'}</h2>
        <div className="row">
          <Button variant="outline" disabled={busy} onClick={() => void run(probe)}>
            {zh ? '检查本地 MCP' : 'Check local MCP'}
          </Button>
          {health && (
            <span role="status" className="ok-txt">
              {zh ? '本机桥接正常' : 'Local bridge connected'} · MCP {health.client} / Personae{' '}
              {health.desktop}
              {health.scenario && (zh ? ' · 支持多角色场景' : ' · Scenarios')}
            </span>
          )}
        </div>
        <p>
          {zh
            ? `保持 Personae 运行，${node ? '重启本机节点' : custom ? '重启客户端' : '重启 ' + title}，在新对话中发送下面的提示。返回身份数量即表示连接成功，即使数量为 0。`
            : `Keep Personae running, restart ${node ? 'the local node' : custom ? 'your client' : title} and send this in a new conversation. An identity count, even zero, confirms the connection.`}
        </p>
        {client === 'claude' && (
          <p>
            {zh
              ? '请在你信任的项目中打开 Claude Code，用 /mcp 查看状态。未信任的目录可能会跳过连接检查。'
              : 'Open Claude Code in a project you trust and check /mcp. Claude Code may skip the connection check in untrusted folders.'}
          </p>
        )}
        {check && <p>{check}</p>}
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
      </section>
      <section className="card setup">
        <div className="row">
          <h2>{zh ? '本地服务' : 'Local runtime'}</h2>
          <span className={info.bridgePort ? 'ok-txt' : 'bad'}>
            {info.bridgePort ? t.ready : t.notReady}
          </span>
          <button
            className="ghost"
            disabled={busy}
            onClick={() => {
              setResults({})
              setHealth(undefined)
              void run(refresh)
            }}
          >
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
