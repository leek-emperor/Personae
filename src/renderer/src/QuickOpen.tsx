import { useEffect, useRef, useState } from 'react'
import type { IdentityState } from '../../preload/types'
import { Icon } from './ShellIcons'

import { modKey, panes, type Pane } from './navigation'

interface Props {
  names: Record<Pane, string>
  identities: IdentityState[]
  zh: boolean
  close: () => void
  jump: (pane: Pane, id?: string) => void
}

export function QuickOpen({ names, identities, zh, close, jump }: Props): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const term = query.trim().toLowerCase()
  const options = [
    ...panes.map((pane, i) => ({
      pane,
      id: '',
      title: names[pane],
      note: modKey + (i + 1),
      match: names[pane] + ' ' + pane
    })),
    ...identities.map((item) => ({
      pane: 'workspace' as const,
      id: item.id,
      title: item.name,
      note: item.group || (zh ? '身份' : 'Identity'),
      match: [item.name, item.id, item.homeUrl, item.group, ...(item.tags ?? [])].join(' ')
    }))
  ]
    .filter((item) => item.match.toLowerCase().includes(term))
    .slice(0, 50)
  const selected = Math.min(index, options.length - 1)
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])
  useEffect(() => {
    dialog.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [selected, query])
  const go = (n: number): void => {
    const option = options[n]
    if (!option) return
    close()
    jump(option.pane, option.id)
  }
  const label = zh ? '快速定位身份或页面' : 'Find an identity or a page'
  return (
    <dialog
      ref={dialog}
      className="quick"
      aria-label={label}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div className="quick-search">
        <Icon name="search" size={19} />
        <input
          autoFocus
          role="combobox"
          aria-label={label}
          aria-expanded="true"
          aria-controls="destinations"
          aria-activedescendant={selected >= 0 ? 'result-' + selected : undefined}
          placeholder={label}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setIndex(0)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || !options.length) return
            if (e.key === 'Enter') go(selected)
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              setIndex(
                (selected + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length
              )
            }
          }}
        />
        <button className="quiet" onClick={close}>
          Esc
        </button>
      </div>
      <div role="listbox" id="destinations" aria-label={label}>
        {options.map(({ pane, id, title, note }, i) => (
          <button
            type="button"
            key={pane + id}
            role="option"
            aria-selected={selected === i}
            id={'result-' + i}
            tabIndex={-1}
            onClick={() => go(i)}
          >
            <Icon name={id ? 'window' : pane} />
            <span className="ellip">{title}</span>
            <small className="ellip">{note}</small>
          </button>
        ))}
      </div>
      {!options.length && <p className="empty">{zh ? '没有匹配项' : 'No matches'}</p>}
    </dialog>
  )
}
