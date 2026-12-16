import { useLayoutEffect, useState } from 'react'
import { Icon } from './ShellIcons'

const modes = ['system', 'light', 'dark'] as const
type Mode = (typeof modes)[number]
const key = 'personae.theme'

function initialMode(): Mode {
  try {
    const saved = localStorage.getItem(key)
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    /* Storage may be unavailable. */
  }
  return 'system'
}

export function Appearance({
  zh,
  onError
}: {
  zh: boolean
  onError: (message: string) => void
}): React.JSX.Element {
  const [mode, setMode] = useState(initialMode)
  useLayoutEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = (): void => {
      document.documentElement.dataset.theme =
        mode === 'system' ? (media.matches ? 'dark' : 'light') : mode
    }
    apply()
    void window.api.app.setTheme(mode).catch((e) => onError(String(e)))
    try {
      localStorage.setItem(key, mode)
    } catch {
      /* Keep the current window usable. */
    }
    if (mode !== 'system') return
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [mode, onError])
  const labels = zh ? ['跟随系统', '浅色', '深色'] : ['System', 'Light', 'Dark']
  return (
    <div className="appearance" role="radiogroup" aria-label={zh ? '外观' : 'Appearance'}>
      {modes.map((value, i) => (
        <label key={value} title={labels[i]}>
          <input
            type="radio"
            name="appearance"
            value={value}
            checked={value === mode}
            aria-label={labels[i]}
            onChange={() => setMode(value)}
          />
          <Icon
            name={value === 'system' ? 'monitor' : value === 'light' ? 'sun' : 'moon'}
            size={16}
          />
          <span>{labels[i]}</span>
        </label>
      ))}
    </div>
  )
}
