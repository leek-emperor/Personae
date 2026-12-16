import { useEffect, useRef, useState } from 'react'
import type { ChatStatus, Message } from '../../shared/chat'
import './assets/chat.css'

type Props = { identity: string; lang: 'zh' | 'en' }

export default function Chat({ identity, lang }: Props): React.JSX.Element {
  const t = (zh: string, en: string): string => (lang === 'zh' ? zh : en)
  const [messages, setMessages] = useState<Message[]>([])
  const [status, setStatus] = useState<ChatStatus | null>(null)
  const [error, setError] = useState('')
  const [prompt, setPrompt] = useState('')
  const [setup, setSetup] = useState(true)
  const transcript = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const active = useRef(false)
  const draft = useRef<HTMLTextAreaElement>(null)
  const options = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const unsubscribe = window.api.app.onChat((s) => {
      if (active.current && s.identity === identity) setStatus(s)
    })
    return () => {
      unsubscribe()
      if (active.current) void window.api.command('chat_cancel', { identity }).catch(() => {})
    }
  }, [identity])
  useEffect(() => {
    const node = transcript.current
    if (node && stick.current) node.scrollTop = node.scrollHeight
  }, [messages, status])
  const examples =
    lang === 'zh'
      ? ['概括当前页面', '提取页面表格', '列出所有标签页']
      : ['Summarize this page', 'Extract tables', 'List my tabs']
  const send = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (active.current || !prompt.trim()) return
    const form = new FormData(event.currentTarget)
    const question = prompt.trim()
    setSetup(false)
    active.current = true
    stick.current = true
    setError('')
    setPrompt('')
    setStatus({ identity, phase: 'thinking', text: '' })
    const next: Message[] = [...messages, { role: 'user', content: question }]
    setMessages(next)
    try {
      const reply = await window.api.command<string>('chat_run', {
        ...Object.fromEntries(form),
        identity,
        lang,
        stream: form.has('stream'),
        prompt: question,
        history: messages.slice(-12)
      })
      setMessages([...next, { role: 'assistant' as const, content: reply }].slice(-24))
    } catch (e) {
      const reason = String(e).split('Error: ').at(-1) ?? ''
      setMessages(messages)
      setPrompt(question)
      if (/HTTP_401|HTTP_403|HTTP_404|fetch failed|HTTPS_OR_LOCALHOST/.test(reason)) setSetup(true)
      setError(
        /abort|STOPPED/i.test(reason)
          ? t('任务已停止，输入已保留。', 'Stopped. Your draft is ready.')
          : /SESSION_BUSY/.test(reason)
            ? t('身份正在被占用，请先释放控制权。', 'This identity is busy. Release control first.')
            : /OPEN_IDENTITY/.test(reason)
              ? t('请先打开身份窗口。', 'Open this identity first.')
              : reason
      )
    } finally {
      active.current = false
      setStatus(null)
      requestAnimationFrame(() => draft.current?.focus())
    }
  }
  return (
    <form
      className="agent-chat"
      onSubmit={send}
      onInvalidCapture={() => {
        if (options.current) options.current.open = true
        setSetup(true)
      }}
    >
      <details open={setup} ref={options} onToggle={(e) => setSetup(e.currentTarget.open)}>
        <summary>{t('模型连接', 'Model connection')} · Chat Completions</summary>
        <div className="chat-fields">
          <label>
            {t('接口地址', 'Endpoint')}
            <input
              required
              name="endpoint"
              type="url"
              placeholder="https://…/v1/chat/completions"
              disabled={!!status}
              onChange={() => setMessages([])}
            />
          </label>
          <label>
            {t('模型', 'Model')}
            <input
              required
              name="model"
              placeholder="Model ID"
              disabled={!!status}
              onChange={() => setMessages([])}
            />
          </label>
          <label>
            API key
            <input
              name="key"
              type="password"
              autoComplete="off"
              placeholder={t('仅本次使用', 'In memory only')}
              disabled={!!status}
              onChange={() => setMessages([])}
            />
          </label>
        </div>
        <label>
          <input type="checkbox" name="stream" defaultChecked disabled={!!status} />{' '}
          {t('流式回答', 'Stream responses')}
        </label>
        <p>
          {t(
            '最近 6 轮对话会发至该地址。读取页面或执行操作前将单独征求确认。',
            'Up to six turns go to this endpoint. Confirm each page read or action separately.'
          )}
        </p>
      </details>
      {!messages.length && (
        <div className="chat-actions">
          {examples.map((s) => (
            <button
              type="button"
              key={s}
              onClick={() => {
                setPrompt(s)
                draft.current?.focus()
              }}
            >
              {s}
            </button>
          ))}
        </div>
      )}
      <div
        className="chat-log"
        ref={transcript}
        onScroll={(e) => {
          const n = e.currentTarget
          stick.current = n.scrollHeight - n.scrollTop - n.clientHeight < 40
        }}
      >
        {messages.map((m, i) => (
          <div key={i} className={m.role}>
            {m.content}
          </div>
        ))}
        {status && (
          <div role="status">
            {status.phase === 'thinking'
              ? t('正在思考…', 'Thinking…')
              : status.phase === 'approval'
                ? t('等待确认 · ', 'Waiting for approval · ') + status.text
                : status.phase === 'tool'
                  ? t('正在执行 · ', 'Running · ') + status.text
                  : status.text}
          </div>
        )}
      </div>
      {error && <div role="alert">{error}</div>}
      <textarea
        ref={draft}
        rows={2}
        required
        value={prompt}
        disabled={!!status}
        placeholder={t('输入任务，Ctrl / ⌘ + Enter 发送', 'Ask a question · Ctrl / ⌘ + Enter')}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => {
          if (!e.nativeEvent.isComposing && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault()
            e.currentTarget.form?.requestSubmit()
          }
        }}
      />
      <div className="chat-actions">
        {messages.length > 0 && !status && (
          <button
            type="button"
            onClick={() => {
              setMessages([])
              setError('')
            }}
          >
            {t('清空对话', 'Clear chat')}
          </button>
        )}
        {status ? (
          <button
            key="stop"
            type="button"
            onClick={() => void window.api.command('chat_cancel', { identity })}
          >
            {t('停止', 'Stop')}
          </button>
        ) : (
          <button key="send" className="primary" disabled={!prompt.trim()}>
            {t('发送', 'Send')} ↵
          </button>
        )}
      </div>
    </form>
  )
}
