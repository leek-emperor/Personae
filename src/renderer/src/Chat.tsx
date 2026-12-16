import { useState } from 'react'
export default function Chat({
  identity,
  lang
}: {
  identity: string
  lang: 'zh' | 'en'
}): React.JSX.Element {
  const zh = lang === 'zh'
  const [busy, setBusy] = useState(false)
  const [answer, setAnswer] = useState('')
  return (
    <form
      style={{ display: 'grid', gap: 10, padding: 12 }}
      onSubmit={async (e) => {
        e.preventDefault()
        const data = Object.fromEntries(new FormData(e.currentTarget))
        setBusy(true)
        setAnswer('')
        try {
          setAnswer(await window.api.command<string>('chat_run', { ...data, identity, lang }))
        } catch (err) {
          setAnswer(String(err))
        } finally {
          setBusy(false)
        }
      }}
    >
      <p>
        {zh
          ? '使用兼容 Chat Completions 的模型。任务会发送到指定地址，每次读取或操作页面均需确认。密钥不落盘。'
          : 'Chat Completions endpoint. Your prompt goes to this URL. Each page operation needs approval. Keys stay in memory.'}
      </p>
      <input
        name="endpoint"
        aria-label="Endpoint"
        type="url"
        placeholder="https://…/v1/chat/completions"
        required
        disabled={busy}
      />
      <input
        name="model"
        aria-label="Model"
        placeholder={zh ? '模型名称' : 'Model'}
        required
        disabled={busy}
      />
      <input
        name="key"
        aria-label="API key"
        type="password"
        autoComplete="off"
        placeholder="API key"
        disabled={busy}
      />
      <textarea
        name="prompt"
        aria-label="Task"
        placeholder={zh ? '例如，概括当前网页的主要内容' : 'Summarize this page'}
        required
        disabled={busy}
      />
      <button type="submit" disabled={busy}>
        {busy ? '…' : zh ? '开始任务' : 'Run task'}
      </button>
      {busy && (
        <button type="button" onClick={() => void window.api.command('chat_cancel', { identity })}>
          {zh ? '停止' : 'Stop'}
        </button>
      )}
      <div role="status" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {answer}
      </div>
    </form>
  )
}
