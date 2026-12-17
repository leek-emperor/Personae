import { BrowserWindow, WebContentsView, ipcMain, type WebContents } from 'electron'
import { join } from 'node:path'
import { is } from '@electron-toolkit/utils'
import { identityManager } from './identity'
import { isRecording } from './recorder'

const preload = join(__dirname, '../preload/strip.js')
const strips = new Map<WebContents, { win: BrowserWindow; id?: string }>()
let theme = 'light',
  lang = 'en'
const height = 42

// Keep AppKit's native window buttons and full-screen behavior on macOS.
export const windowFrame =
  process.platform === 'darwin'
    ? { titleBarStyle: 'hidden' as const, trafficLightPosition: { x: 14, y: 14 } }
    : { frame: false }

function mount(win: BrowserWindow, id?: string): void {
  const view = id ? null : new WebContentsView({ webPreferences: { preload, sandbox: true } })
  const wc = view?.webContents ?? win.webContents
  strips.set(wc, { win, id })
  if (view) {
    win.contentView.addChildView(view)
    const resize = (): void =>
      view.setBounds({ x: 0, y: 0, width: win.getContentBounds().width, height })
    resize()
    win.on('resize', resize)
  }
  win.once('closed', () => {
    strips.delete(wc)
    if (view && !wc.isDestroyed()) wc.close()
  })
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.on('will-navigate', (e) => e.preventDefault())
  wc.once('did-finish-load', () => refreshStrips())
  win.on('maximize', () => refreshStrips())
  win.on('unmaximize', () => refreshStrips())
  if (is.dev && process.env.ELECTRON_RENDERER_URL)
    void wc.loadURL(new URL('/strip.html', process.env.ELECTRON_RENDERER_URL).href)
  else void wc.loadFile(join(__dirname, '../renderer/strip.html'))
}

export function refreshStrips(nextTheme = theme, nextLang = lang): void {
  theme = nextTheme
  lang = nextLang
  const open = identityManager
    .list()
    .filter((i) => i.isOpen)
    .map(({ id, name, detached }) => ({ id, name, detached, recording: isRecording(id) }))
  for (const [wc, { win, id }] of strips) {
    if (wc.isDestroyed() || win.isDestroyed()) continue
    wc.send('strip:state', {
      open: id ? open.filter((i) => i.id === id) : open,
      active: id ?? identityManager.activeIdentity(),
      detached: !!id,
      theme,
      lang,
      maximized: win.isMaximized()
    })
  }
}

export function bindStrip(win: BrowserWindow): void {
  identityManager.bindDashboard(win, (id, name) => {
    const child = new BrowserWindow({
      title: name,
      width: 1180,
      height: 820,
      minWidth: 550,
      minHeight: 380,
      ...windowFrame,
      autoHideMenuBar: true,
      show: false,
      webPreferences: { preload, sandbox: true }
    })
    mount(child, id)
    return child
  })
  mount(win)
}

export function setupStrip(ensureDashboard: () => void): void {
  ipcMain.handle('strip:action', async (event, action: string, target?: string) => {
    const host = strips.get(event.sender)
    if (!host || event.senderFrame !== event.sender.mainFrame) throw Error('LOCAL_ONLY')
    const { win, id } = host
    switch (action) {
      case 'minimize':
        return win.minimize()
      case 'maximize':
        return win.isMaximized() ? win.unmaximize() : win.maximize()
      case 'close':
        return win.close()
      case 'attach':
        if (id) {
          ensureDashboard()
          identityManager.attach(id)
        }
        break
      case 'detach':
        if (!id && target && identityManager.activeIdentity() === target)
          identityManager.detach(target)
        break
      case 'home':
        ensureDashboard()
        identityManager.showDashboard()
        break
      case 'select':
        if (!id && identityManager.list().some((i) => i.id === target && i.isOpen))
          await identityManager.openWindow(target!)
        break
    }
    refreshStrips()
  })
}
