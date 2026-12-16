import { useEffect, useState, useMemo, useRef } from 'react'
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

const pinKey = 'personae.favoriteIdentities'
function savedPins(): string[] {
  try {
    const data = JSON.parse(localStorage.getItem(pinKey) || '[]')
    return Array.isArray(data) ? data.filter((v) => typeof v === 'string') : []
  } catch {
    return []
  }
}

export function Workspace({
  identities,
  lang,
  dashboard,
  refresh
}: WorkspaceProps): React.JSX.Element {
  const t = DICTS[lang],
    zh = lang === 'zh'
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState('')
  const [filter, setFilter] = useState('')
  const [sort, setSort] = useState('')
  const [pins, setPins] = useState(savedPins)
  const [selection, setSelection] = useState<string[]>([])
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [reveal, setReveal] = useState('')
  const root = useRef<HTMLElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const nameField = useRef<HTMLInputElement>(null)
  const selectAll = useRef<HTMLInputElement>(null)
  const isAdding = adding || !identities.length
  function reset(): void {
    setQuery('')
    setGroup('')
    setFilter('')
    setSelection([])
  }
  function start(): void {
    setAdding(true)
    setError('')
    nameField.current?.focus()
  }
  useEffect(() => {
    function shortcut(e: KeyboardEvent): void {
      if (
        e.isComposing ||
        e.defaultPrevented ||
        e.altKey ||
        !root.current?.getClientRects().length ||
        document.querySelector('dialog[open],[aria-modal=true]')
      )
        return
      const mod = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      const editable =
        e.target instanceof HTMLElement &&
        e.target.closest('input,textarea,select,[contenteditable]')
      if ((mod && key === 'f') || (!mod && !editable && key === '/')) {
        e.preventDefault()
        ;(search.current || nameField.current)?.select()
      } else if (mod && key === 'n') {
        e.preventDefault()
        start()
      }
    }
    function show(e: Event): void {
      reset()
      setReveal((e as CustomEvent<string>).detail)
    }
    window.addEventListener('keydown', shortcut)
    window.addEventListener('personae:reveal', show)
    return () => {
      window.removeEventListener('keydown', shortcut)
      window.removeEventListener('personae:reveal', show)
    }
  }, [])
  useEffect(() => {
    if (adding) nameField.current?.focus()
  }, [adding])
  useEffect(() => {
    if (!reveal) return
    const frame = requestAnimationFrame(() => {
      const row = document.getElementById('identity-' + reveal)
      row?.focus({ preventScroll: true })
      row?.scrollIntoView({ block: 'nearest' })
      setReveal('')
    })
    return () => cancelAnimationFrame(frame)
  }, [reveal])
  useEffect(() => {
    if (!notice || busy) return
    const id = setTimeout(() => setNotice(''), 3500)
    return () => clearTimeout(id)
  }, [notice, busy])
  const sessions = new Map(dashboard?.sessions.map((s) => [s.identity, s]))
  const groups = Array.from(new Set(identities.map((i) => i.group).filter(Boolean)))
  const activeGroup = groups.includes(group) ? group : ''
  const sorted = useMemo(() => {
    const favorites = new Set(pins)
    return identities
      .map((item, i) => ({ item, color: identityColor(i), pinned: favorites.has(item.id) }))
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
        if (sort === 'name')
          return a.item.name.localeCompare(b.item.name, undefined, { numeric: true })
        if (sort === 'recent') return (b.item.lastUsedAt || 0) - (a.item.lastUsedAt || 0)
        if (sort === 'new') return b.item.createdAt - a.item.createdAt
        return 0
      })
  }, [identities, pins, sort])
  const needle = query.trim().toLowerCase()
  const visible = sorted.filter(({ item: i, pinned }) => {
    const s = sessions.get(i.id)
    if (activeGroup && activeGroup !== i.group) return false
    if (filter === 'pinned' && !pinned) return false
    if (filter === 'open' && !i.isOpen) return false
    if (filter === 'waiting' && s?.status !== 'waiting_user') return false
    if (filter === 'active' && !s) return false
    if (filter === 'expired' && !dashboard?.accounts[i.id]?.some((a) => a.status === 'signed_out'))
      return false
    return (
      !needle ||
      [
        i.name,
        i.id,
        i.title,
        i.group,
        i.currentUrl,
        i.homeUrl,
        s?.clientName,
        ...(i.tags || []),
        ...(dashboard?.accounts[i.id] || []).map((a) => a.name)
      ]
        .join(' ')
        .toLowerCase()
        .includes(needle)
    )
  })
  const included = new Set(visible.map(({ item }) => item.id))
  const chosen = new Set(selection)
  const selected = visible.filter(({ item }) => chosen.has(item.id))
  useEffect(() => {
    if (selectAll.current)
      selectAll.current.indeterminate = !!selected.length && selected.length < visible.length
  }, [selected.length, visible.length])
  function pin(id: string): void {
    const next = pins.includes(id) ? pins.filter((x) => x !== id) : [...pins, id]
    setPins(next)
    try {
      localStorage.setItem(pinKey, JSON.stringify(next))
    } catch {
      setError(zh ? '收藏仅本次有效' : 'Favorites will only last this session.')
    }
  }
  async function run(work: () => Promise<void>): Promise<void> {
    setError('')
    setNotice('')
    setBusy(true)
    try {
      await work()
    } catch (err) {
      setError(String(err).split('Error: ').pop() || String(err))
    } finally {
      setBusy(false)
      await refresh()
    }
  }
  async function add(form: HTMLFormElement): Promise<void> {
    const data = new FormData(form)
    const name = String(data.get('name')).trim()
    if (!name) throw Error(zh ? '请输入身份名称' : 'Enter a name')
    const url = String(data.get('homeUrl')).trim()
    if (url && /^[a-z]+:\/\//i.test(url) && !/^https?:\/\//i.test(url))
      throw Error(zh ? '仅支持 HTTP 和 HTTPS' : 'Use HTTP or HTTPS')
    const item = await window.api.identity.add(name, url || undefined)
    form.reset()
    setAdding(false)
    reset()
    setReveal(item.id)
    setNotice(zh ? '已添加 ' + name : 'Added ' + name)
  }
  async function bulk(mode: 'open' | 'close'): Promise<void> {
    const items = selected.filter(({ item }) => item.isOpen === (mode === 'close'))
    if (
      mode === 'close' &&
      !window.confirm(
        zh
          ? '关闭所选的 ' + items.length + ' 个窗口？进行中的任务将中断，未保存的内容可能丢失。'
          : 'Close ' +
              items.length +
              ' windows? Running tasks may stop and unsaved work may be lost.'
      )
    )
      return
    const failed: string[] = []
    for (const [i, { item }] of items.entries()) {
      setNotice(
        (mode === 'open' ? (zh ? '正在打开' : 'Opening') : zh ? '正在关闭' : 'Closing') +
          ' ' +
          (i + 1) +
          ' / ' +
          items.length +
          ' · ' +
          item.name
      )
      try {
        await window.api.identity[mode](item.id)
      } catch {
        failed.push(item.id)
      }
    }
    setSelection(failed)
    setNotice(
      (mode === 'open' ? (zh ? '已打开' : 'Opened') : zh ? '已关闭' : 'Closed') +
        ' ' +
        (items.length - failed.length) +
        ' / ' +
        items.length
    )
    if (failed.length)
      throw Error(
        zh
          ? '失败的身份已保留选中，请检查后重试。'
          : 'Failed identities are still selected. Review them before retrying.'
      )
  }
  return (
    <section ref={root} className="ws-card">
      <div className="ws-heading">
        <h2>
          {identities.length
            ? t.browserIdentities
            : zh
              ? '添加第一个身份'
              : 'Add your first identity'}
          {!!identities.length && (
            <span>
              {visible.length === identities.length
                ? identities.length
                : visible.length + ' / ' + identities.length}
            </span>
          )}
        </h2>
        {!!identities.length && (
          <button
            className={adding ? 'ghost' : 'primary'}
            onClick={() => (adding ? setAdding(false) : start())}
          >
            {adding ? (zh ? '取消' : 'Cancel') : '+ ' + t.addIdentity}
          </button>
        )}
      </div>
      {isAdding && (
        <form
          className="ws-create"
          onKeyDown={(e) => {
            if (e.key === 'Escape') setAdding(false)
          }}
          onSubmit={(e) => {
            e.preventDefault()
            const form = e.currentTarget
            void run(() => add(form))
          }}
        >
          {!identities.length && <p>{t.emptyHint}</p>}
          <label>
            {zh ? '身份名称' : 'Identity name'}
            <input
              ref={nameField}
              name="name"
              required
              maxLength={120}
              placeholder={t.namePlaceholder}
            />
          </label>
          <label>
            {zh ? '主页（选填）' : 'Home URL (optional)'}
            <input name="homeUrl" placeholder="https://example.com" />
          </label>
          <button className="primary" disabled={busy}>
            {t.addIdentity}
          </button>
        </form>
      )}
      {!!identities.length && (
        <div className="ws-filter">
          <label className="ws-search">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="10" cy="10" r="7" />
              <path d="M15 15l6 6" />
            </svg>
            <input
              type="search"
              ref={search}
              placeholder={
                zh ? '搜索身份、站点、标签或 Agent' : 'Search identities, sites, tags or agents'
              }
              aria-label={zh ? '搜索身份' : 'Find identities'}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setSelection([])
              }}
            />
            {!query && <kbd>/</kbd>}
          </label>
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
            aria-label={zh ? '筛选' : 'Filter'}
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value)
              setSelection([])
            }}
          >
            <option value="">{zh ? '全部状态' : 'All states'}</option>
            <option value="pinned">{zh ? '已收藏' : 'Favorites'}</option>
            <option value="open">{zh ? '已打开' : 'Open'}</option>
            <option value="active">{zh ? '有控制会话' : 'In session'}</option>
            <option value="waiting">{zh ? '待接管' : 'Waiting for you'}</option>
            <option value="expired">{zh ? '需要登录' : 'Sign-in needed'}</option>
          </select>
          <select
            aria-label={zh ? '排序' : 'Sort'}
            value={sort}
            onChange={(e) => setSort(e.target.value)}
          >
            <option value="">{zh ? '默认排序' : 'Default order'}</option>
            <option value="recent">{zh ? '最近使用' : 'Recently used'}</option>
            <option value="name">{zh ? '名称排序' : 'Name A–Z'}</option>
            <option value="new">{zh ? '最新添加' : 'Newest first'}</option>
          </select>
        </div>
      )}
      {!!visible.length && (
        <div className="ws-bulk">
          <label className="ws-select">
            <input
              ref={selectAll}
              type="checkbox"
              disabled={busy}
              checked={selected.length === visible.length}
              onChange={(e) => setSelection(e.target.checked ? [...included] : [])}
            />
            {selected.length
              ? selected.length + (zh ? ' 个已选' : ' selected')
              : zh
                ? '全选'
                : 'Select all'}
          </label>
          {!!selected.length && (
            <>
              <button
                disabled={busy || selected.every((i) => i.item.isOpen)}
                onClick={() => void run(() => bulk('open'))}
              >
                {zh ? '批量打开' : 'Open selected'}
              </button>
              <button
                disabled={busy || selected.every((i) => !i.item.isOpen)}
                onClick={() => void run(() => bulk('close'))}
              >
                {zh ? '批量关闭' : 'Close selected'}
              </button>
              <button className="ghost" disabled={busy} onClick={() => setSelection([])}>
                {zh ? '取消选择' : 'Clear selection'}
              </button>
            </>
          )}
          {notice && <span role="status">{notice}</span>}
        </div>
      )}
      {error && (
        <div role="alert" className="err">
          {error}
        </div>
      )}
      {!!identities.length && !visible.length && (
        <div className="ws-empty">
          {zh ? '没有匹配的身份' : 'No matching identities'}{' '}
          <button onClick={reset}>{zh ? '清除筛选' : 'Clear filters'}</button>
        </div>
      )}
      <div className="ws-list">
        {sorted.map(({ item: i, color, pinned }) => (
          <IdentityRow
            key={i.id}
            item={i}
            hidden={!included.has(i.id)}
            pinned={pinned}
            pin={() => pin(i.id)}
            color={color}
            lang={lang}
            refresh={refresh}
            selected={chosen.has(i.id)}
            toggle={() =>
              setSelection((s) => (s.includes(i.id) ? s.filter((id) => id !== i.id) : [...s, i.id]))
            }
            session={sessions.get(i.id)}
            accounts={dashboard?.accounts[i.id] ?? []}
            permissions={dashboard?.permissions[i.id]}
          />
        ))}
      </div>
    </section>
  )
}
