import { useState } from 'react'
import type { IdentityState } from '../../preload/types'
import type { Permissions, Account } from '../../shared/sessions'
import { DICTS, type Lang } from './i18n'
import { ProxyPanel } from './ProxyPanel'

interface Props {
  item: IdentityState
  lang: Lang
  accounts: Account[]
  permissions?: Permissions
  busy: boolean
  run: (action: () => Promise<unknown>) => Promise<void>
}

interface Stats {
  memoryKB: number
  cpu: number
  processes: number
  suspended: number
}

export function IdentitySettings({
  item,
  lang,
  accounts,
  permissions,
  busy,
  run
}: Props): React.JSX.Element {
  const t = DICTS[lang]
  const zh = lang === 'zh'
  const identity = item.id
  const [stats, setStats] = useState<Stats>()
  const [saved, setSaved] = useState(false)
  const [mark, setMark] = useState('')
  const accountState = {
    signed_in: zh ? '已登录' : 'Signed in',
    signed_out: zh ? '需要登录' : 'Sign-in needed',
    unknown: zh ? '未确定' : 'Unknown'
  }
  const labels = {
    enabled: zh ? '允许 Agent 操作' : 'Allow agent access',
    raw: zh ? '允许执行脚本和原始命令' : 'Allow scripts and raw commands',
    files: zh ? '允许文件上传与下载' : 'Allow file transfers'
  }
  function command(name: string, args: Record<string, unknown> = {}): void {
    void run(() => window.api.command(name, { ...args, identity }))
  }
  function save(form: HTMLFormElement): void {
    const data = new FormData(form)
    void run(async () => {
      await window.api.command('update_identity', {
        identity,
        name: data.get('name'),
        homeUrl: data.get('homeUrl'),
        group: data.get('group'),
        tags: String(data.get('tags'))
          .split(/[,，]/)
          .map((tag) => tag.trim())
          .filter(Boolean),
        idleMinutes: Number(data.get('idleMinutes')),
        backgroundBoost: data.has('backgroundBoost')
      })
      setSaved(true)
    })
  }
  return (
    <>
      <details open>
        <summary>{zh ? '身份设置与书签' : 'Profile and bookmarks'}</summary>
        <form
          className="ws-fields"
          onInput={() => setSaved(false)}
          onSubmit={(e) => {
            e.preventDefault()
            save(e.currentTarget)
          }}
        >
          <label>
            {zh ? '名称' : 'Name'}
            <input name="name" maxLength={128} required defaultValue={item.name} />
          </label>
          <label>
            {zh ? '主页' : 'Home URL'}
            <input
              name="homeUrl"
              type="url"
              pattern="https?://.+"
              required
              defaultValue={item.homeUrl}
            />
          </label>
          <label>
            {zh ? '分组' : 'Group'}
            <input name="group" maxLength={128} defaultValue={item.group} />
          </label>
          <label>
            {zh ? '标签（逗号分隔）' : 'Tags (comma separated)'}
            <input name="tags" defaultValue={item.tags?.join(', ')} />
          </label>
          <label>
            {zh ? '后台标签休眠分钟数（0 关闭）' : 'Suspend idle tabs after minutes (0 disables)'}
            <input
              name="idleMinutes"
              type="number"
              required
              min={0}
              max={10080}
              defaultValue={item.idleMinutes ?? 0}
            />
          </label>
          <div className="ws-background-boost">
            <label className="ws-select">
              <input
                type="checkbox"
                name="backgroundBoost"
                defaultChecked={item.backgroundBoost === true}
                aria-describedby="boost-hint"
              />
              {zh ? '加速独立窗口的后台任务' : 'Speed up background tasks in detached windows'}
            </label>
            <p id="boost-hint" className="hint">
              {zh
                ? 'Agent 操作期间，独立窗口的所有标签页都可能消耗更多电量。嵌入主窗口时保持节能。'
                : 'All tabs in this window may use more power during agent actions. Embedded tabs keep normal power saving.'}
            </p>
          </div>
          <div className="row">
            <button className="primary" disabled={busy}>
              {zh ? '保存设置' : 'Save settings'}
            </button>
            {saved && (
              <span role="status" className="ok-txt">
                {zh ? '已保存' : 'Saved'}
              </span>
            )}
          </div>
        </form>
        <form
          className="row ws-favorites"
          onSubmit={(e) => {
            e.preventDefault()
            const form = e.currentTarget
            const url = new FormData(form).get('url')
            void run(async () => {
              await window.api.command('update_identity', {
                identity,
                favorites: [...(item.favorites ?? []), url]
              })
              form.reset()
            })
          }}
        >
          <input
            type="url"
            name="url"
            required
            aria-label={zh ? '书签网址' : 'Bookmark URL'}
            placeholder="https://…"
          />
          <button disabled={busy}>{zh ? '添加书签' : 'Add bookmark'}</button>
        </form>
        {item.favorites?.map((url) => (
          <div className="row ws-line" key={url}>
            <span className="ellip" title={url}>
              {url}
            </span>
            <button disabled={!item.isOpen || busy} onClick={() => command('create_tab', { url })}>
              {zh ? '新标签页打开' : 'Open in new tab'}
            </button>
            <button
              disabled={busy}
              className="ghost"
              onClick={() =>
                command('update_identity', { favorites: item.favorites?.filter((f) => f !== url) })
              }
            >
              {t.remove}
            </button>
          </div>
        ))}
      </details>
      <details>
        <summary>
          {zh ? '网站账号' : 'Site accounts'} · {accounts.length}
        </summary>
        <p className="hint">
          {zh
            ? '根据页面内容估计登录状态，需以网站实际显示为准。检测和手动标记仅应用于当前标签页。'
            : 'Sign-in status is estimated from page content. Check or label the active tab below.'}
        </p>
        {accounts.map((a) => (
          <div className="row ws-line" key={a.host}>
            <span className="ellip">
              {a.name || a.host}
              {a.name && ' · ' + a.host}
            </span>
            <small>{new Date(a.checkedAt).toLocaleString(zh ? 'zh-CN' : 'en-GB')}</small>
            <strong
              className={
                a.status === 'signed_out'
                  ? 'ws-warning'
                  : a.status === 'signed_in'
                    ? 'ok-txt'
                    : 'dim'
              }
            >
              {accountState[a.status]}
            </strong>
          </div>
        ))}
        {item.isOpen && (
          <div className="row ws-account">
            <button disabled={busy} onClick={() => command('check_account')}>
              {zh ? '检测当前页' : 'Check active tab'}
            </button>
            <input
              maxLength={80}
              placeholder={zh ? '昵称（可选）' : 'Name (optional)'}
              value={mark}
              onChange={(e) => setMark(e.target.value)}
            />
            <button
              disabled={busy}
              onClick={() => command('mark_account', { status: 'signed_in', name: mark })}
            >
              {zh ? '标为已登录' : 'Mark signed in'}
            </button>
            <button
              disabled={busy}
              onClick={() => command('mark_account', { status: 'signed_out' })}
            >
              {zh ? '标为未登录' : 'Mark signed out'}
            </button>
          </div>
        )}
      </details>
      <details>
        <summary>{zh ? 'Agent 权限' : 'Agent permissions'}</summary>
        <p className="hint">
          {zh
            ? '脚本可读取当前登录状态下的页面内容。文件操作可能将本机文件上传到网站。仅对可信 Agent 开启。'
            : 'Scripts can read signed-in pages. File transfers can send local files to sites. Only enable these for trusted agents.'}
        </p>
        {permissions && (
          <div className="row ws-permissions">
            {(Object.keys(labels) as (keyof Permissions)[]).map((key) => (
              <label key={key} className="ws-select">
                <input
                  type="checkbox"
                  disabled={busy || (!permissions.enabled && key !== 'enabled')}
                  checked={permissions[key]}
                  onChange={(e) =>
                    command('set_permissions', { ...permissions, [key]: e.target.checked })
                  }
                />
                {labels[key]}
              </label>
            ))}
          </div>
        )}
      </details>
      {item.isOpen && (
        <details>
          <summary>
            {zh ? '标签页与资源占用' : 'Tabs and resources'} · {item.tabs?.length ?? 0}
          </summary>
          {item.tabs?.map((tab) => (
            <div className="row ws-line" key={tab.tabId}>
              <span className="ellip" title={tab.url}>
                {tab.active ? '● ' : ''}
                {tab.title || tab.url}
              </span>
              {tab.suspended && <small>{zh ? '已休眠' : 'Suspended'}</small>}
              <button
                disabled={busy || tab.active}
                onClick={() => command('activate_tab', { target: tab.tabId })}
              >
                {zh ? '切换' : 'Activate'}
              </button>
              <button
                className="ghost"
                disabled={busy || item.tabs.length === 1}
                onClick={() => {
                  if (
                    window.confirm(
                      zh
                        ? '关闭标签页？未保存的内容可能丢失。'
                        : 'Close this tab? Unsaved changes may be lost.'
                    )
                  )
                    command('close_tab', { target: tab.tabId })
                }}
              >
                {t.close}
              </button>
            </div>
          ))}
          <div className="row ws-account">
            <button
              disabled={busy}
              onClick={() =>
                void run(async () =>
                  setStats(await window.api.command<Stats>('identity_stats', { identity }))
                )
              }
            >
              {zh ? '查看资源占用' : 'Inspect resources'}
            </button>
            {stats && (
              <code>
                {(stats.memoryKB / 1024).toFixed(1)} MB · CPU {stats.cpu.toFixed(1)}% ·{' '}
                {stats.processes} {zh ? '个进程' : 'processes'} · {stats.suspended}{' '}
                {zh ? '已休眠' : 'suspended'}
              </code>
            )}
            {item.lastUsedAt && (
              <small>
                {zh ? '上次使用' : 'Last used'}{' '}
                {new Date(item.lastUsedAt).toLocaleString(zh ? 'zh-CN' : 'en-GB')}
              </small>
            )}
          </div>
        </details>
      )}
      <ProxyPanel
        zh={zh}
        t={t}
        proxy={item.proxy}
        busy={busy}
        onSave={(input) => run(() => window.api.identity.setProxy(identity, input))}
        onClear={() => run(() => window.api.identity.clearProxy(identity))}
        onTest={() => window.api.identity.testProxy(identity)}
      />
    </>
  )
}
