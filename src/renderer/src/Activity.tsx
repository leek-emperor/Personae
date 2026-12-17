import { Select } from './Select'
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
  const [limit, setLimit] = useState(60)
  const stamp = new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-GB', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  })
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
    <section className="card history">
      <h2>
        {zh ? '执行记录' : 'Action log'}
        <span className="count">{rows.length}</span>
      </h2>
      <div className="row filters">
        <Select
          value={identity}
          label={zh ? '按身份筛选' : 'Filter by identity'}
          onChange={(next) => {
            setIdentity(next)
            setLimit(60)
          }}
          options={[
            { value: '', label: zh ? '全部身份' : 'All identities' },
            ...identities.map((item) => ({ value: item.id, label: item.name }))
          ]}
        />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={zh ? '搜索 Agent 或操作' : 'Find an agent or action'}
        />
        <label className="only-failed">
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
        <div className="empty">
          {!dashboard?.trace.length ? (
            zh ? (
              '还没有操作。连接 Agent 或回放技能后，这里会显示执行记录。'
            ) : (
              'Connect an agent or replay a skill to see its actions here.'
            )
          ) : (
            <>
              <p>{zh ? '没有符合条件的记录' : 'No matching activity'}</p>
              <button
                onClick={() => {
                  setIdentity('')
                  setQuery('')
                  setFailed(false)
                }}
              >
                {zh ? '重置筛选' : 'Reset filters'}
              </button>
            </>
          )}
        </div>
      ) : (
        <div className="history-scroll">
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
              {rows.slice(0, limit).map((r, index) => (
                <tr key={r.time + '-' + index}>
                  <td>{stamp.format(r.time)}</td>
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
          {rows.length > limit && (
            <button className="more" onClick={() => setLimit(limit + 60)}>
              {zh ? '显示更多' : 'Show more'}
            </button>
          )}
        </div>
      )}
    </section>
  )
}
