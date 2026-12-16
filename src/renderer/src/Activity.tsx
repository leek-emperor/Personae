import { useState } from 'react'
import type { Dashboard } from '../../shared/sessions'
import type { IdentityState } from '../../preload/types'
import type { Lang } from './i18n'

interface ActivityProps {
  identities: IdentityState[]
  dashboard: Dashboard | null
  lang: Lang
  refresh: () => Promise<void>
}

export function Activity({
  identities,
  dashboard,
  lang,
  refresh
}: ActivityProps): React.JSX.Element {
  const zh = lang === 'zh'
  const [identity, setIdentity] = useState('')
  const [failed, setFailed] = useState(false)
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const names = new Map(identities.map((i) => [i.id, i.name]))
  const rows = (dashboard?.trace ?? [])
    .filter(
      (r) =>
        (!identity || r.identity === identity) &&
        (!failed || !r.ok) &&
        [r.clientName, r.action].join(' ').toLowerCase().includes(query.toLowerCase().trim())
    )
    .sort((a, b) => b.time - a.time)
  async function clear(): Promise<void> {
    if (
      !identity ||
      !window.confirm(zh ? '清空该身份的全部操作历史？' : 'Clear all activity for this identity?')
    )
      return
    setError('')
    try {
      await window.api.command('clear_trace', { identity })
      await refresh()
    } catch (e) {
      setError(String(e))
    }
  }
  return (
    <section className="card">
      <h2>
        {zh ? '操作历史' : 'Activity'}
        <span className="count">{rows.length}</span>
      </h2>
      <div className="row ws-filter">
        <select
          value={identity}
          aria-label={zh ? '按身份筛选' : 'Filter by identity'}
          onChange={(e) => setIdentity(e.target.value)}
        >
          <option value="">{zh ? '全部身份' : 'All identities'}</option>
          {identities.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name}
            </option>
          ))}
        </select>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={zh ? '搜索 Agent 或操作' : 'Find an agent or action'}
        />
        <label className="ws-select">
          <input type="checkbox" checked={failed} onChange={(e) => setFailed(e.target.checked)} />
          {zh ? '仅失败' : 'Failures'}
        </label>
        {identity && (
          <button className="danger" onClick={() => void clear()}>
            {zh ? '清空该身份历史' : 'Clear identity history'}
          </button>
        )}
      </div>
      {error && (
        <div className="err" role="alert">
          {error}
        </div>
      )}
      {rows.length === 0 ? (
        <div className="empty">{zh ? '没有符合条件的记录' : 'No matching activity'}</div>
      ) : (
        <div className="ws-table">
          <table>
            <thead>
              <tr>
                {(zh
                  ? ['时间', '身份', '控制者', '操作', '耗时', '结果']
                  : ['Time', 'Identity', 'Controller', 'Action', 'Duration', 'Result']
                ).map((title) => (
                  <th key={title}>{title}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, index) => (
                <tr key={r.time + '-' + index}>
                  <td>{new Date(r.time).toLocaleString(zh ? 'zh-CN' : 'en-GB')}</td>
                  <td>{names.get(r.identity) ?? r.identity}</td>
                  <td>{r.clientName}</td>
                  <td>
                    <code>{r.action}</code>
                  </td>
                  <td>{r.duration} ms</td>
                  <td className={r.ok ? 'ok-txt' : 'bad'}>
                    {r.ok ? (zh ? '成功' : 'OK') : zh ? '失败' : 'Failed'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
