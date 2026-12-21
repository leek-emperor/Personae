import { Button } from './components/ui/button'
import { Input } from './components/ui/input'
import { Checkbox } from './components/ui/checkbox'
import { useEffect, useRef, useState } from 'react'
import type { IdentityState } from '../../preload/types'
import { DICTS, type Lang } from './i18n'
import './assets/add-identity.css'

interface Props {
  lang: Lang
  groups: string[]
  group: string
  onCancel: () => void
  onCreated: (item: IdentityState, warning: string) => void
}

function homeAddress(value: string): string {
  const local = /^(localhost|127\.0\.0\.1)([:/?#]|$)/i.test(value)
  const address = /^https?:\/\//i.test(value) ? value : (local ? 'http://' : 'https://') + value
  const url = new URL(address)
  if (
    url.username ||
    url.password ||
    (!/^https?:\/\//i.test(value) &&
      !local &&
      !url.hostname.includes('.') &&
      !url.hostname.startsWith('['))
  )
    throw Error()
  return url.href
}

export function AddIdentity({
  lang,
  groups,
  group,
  onCancel,
  onCreated
}: Props): React.JSX.Element {
  const zh = lang === 'zh'
  const dialog = useRef<HTMLDialogElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const modal = dialog.current!
    modal.showModal()
    return () => modal.close()
  }, [])
  async function submit(form: HTMLFormElement): Promise<void> {
    if (busy) return
    const data = new FormData(form)
    const name = String(data.get('name')).trim()
    const raw = String(data.get('homeUrl')).trim()
    const category = String(data.get('group')).trim()
    if (!name) {
      setError(zh ? '请填写身份名称' : 'Enter an identity name.')
      form.querySelector<HTMLInputElement>('[name=name]')?.focus()
      return
    }
    let address: string | undefined
    try {
      if (raw) address = homeAddress(raw)
    } catch {
      setError(
        zh
          ? '请填写有效的网站地址，不要包含用户名或密码。'
          : 'Enter a valid website without a username or password.'
      )
      form.querySelector<HTMLInputElement>('[name=homeUrl]')?.focus()
      return
    }
    setBusy(true)
    setError('')
    let item: IdentityState
    try {
      item = await window.api.identity.add(name, address)
    } catch (err) {
      setError(String(err))
      setBusy(false)
      return
    }
    // Creation succeeded. Never invite a second submission if a follow-up fails.
    const warnings: string[] = []
    if (category) {
      try {
        await window.api.command('update_identity', { identity: item.id, group: category })
      } catch {
        warnings.push(
          zh ? '分组未保存，请在身份设置中重试。' : 'Group not saved. Retry in identity settings.'
        )
      }
    }
    if (data.has('open')) {
      try {
        await window.api.identity.open(item.id)
      } catch {
        warnings.push(
          zh ? '身份未打开，请在列表中重试。' : 'Window did not open. Retry from the list.'
        )
      }
    }
    onCreated(item, warnings.join(' '))
  }
  return (
    <dialog
      className="identity-create"
      ref={dialog}
      aria-labelledby="create-title"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) onCancel()
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit(e.currentTarget)
        }}
        autoComplete="off"
      >
        <h2 id="create-title">{DICTS[lang].addIdentity}</h2>
        <p>
          {zh
            ? '每个身份单独保存网站登录状态、Cookie 和浏览记录。'
            : 'Each identity keeps its own sign-ins, cookies and browsing history.'}
        </p>
        <label>
          {zh ? '身份名称' : 'Identity name'}
          <Input
            name="name"
            maxLength={120}
            required
            placeholder={zh ? '例如，工作邮箱' : 'e.g. Work email'}
            readOnly={busy}
          />
        </label>
        <label>
          {zh ? '主页（选填）' : 'Home page (optional)'}
          <Input
            name="homeUrl"
            placeholder={
              zh ? 'example.com，留空使用默认主页' : 'example.com or leave blank for default'
            }
            readOnly={busy}
            spellCheck={false}
          />
        </label>
        <label>
          {zh ? '分组（选填）' : 'Group (optional)'}
          <Input
            name="group"
            maxLength={128}
            list="profile-groups"
            defaultValue={group}
            placeholder={zh ? '选择或输入新分组' : 'Select or enter a group'}
            readOnly={busy}
          />
        </label>
        <datalist id="profile-groups">
          {groups.map((g) => (
            <option key={g} value={g} />
          ))}
        </datalist>
        <label className="open-after">
          <Checkbox name="open" disabled={busy} />
          {zh ? '添加后立即打开' : 'Open after adding'}
        </label>
        {error && (
          <div className="err" role="alert">
            {error}
          </div>
        )}
        <footer>
          <Button variant="outline" type="button" onClick={onCancel} disabled={busy}>
            {zh ? '取消' : 'Cancel'}
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? (zh ? '正在添加…' : 'Adding…') : DICTS[lang].addIdentity}
          </Button>
        </footer>
      </form>
    </dialog>
  )
}
