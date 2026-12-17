type State = {
  open: Array<{ id: string; name: string; recording: boolean; detached: boolean }>
  active: string | null
  detached: boolean
  theme: string
  lang: string
  maximized: boolean
}
const api = (
  window as unknown as {
    strip: {
      mac: boolean
      action: (name: string, id?: string) => Promise<void>
      subscribe: (fn: (state: State) => void) => void
    }
  }
).strip
const nav = document.querySelector('nav')!
const icons = {
  home: 'M3 4h7v7H3z M14 4h7v7h-7z M3 15h7v5H3z M14 15h7v5h-7z',
  detach: 'M10 5H4v15h15v-6 M12 12l9-9 M14 3h7v7',
  attach: 'M10 5H4v15h15v-6 M21 3l-10 10 M11 6v7h7',
  minimize: 'M4 12h16',
  maximize: 'M4 4h16v16H4z',
  restore: 'M4 8h12v12H4zM8 8V4h12v12h-4',
  close: 'M5 5l14 14M19 5 5 19'
}
function button(
  id: string,
  label: string,
  icon: keyof typeof icons,
  text = false
): HTMLButtonElement {
  const el = document.getElementById(id) as HTMLButtonElement
  el.title = label
  el.setAttribute('aria-label', label)
  el.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${icons[icon]}"/></svg>`
  if (text) el.append(label)
  el.onclick = () => void api.action(id)
  return el
}
let previous: string | undefined
nav.onwheel = (e) => {
  if (e.deltaY) nav.scrollLeft += e.deltaY
}
if (api.mac) {
  document.documentElement.classList.add('mac')
  document.querySelector('aside')?.remove()
} else document.querySelector<HTMLElement>('.space')!.ondblclick = () => void api.action('maximize')
api.subscribe((state) => {
  const key = JSON.stringify(state)
  if (previous === key) return
  previous = key
  const { active, detached, maximized } = state
  const zh = state.lang === 'zh'
  document.body.className = state.theme
  document.documentElement.lang = zh ? 'zh-CN' : 'en'
  const recording = state.open.some((item) => item.id === active && item.recording)
  const home = button(
    'home',
    recording ? (zh ? '返回录制' : 'Recorder') : zh ? '工作台' : 'Workspace',
    'home',
    true
  )
  home.setAttribute('aria-pressed', String(!active))
  const move = detached ? 'attach' : 'detach'
  const toggle = button(
    'move',
    detached ? (zh ? '移回主窗口' : 'Dock') : zh ? '独立窗口' : 'Detach',
    move,
    true
  )
  toggle.hidden = !active
  toggle.onclick = () => void api.action(move, active ?? undefined)
  if (!api.mac) {
    button('minimize', zh ? '最小化' : 'Minimize', 'minimize')
    button(
      'maximize',
      maximized ? (zh ? '还原' : 'Restore') : zh ? '最大化' : 'Maximize',
      maximized ? 'restore' : 'maximize'
    )
    button('close', zh ? '关闭窗口' : 'Close window', 'close')
  }
  const focused = document.activeElement
  const old = nav.scrollLeft
  nav.replaceChildren(
    ...state.open.map((item) => {
      const tab = document.createElement('button')
      tab.dataset.id = item.id
      tab.setAttribute('aria-pressed', String(item.id === active))
      const label = document.createElement('span')
      label.textContent = item.name
      tab.append(label)
      if (item.detached && !detached) tab.append('↗')
      tab.title = item.name
      if (item.recording) {
        tab.className = 'record'
        tab.title += zh ? ' · 正在录制' : ' · Recording'
      }
      tab.onclick = () => void api.action('select', item.id)
      return tab
    })
  )
  nav.scrollLeft = old
  const tabs = Array.from(nav.querySelectorAll('button'))
  if (focused instanceof HTMLButtonElement && focused.dataset.id)
    tabs.find((t) => t.dataset.id === focused.dataset.id)?.focus({ preventScroll: true })
  tabs.find((t) => t.dataset.id === active)?.scrollIntoView({ inline: 'nearest' })
})
export {}
