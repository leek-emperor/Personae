import {
  Select as Root,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem
} from './components/ui/select'
import { useCallback, useState } from 'react'

interface Props {
  label: string
  value: string
  options: { value: string; label: string }[]
  onChange: (value: string) => void
}

// Radix reserves the empty string for resetting the control. Our filters
// use it for "All", so encode every option, including user-defined groups.
const encode = (value: string): string => ':' + value

export function Select({ label, value, options, onChange }: Props): React.JSX.Element {
  // Keep the menu in the native dialog's top layer, if one is open.
  const [container, setContainer] = useState<HTMLDialogElement | null>(null)
  const attach = useCallback((trigger: HTMLButtonElement | null) => {
    if (trigger) setContainer(trigger.closest('dialog'))
  }, [])
  const selected = options.find((item) => item.value === value)?.label ?? value
  return (
    <Root value={encode(value)} onValueChange={(next) => onChange(next.slice(1))}>
      <SelectTrigger ref={attach} className="select-trigger" aria-label={label} title={selected}>
        <SelectValue>
          <span>{selected}</span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent
        container={container}
        className="select-menu"
        position="popper"
        align="start"
        sideOffset={1}
        collisionPadding={10}
      >
        {options.map((item) => (
          <SelectItem
            key={item.value}
            value={encode(item.value)}
            textValue={item.label}
            title={item.label}
          >
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Root>
  )
}
