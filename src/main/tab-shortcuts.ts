import type { Input } from 'electron'

export type TabShortcut =
  | 'address'
  | 'new'
  | 'reopen'
  | 'close'
  | 'next'
  | 'previous'
  | 'reload'
  | 'refresh'
  | 'back'
  | 'forward'
  | 'favorite'
  | number

// Resolve before Chromium handles the key. Leave composition, typing and
// application-specific shortcuts such as Cmd+Shift+R outside the web page.
export function tabShortcut(input: Input): TabShortcut | undefined {
  if (input.type !== 'keyDown' || input.isComposing) return
  const key = input.key.toLowerCase()
  const mac = process.platform === 'darwin'
  const primary = mac ? input.meta : input.control
  if (input.alt) {
    if (!primary && !input.shift && key === 'arrowleft') return 'back'
    if (!primary && !input.shift && key === 'arrowright') return 'forward'
    return
  }
  if (input.control && key === 'tab') return input.shift ? 'previous' : 'next'
  if (!primary) return key === 'f5' ? 'reload' : undefined
  if (key === 't') return input.shift ? 'reopen' : 'new'
  if (key === 'r') return input.shift ? 'refresh' : 'reload'
  if (input.shift) return
  if (key === 'w') return 'close'
  if (key === 'l') return 'address'
  if (key === 'd') return 'favorite'
  if (key === '[') return 'back'
  if (key === ']') return 'forward'
  if (/^[1-9]$/.test(key)) return Number(key)
  return
}
