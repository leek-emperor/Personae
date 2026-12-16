import { QRCodeSVG } from 'qrcode.react'
import { useEffect, useState } from 'react'

type Props = { identity: string; lang: 'zh' | 'en' }
type State = {
  status: 'off' | 'waiting' | 'paired'
  code?: string
  expiresAt?: number
  controller?: string
  action?: string
  monitor?: boolean
}

export default function Remote({ identity, lang }: Props): React.JSX.Element {
  return <Connection key={identity} identity={identity} lang={lang} />
}

function Connection({ identity, lang }: Props): React.JSX.Element {
  const t = (cn: string, en: string): string => (lang === 'zh' ? cn : en)
  const [state, setState] = useState<State>({ status: 'off' })
  const [url, setUrl] = useState('')
  const [monitor, setMonitor] = useState(false)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let disposed = false
    let timer: number
    async function refresh(): Promise<void> {
      try {
        const next = await window.api.command<State>('remote_status', { identity })
        if (disposed) return
        if (next.status === 'off' && state.status !== 'off')
          setMessage(
            lang === 'zh'
              ? '连接已结束。如需继续，请重新配对。'
              : 'Connection ended. Pair again to reconnect.'
          )
        if (next.status === 'paired' && state.status === 'waiting') setMessage('')
        setState(next)
        if (next.status !== 'off') timer = window.setTimeout(refresh, 1200)
      } catch (error) {
        if (!disposed) setMessage(String(error))
      }
    }
    if (!busy) void refresh()
    return () => {
      disposed = true
      window.clearTimeout(timer)
    }
  }, [identity, busy, lang, state.status])
  async function toggle(): Promise<void> {
    setMessage('')
    setBusy(true)
    try {
      const name = state.status === 'off' ? 'remote_start' : 'remote_stop'
      setState(await window.api.command<State>(name, { identity, url: url.trim(), lang, monitor }))
    } catch (error) {
      setMessage(String(error))
    } finally {
      setBusy(false)
    }
  }
  const active = state.status !== 'off'
  return (
    <details style={{ fontSize: 13, lineHeight: 1.6 }}>
      <summary style={{ cursor: 'pointer', color: active ? 'var(--ok)' : 'var(--fg-2)' }}>
        {t('远程协作', 'Remote access')} ·{' '}
        {active
          ? state.status === 'paired'
            ? t('已配对', 'Paired')
            : t('等待配对', 'Pairing')
          : t('已关闭', 'Off')}
      </summary>
      <div style={{ display: 'grid', gap: 10, padding: '10px 0', overflowWrap: 'anywhere' }}>
        {!active && (
          <>
            <span>
              {t(
                '仅连接你信任的自建中继。此身份可配对一台设备，15 分钟后断开。远程读取和点击都需要本机确认。',
                'Use a trusted private relay. Pair one device for 15 minutes. Reads and clicks require desktop approval.'
              )}
            </span>
            <input
              type="url"
              aria-label={t('中继地址', 'Relay URL')}
              value={url}
              placeholder="wss://your-relay.example/relay"
              onChange={(e) => setUrl(e.target.value)}
              style={{ width: '100%', minWidth: 0 }}
            />
            <label>
              <input
                type="checkbox"
                checked={monitor}
                onChange={(e) => setMonitor(e.target.checked)}
              />{' '}
              {t(
                '同步当前身份的任务状态和操作名称',
                'Share session status and action names for this identity'
              )}
            </label>
          </>
        )}
        {state.code && (
          <>
            <span>
              {t(
                '扫码后点击配对，或打开下方网址输入配对码。不要分享二维码或配对码。',
                'Scan and tap Pair, or type the code at the address below. Keep the QR and code private.'
              )}
            </span>
            {state.controller && (
              <div
                style={{
                  padding: 10,
                  background: '#fff',
                  borderRadius: 12,
                  justifySelf: 'start',
                  lineHeight: 0
                }}
              >
                <QRCodeSVG
                  value={state.controller + '#pair=' + state.code}
                  size={148}
                  level="M"
                  title={t(
                    '用手机扫码，核对中继地址后配对',
                    'Scan and verify your relay before pairing'
                  )}
                />
              </div>
            )}
            <code>{state.controller}</code>
            <code style={{ color: 'var(--ok)', userSelect: 'all' }}>{state.code}</code>
            <button
              type="button"
              onClick={() =>
                void navigator.clipboard.writeText(state.code!).then(
                  () => setMessage(t('已复制', 'Copied')),
                  () => setMessage(t('请手动复制', 'Copy manually'))
                )
              }
            >
              {t('复制配对码', 'Copy code')}
            </button>
          </>
        )}
        {state.expiresAt && (
          <span>
            {t('自动断开', 'Disconnects at')} {new Date(state.expiresAt).toLocaleTimeString()}{' '}
            {state.monitor && t(' · 同步任务状态', ' · Sharing status')} {state.action}
          </span>
        )}
        <button
          type="button"
          className={active ? 'danger' : 'primary'}
          disabled={busy || (!active && !url.trim())}
          onClick={() => void toggle()}
        >
          {busy
            ? t('连接中…', 'Connecting…')
            : active
              ? t('立即断开', 'Disconnect')
              : t('开始配对', 'Start pairing')}
        </button>
        {message && <span role="status">{message}</span>}
      </div>
    </details>
  )
}
