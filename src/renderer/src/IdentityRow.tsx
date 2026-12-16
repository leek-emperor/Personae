import { useState } from 'react'
import type { IdentityState } from '../../preload/types'
import type { Session, Account, Permissions } from '../../shared/sessions'
import { DICTS, type Lang } from './i18n'
import Recorder from './Recorder'
import Chat from './Chat'
import Remote from './Remote'
import { IdentitySettings } from './IdentitySettings'

interface RowProps {
  item: IdentityState
  color: string
  lang: Lang
  selected: boolean
  toggle: () => void
  accounts: Account[]
  permissions?: Permissions
  session?: Session
  refresh: () => Promise<void>
}

function site(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

export function IdentityRow({
  item,
  color,
  lang,
  refresh,
  selected,
  toggle,
  accounts,
  permissions,
  session
}: RowProps): React.JSX.Element {
  const t = DICTS[lang]
  const zh = lang === 'zh'
  const identity = item.id
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [settings, setSettings] = useState(false)
  const [chat, setChat] = useState(false)
  const [startedChat, setStartedChat] = useState(false)
  const host = site(item.currentUrl || item.homeUrl)
  const expired = accounts.filter((account) => account.status === 'signed_out')
  const current = accounts.find((account) => account.host === host)
  const states = {
    running: zh ? '执行中' : 'Running',
    paused: zh ? '已暂停' : 'Paused',
    waiting_user: zh ? '等待人工处理' : 'Waiting for you',
    manual: zh ? '人工控制' : 'Manual'
  }
  async function run(action: () => Promise<unknown>): Promise<void> {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
      await refresh()
    }
  }
  function control(name: string): void {
    void run(async () => {
      await window.api.command(name, { identity })
      if (name === 'takeover_session') await window.api.identity.open(identity)
    })
  }
  return (
    <article
      className={'item ws-item ' + (item.isOpen ? 'open' : '')}
      style={{ '--idc': color } as React.CSSProperties}
    >
      <div className="item-head">
        <div className="id-name">
          <label className="ws-select">
            <input
              type="checkbox"
              checked={selected}
              onChange={toggle}
              aria-label={(zh ? '选择 ' : 'Select ') + item.name}
            />
            <span className={'dot ' + (item.isOpen ? 'on' : '')} />
            <strong title={item.name}>{item.name}</strong>
          </label>
          <span className={'badge ' + (item.isOpen ? 'on' : '')}>
            {item.isOpen ? t.live : t.idle}
          </span>
          {item.proxy && <span className="badge proxy">{t.proxyBadge(item.proxy.scheme)}</span>}
          {permissions && !permissions.enabled && (
            <span className="badge">{zh ? 'Agent 已禁用' : 'Agents off'}</span>
          )}
        </div>
        <div className="row">
          <Recorder key={identity} identity={identity} lang={lang} />
          <button
            aria-expanded={chat}
            onClick={() => {
              setStartedChat(true)
              setChat(!chat)
            }}
          >
            {zh ? '对话' : 'Chat'}
          </button>
          <button className="ghost" aria-expanded={settings} onClick={() => setSettings(!settings)}>
            {zh ? '管理' : 'Manage'}
          </button>
          <button
            className="primary"
            disabled={busy}
            onClick={() => void run(() => window.api.identity.open(identity))}
          >
            {item.isOpen ? t.focus : t.openWindow}
          </button>
          {item.isOpen && (
            <button
              className="ghost"
              disabled={busy}
              onClick={() => void run(() => window.api.identity.close(identity))}
            >
              {t.close}
            </button>
          )}
        </div>
      </div>
      <div className="row ws-meta">
        {item.group && <span className="ws-tag">{item.group}</span>}
        {item.tags?.map((tag) => (
          <span key={tag}>#{tag}</span>
        ))}
        {item.isOpen && (
          <span>
            {item.tabs?.length ?? 1} {zh ? '个标签页' : 'tabs'}
          </span>
        )}
        <span className="ellip" title={item.title ?? host}>
          {[host, item.title, current?.name].filter(Boolean).join(' · ')}
        </span>
        {!!expired.length && (
          <button
            className="ws-login"
            onClick={() => setSettings(true)}
            title={expired.map((a) => a.host).join(', ')}
          >
            {expired.length} {zh ? '个站点需要登录' : 'sites need sign-in'}
          </button>
        )}
      </div>
      {session && (
        <div className={'ws-session ' + session.status}>
          <div className="row">
            <b>{states[session.status]}</b>
            <span className="ellip">{session.clientName}</span>
            <code>{session.action}</code>
            <small>
              {zh ? '开始于' : 'Since'} {new Date(session.startedAt).toLocaleTimeString()}
            </small>
            {session.queue > 0 && (
              <small>
                {session.queue} {zh ? '个等待中' : 'queued'}
              </small>
            )}
          </div>
          {session.reason && <p>{session.reason}</p>}
          <div className="row">
            {session.status === 'running' ? (
              <button disabled={busy} onClick={() => control('pause_session')}>
                {zh ? '暂停' : 'Pause'}
              </button>
            ) : (
              <button disabled={busy} onClick={() => control('resume_session')}>
                {zh ? '交还 Agent' : 'Return to agent'}
              </button>
            )}
            {session.status !== 'manual' && (
              <button
                disabled={busy}
                className="primary"
                onClick={() => control('takeover_session')}
              >
                {zh ? '人工接管' : 'Take over'}
              </button>
            )}
            <button disabled={busy} className="ghost" onClick={() => control('release_session')}>
              {zh ? '释放会话' : 'Release'}
            </button>
          </div>
        </div>
      )}
      {error && (
        <div className="err" role="alert">
          {error}
        </div>
      )}
      {startedChat && (
        <div hidden={!chat} className="ws-chat">
          <Chat identity={identity} lang={lang} />
        </div>
      )}
      {settings && (
        <div className="ws-settings">
          <IdentitySettings
            item={item}
            lang={lang}
            accounts={accounts}
            permissions={permissions}
            busy={busy}
            run={run}
          />
          <Remote identity={identity} lang={lang} />
          <details>
            <summary>{zh ? '身份信息与删除' : 'Identity details and removal'}</summary>
            <dl>
              {Object.entries({
                id: identity,
                partition: item.partition,
                targetId: item.targetId ?? '—'
              }).map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>
                    <code>{value}</code>
                  </dd>
                </div>
              ))}
            </dl>
            <button
              className="danger"
              disabled={busy}
              onClick={() => {
                if (
                  window.confirm(
                    zh
                      ? '确认删除身份「' + item.name + '」？'
                      : 'Delete identity “' + item.name + '”?'
                  )
                )
                  void run(() => window.api.identity.remove(identity))
              }}
            >
              {t.remove}
            </button>
          </details>
        </div>
      )}
    </article>
  )
}
