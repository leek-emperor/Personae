import { useState, useRef } from 'react'
import type { IdentityState } from '../../preload/types'
import type { Session, Account, Permissions } from '../../shared/sessions'
import { DICTS, type Lang } from './i18n'
import Recorder from './Recorder'
import Chat from './Chat'
import Remote from './Remote'
import { IdentitySettings } from './IdentitySettings'

interface RowProps {
  pinned: boolean
  hidden: boolean
  pin: () => void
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
  pinned,
  hidden,
  pin,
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
  const drawer = useRef<HTMLDialogElement>(null)
  function manage(): void {
    setSettings(true)
    drawer.current?.showModal()
  }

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
      const message = String(e).split('Error: ').pop() || String(e)
      setError(
        (
          {
            ACTION_IN_PROGRESS: zh
              ? '请等待当前操作完成'
              : 'Wait for the current action to finish.',
            SESSION_BUSY: zh ? '此身份正由其他任务使用' : 'Another task controls this identity.',
            SESSION_PAUSED: zh ? '请先恢复会话' : 'Resume the session first.'
          } as Record<string, string>
        )[message] || message
      )
    } finally {
      setBusy(false)
      await refresh()
    }
  }
  function control(name: string): void {
    if (
      name === 'release_session' &&
      session?.action &&
      !window.confirm(
        zh ? '释放会话会中断当前操作，继续吗？' : 'Release control and interrupt this action?'
      )
    )
      return
    void run(async () => {
      await window.api.command(name, { identity })
      if (name === 'takeover_session') await window.api.identity.open(identity)
    })
  }
  return (
    <article
      id={'identity-' + identity}
      tabIndex={-1}
      hidden={hidden}
      className={
        'ws-item' +
        (selected ? ' selected' : '') +
        (session?.status === 'waiting_user' ? ' waiting' : '')
      }
      style={{ '--idc': color } as React.CSSProperties}
    >
      <div className="ws-head">
        <label className="ws-select">
          <input
            type="checkbox"
            checked={selected}
            onChange={toggle}
            aria-label={(zh ? '选择 ' : 'Select ') + item.name}
          />
        </label>
        <span className={'ws-avatar' + (item.isOpen ? ' live' : '')} aria-hidden="true">
          {Array.from(item.name.trim())[0]?.toUpperCase()}
        </span>
        <div className="ws-profile">
          <div className="ws-title">
            <strong title={item.name}>{item.name}</strong>
            <button
              className="ws-icon"
              aria-pressed={pinned}
              title={zh ? '收藏并置顶' : 'Favorite and pin'}
              onClick={pin}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 2.8l2.9 6 6.6 1-4.8 4.6 1.2 6.5-5.9-3-5.9 3 1.2-6.5-4.8-4.6 6.6-1z" />
              </svg>
            </button>
            {item.group && <span className="ws-tag">{item.group}</span>}
          </div>
          <div className="ws-meta" title={item.currentUrl || item.homeUrl}>
            {[host, current?.name, item.title, ...(item.tags || []).map((tag) => '#' + tag)]
              .filter(Boolean)
              .join(' · ')}
          </div>
          {item.proxy && <small>{t.proxyBadge(item.proxy.scheme)} </small>}
          {permissions && !permissions.enabled && (
            <small>{zh ? 'Agent 已禁用' : 'Agents off'}</small>
          )}
          {!!expired.length && (
            <button
              className="ws-login"
              onClick={manage}
              title={expired.map((a) => a.host).join(', ')}
            >
              {zh ? '需要登录' : 'Sign-in needed'}
            </button>
          )}
        </div>
        <div className={'ws-availability' + (item.isOpen ? ' live' : '')}>
          {item.isOpen
            ? item.tabs.length + (zh ? ' 个标签页' : item.tabs.length === 1 ? ' tab' : ' tabs')
            : t.idle}
        </div>
        <div className="ws-actions">
          <Recorder
            {...{ identityName: item.name }}
            key={identity}
            identity={identity}
            lang={lang}
          />
          <button
            className="ws-icon"
            title={zh ? '对话' : 'Chat'}
            aria-expanded={chat}
            onClick={() => {
              setStartedChat(true)
              setChat(!chat)
            }}
          >
            <svg aria-hidden="true" viewBox="0 0 24 24">
              <path d="M5 18a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-8l-5 3v-3zM8 9h8m-8 4h5" />
            </svg>
          </button>
          <button
            className="ws-icon"
            title={zh ? '管理身份' : 'Manage identity'}
            aria-haspopup="dialog"
            onClick={manage}
          >
            <svg aria-hidden="true" viewBox="0 0 24 24">
              <path d="M3 7h3m5 0h10M3 17h10m5 0h3" />
              <circle cx="8.5" cy="7" r="2.5" />
              <circle cx="15.5" cy="17" r="2.5" />
            </svg>
          </button>
          <button
            className="ws-launch"
            disabled={busy}
            onClick={() => void run(() => window.api.identity.open(identity))}
          >
            {item.isOpen ? t.focus : zh ? '打开' : 'Open'}
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 18 18 6M7 6h11v11" />
            </svg>
          </button>
          {item.isOpen && (
            <button
              className="ws-icon"
              disabled={busy}
              title={t.close}
              onClick={() => {
                if (
                  window.confirm(
                    zh
                      ? '关闭「' + item.name + '」的所有标签页？未保存的内容可能丢失。'
                      : 'Close all tabs for “' + item.name + '”? Unsaved changes may be lost.'
                  )
                )
                  void run(() => window.api.identity.close(identity))
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m6 6 12 12M18 6 6 18" />
              </svg>
            </button>
          )}
        </div>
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
      {error && !settings && (
        <div className="err" role="alert">
          {error}
        </div>
      )}
      {startedChat && (
        <div hidden={!chat} className="ws-chat">
          <Chat identity={identity} lang={lang} />
        </div>
      )}
      <dialog
        className="ws-settings"
        aria-label={(zh ? '管理身份 ' : 'Manage ') + item.name}
        ref={drawer}
        onClose={() => {
          setSettings(false)
          setError('')
        }}
      >
        {settings && (
          <>
            <header>
              <h3>{item.name}</h3>
              <button onClick={() => drawer.current?.close()}>{zh ? '完成' : 'Done'}</button>
            </header>
            {error && (
              <div role="alert" className="err">
                {error}
              </div>
            )}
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
          </>
        )}
      </dialog>
    </article>
  )
}
