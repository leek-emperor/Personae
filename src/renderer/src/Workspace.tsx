import { useState } from 'react'
import type { IdentityState } from '../../preload/types'
import type { Dashboard } from '../../shared/sessions'
import { identityColor } from '../../shared/colors'
import { DICTS, type Lang } from './i18n'
import { IdentityRow } from './IdentityRow'

interface WorkspaceProps {
  identities: IdentityState[]
  lang: Lang
  dashboard: Dashboard | null
  refresh: () => Promise<void>
}

export function Workspace({
  identities,
  lang,
  dashboard,
  refresh
}: WorkspaceProps): React.JSX.Element {
  const t = DICTS[lang]
  const zh = lang === 'zh'
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState('')
  const [filter, setFilter] = useState('')
  const [selection, setSelection] = useState<string[]>([])
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const sessions = new Map(dashboard?.sessions.map((s) => [s.identity, s]))
  const groups = Array.from(new Set(identities.map((i) => i.group).filter(Boolean)))
  const activeGroup = groups.includes(group) ? group : ''
  const visible = identities.filter((i) => {
    const session = sessions.get(i.id)
    if (filter === 'open' && !i.isOpen) return false
    if (filter === 'waiting' && session?.status !== 'waiting_user') return false
    if (filter === 'active' && !session) return false
    if (filter === 'expired' && !dashboard?.accounts[i.id]?.some((a) => a.status === 'signed_out'))
      return false
    if (activeGroup && activeGroup !== i.group) return false
    return [
      i.name,
      i.title,
      i.group,
      i.currentUrl,
      i.homeUrl,
      session?.clientName,
      ...(i.tags ?? [])
    ]
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase())
  })
  const selected = visible.filter((i) => selection.includes(i.id))
  const isAdding = adding || !identities.length
  async function run(work: () => Promise<void>): Promise<void> {
    setError('')
    setBusy(true)
    try {
      await work()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
      await refresh()
    }
  }
  async function add(form: HTMLFormElement): Promise<void> {
    const data = new FormData(form)
    const name = String(data.get('name')).trim()
    if (!name) throw new Error(zh ? '请输入身份名称' : 'Enter an identity name')
    await window.api.identity.add(name, String(data.get('homeUrl')).trim() || undefined)
    form.reset()
    setAdding(false)
    setGroup('')
    setFilter('')
    setQuery('')
  }
  async function bulk(mode: 'open' | 'close'): Promise<void> {
    const changed = selected.filter((i) => i.isOpen === (mode === 'close'))
    if (
      mode === 'close' &&
      !window.confirm(
        zh
          ? '关闭所选窗口？未保存的内容可能丢失。'
          : 'Close selected windows? Unsaved changes may be lost.'
      )
    )
      return
    const failed: string[] = []
    // Serial window creation also avoids opening hundreds of renderers at once.
    for (const item of changed) {
      try {
        await window.api.identity[mode](item.id)
      } catch (e) {
        failed.push(item.name + ' · ' + String(e))
      }
    }
    setSelection([])
    if (failed.length) throw new Error(failed.join('\n'))
  }
  return (
    <section className="card ws-card">
      <div className="row ws-heading">
        <h2>
          {t.browserIdentities}{' '}
          <span>
            {visible.length} / {identities.length}
          </span>
        </h2>
        {identities.length > 0 && (
          <button className={adding ? 'ghost' : 'primary'} onClick={() => setAdding(!adding)}>
            {adding ? (zh ? '取消' : 'Cancel') : '+ ' + t.addIdentity}
          </button>
        )}
      </div>
      {!identities.length && <p className="hint">{t.emptyHint}</p>}
      {isAdding && (
        <form
          className="row ws-create"
          onSubmit={(event) => {
            event.preventDefault()
            const form = event.currentTarget
            void run(() => add(form))
          }}
        >
          <input
            name="name"
            required
            maxLength={120}
            aria-label={t.namePlaceholder}
            placeholder={t.namePlaceholder}
          />
          <input
            name="homeUrl"
            aria-label={t.homeUrlPlaceholder}
            placeholder={t.homeUrlPlaceholder}
          />
          <button className="primary" disabled={busy}>
            {t.addIdentity}
          </button>
        </form>
      )}
      {identities.length > 0 && (
        <div className="row ws-filter">
          <label className="ws-select">
            <input
              type="checkbox"
              disabled={busy || !visible.length}
              checked={!!visible.length && selected.length === visible.length}
              onChange={(e) => setSelection(e.target.checked ? visible.map((i) => i.id) : [])}
            />
            {zh ? '全选' : 'All'}
          </label>
          <input
            type="search"
            placeholder={
              zh ? '搜索名称、站点、标签或 Agent' : 'Search names, sites, tags or agents'
            }
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setSelection([])
            }}
          />
          <select
            aria-label={zh ? '分组' : 'Group'}
            value={activeGroup}
            onChange={(e) => {
              setGroup(e.target.value)
              setSelection([])
            }}
          >
            <option value="">{zh ? '全部分组' : 'All groups'}</option>
            {groups.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
          <select
            aria-label={zh ? '状态' : 'Status'}
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value)
              setSelection([])
            }}
          >
            <option value="">{zh ? '全部状态' : 'All states'}</option>
            <option value="open">{zh ? '已打开' : 'Open'}</option>
            <option value="active">{zh ? '有控制会话' : 'In session'}</option>
            <option value="waiting">{zh ? '等待人工处理' : 'Waiting for you'}</option>
            <option value="expired">{zh ? '需要登录' : 'Sign-in needed'}</option>
          </select>
        </div>
      )}
      {!!selected.length && (
        <div className="row ws-bulk">
          <strong>
            {selected.length} {zh ? '个已选' : 'selected'}
          </strong>
          <button
            disabled={busy || selected.every((i) => i.isOpen)}
            onClick={() => void run(() => bulk('open'))}
          >
            {zh ? '批量打开' : 'Open selected'}
          </button>
          <button
            disabled={busy || selected.every((i) => !i.isOpen)}
            onClick={() => void run(() => bulk('close'))}
          >
            {zh ? '批量关闭' : 'Close selected'}
          </button>
          <button className="ghost" onClick={() => setSelection([])}>
            {zh ? '取消选择' : 'Clear selection'}
          </button>
        </div>
      )}
      {error && (
        <div className="err" role="alert">
          {error}
        </div>
      )}
      {identities.length > 0 && !visible.length && (
        <div className="empty">{zh ? '没有匹配的身份' : 'No matching identities'}</div>
      )}
      <div className="list">
        {visible.map((i) => (
          <IdentityRow
            key={i.id}
            item={i}
            color={identityColor(identities.indexOf(i))}
            lang={lang}
            refresh={refresh}
            selected={selection.includes(i.id)}
            toggle={() =>
              setSelection((s) => (s.includes(i.id) ? s.filter((id) => id !== i.id) : [...s, i.id]))
            }
            session={sessions.get(i.id)}
            accounts={dashboard?.accounts[i.id] ?? []}
            permissions={
              dashboard
                ? (dashboard.permissions[i.id] ?? { enabled: true, raw: false, files: false })
                : undefined
            }
          />
        ))}
      </div>
    </section>
  )
}
