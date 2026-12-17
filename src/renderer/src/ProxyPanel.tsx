import { Select } from './Select'
import { parseProxyInput } from '../../main/proxy'
import { useState } from 'react'
import type { ProxyState, ProxyTestResult, ProxyInput } from '../../preload/types'
import type { Dict } from './i18n'

/**
 * 单个身份的代理设置面板。
 *
 * 拆成独立组件，避免 App.tsx 里每个身份卡片都塞一堆本地表单状态。
 * 设计约束：
 *   · 密码永远不从主进程回传，所以编辑已有代理时密码框留空表示「不改」；
 *     用 hasPassword 提示「已保存」而不是回填明文。
 *   · 测试连接结果内联显示，不打断表单。
 */
export function ProxyPanel({
  t,
  proxy,
  busy,
  onSave,
  zh,
  onClear,
  onTest
}: {
  t: Dict
  proxy: ProxyState | null
  busy: boolean
  onSave: (input: ProxyInput) => Promise<void>
  zh: boolean
  onClear: () => Promise<void>
  onTest: () => Promise<ProxyTestResult>
}): React.JSX.Element {
  const [scheme, setScheme] = useState(proxy?.scheme ?? 'http')
  const [host, setHost] = useState(proxy?.host ?? '')
  const [port, setPort] = useState(proxy?.port ? String(proxy.port) : '')
  const [username, setUsername] = useState(proxy?.username ?? '')
  const [password, setPassword] = useState('')
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<ProxyTestResult | null>(null)

  const changed =
    !!password ||
    scheme !== (proxy?.scheme ?? 'http') ||
    host !== (proxy?.host ?? '') ||
    port !== String(proxy?.port ?? '') ||
    username !== (proxy?.username ?? '')
  const save = async (): Promise<void> => {
    setResult(null)
    const input: ProxyInput = { scheme, host, port, username }
    // 密码留空 = 保持原有；填了才提交
    if (password) input.password = password
    await onSave(input)
    setPassword('')
  }

  const clear = async (): Promise<void> => {
    if (!window.confirm(zh ? '移除代理并切换为直连？' : 'Remove proxy and connect directly?'))
      return
    setResult(null)
    await onClear()
    setScheme('http')
    setHost('')
    setPort('')
    setUsername('')
    setPassword('')
  }

  const test = async (): Promise<void> => {
    setTesting(true)
    setResult(null)
    try {
      setResult(await onTest())
    } catch (e) {
      setResult({ ok: false, error: String(e) })
    } finally {
      setTesting(false)
    }
  }

  return (
    <details className="proxy-panel">
      <summary>
        {t.proxySummary}
        {proxy ? (
          <span className="proxy-current">
            {' '}
            · {proxy.scheme}://{proxy.host}:{proxy.port}
          </span>
        ) : (
          <span className="dim"> · {t.proxyNone}</span>
        )}
      </summary>

      <div className="proxy-form" onInput={() => setResult(null)}>
        <div className="row">
          <Select
            value={scheme}
            label={t.proxyScheme}
            onChange={(next) => {
              setScheme(next as ProxyState['scheme'])
              setResult(null)
            }}
            options={[
              { value: 'http', label: 'HTTP' },
              { value: 'https', label: 'HTTPS' },
              { value: 'socks5', label: 'SOCKS5' }
            ]}
          />
          <input
            aria-label={t.proxyHost}
            placeholder={t.proxyHost}
            value={host}
            onChange={(e) => setHost(e.target.value)}
            onPaste={(event) => {
              const value = event.clipboardData.getData('text').trim()
              if (!value.includes('://')) return
              event.preventDefault()
              const config = parseProxyInput(value)
              if ('error' in config) {
                setResult({
                  ok: false,
                  error: zh ? config.error : 'Check proxy protocol, host and port.'
                })
                return
              }
              setResult(null)
              setHost(config.host)
              setScheme(config.scheme)
              setPort(String(config.port))
              setUsername(config.username || '')
              setPassword(config.password || '')
            }}
            style={{ flex: 2 }}
          />
          <input
            aria-label={t.proxyPort}
            placeholder={t.proxyPort}
            value={port}
            onChange={(e) => setPort(e.target.value)}
            style={{ width: 76 }}
          />
        </div>
        <div className="row">
          <input
            aria-label={t.proxyUser}
            placeholder={t.proxyUser}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
          <input
            type="password"
            autoComplete="new-password"
            aria-label={t.proxyPass}
            placeholder={proxy?.hasPassword ? t.proxyPassKept : t.proxyPass}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>

        <p className="proxy-hint">{t.proxyPasteHint}</p>
        {proxy?.hasPassword && !proxy.secretEncrypted && (
          <p className="proxy-warn">{t.proxyPlaintextWarn}</p>
        )}

        <div className="row">
          <button
            className="primary"
            disabled={busy || !changed || !host || (!port && !host.includes('://'))}
            onClick={() => void save()}
          >
            {t.proxySave}
          </button>
          <button
            className="ghost"
            disabled={busy || !proxy || testing || changed}
            title={changed ? (zh ? '请先保存代理' : 'Save changes before testing') : undefined}
            onClick={() => void test()}
          >
            {testing ? t.proxyTesting : t.proxyTest}
          </button>
          {proxy && (
            <button className="danger" disabled={busy} onClick={() => void clear()}>
              {t.proxyClear}
            </button>
          )}
        </div>

        {result && (
          <div className={result.ok ? 'note ok' : 'note bad-note'}>
            {result.ok ? t.proxyTestOk(result.ip ?? '?') : t.proxyTestFail(result.error ?? '')}
          </div>
        )}
      </div>
    </details>
  )
}
