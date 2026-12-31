import { MAX_TABS } from '../../packages/personae-harness/src/tab-routing.mjs'
import type { IdentityHost } from './identity-host'
import { watchDialogs } from './page-context'
import { app, BrowserWindow, WebContentsView, type WebContents } from 'electron'
import { tabShortcut } from './tab-shortcuts'
import { getTargetId } from './cdp'
import { classifyWindowOpen } from './window-open'
import type { Identity, ChildWindowState } from './identity'
import type { TabState } from '../shared/tabs'

type Tab = {
  opener?: string
  tabId: string
  view: WebContentsView
  targetId: string | null
  documentVersion: number
  lastUsed: number
  suspended: boolean
  failure?: { url: string; code: string }
}
type Popup = { window: BrowserWindow; targetId: string | null; opener: string }
const activation = new Set(['mouseDown', 'mouseUp', 'keyDown', 'char', 'touchStart'])

export function webUrl(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('URL required')
  const url = new URL(raw)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('Use http(s) URLs without embedded credentials')
  return url.href
}

/** One shell owns one collection. All lookups are local so a foreign target always fails closed. */
export class TabWorkspace {
  private readonly tabs = new Map<string, Tab>()
  private readonly popups = new Map<number, Popup>()
  private active?: Tab
  private closedUrls: string[] = []
  private readonly timer = setInterval(() => this.freezeIdle(), 30_000)
  private bounds = { x: 0, y: 0, width: 0, height: 0 }

  constructor(
    private readonly host: IdentityHost,
    private readonly identity: Identity,
    private readonly partition: string,
    private readonly hooks: {
      changed(): void
      focusAddress(): void
      favorite(): void
      blocker(): boolean
      blocked(url: string): void
      busy(): boolean
      pointer(wc: WebContents, x: number, y: number): void
    }
  ) {}

  get current(): WebContents | undefined {
    const wc = this.active?.view.webContents
    return wc && !wc.isDestroyed() ? wc : undefined
  }
  get targetId(): string | null {
    return this.active?.targetId ?? null
  }

  get failure(): Tab['failure'] {
    return this.active?.failure
  }
  get canReopen(): boolean {
    return this.closedUrls.length > 0
  }
  reopen(): void {
    if (this.tabs.size >= MAX_TABS) return
    const url = this.closedUrls.pop()
    if (url) void this.create(url).catch(() => undefined)
  }
  reload(hard = false): void {
    const wc = this.current
    if (!wc) return
    if (this.failure) {
      void wc.loadURL(this.failure.url).catch(() => undefined)
    } else if (hard) wc.reloadIgnoringCache()
    else wc.reload()
  }
  bindShortcuts(wc: WebContents): void {
    wc.on('before-input-event', (event, input) => {
      if (
        !this.host.contentView.getVisible() ||
        this.host.window.isDestroyed() ||
        !wc.isFocused() ||
        !this.active
      )
        return
      const command = tabShortcut(input)
      if (command === undefined) return
      event.preventDefault()
      if (input.isAutoRepeat && command !== 'next' && command !== 'previous') return
      const current = this.current
      if (!current) return
      const ids = [...this.tabs.keys()]
      const index = ids.indexOf(this.active.tabId)
      switch (command) {
        case 'address':
          return this.hooks.focusAddress()
        case 'new':
          this.newTab()
          return
        case 'reopen':
          this.reopen()
          return
        case 'close':
          if (ids.length === 1) this.host.close()
          else this.close(ids[index])
          return
        case 'next':
          this.activate(ids[(index + 1) % ids.length])
          return
        case 'previous':
          this.activate(ids[(index + ids.length - 1) % ids.length])
          return
        case 'back':
          if (current.navigationHistory.canGoBack()) current.navigationHistory.goBack()
          return
        case 'forward':
          if (current.navigationHistory.canGoForward()) current.navigationHistory.goForward()
          return
        case 'reload':
        case 'refresh':
          this.reload(command === 'refresh')
          return
        case 'favorite':
          this.hooks.favorite()
          return
        default: {
          const id = command === 9 ? ids.at(-1) : ids[command - 1]
          if (id) this.activate(id)
        }
      }
    })
  }
  newTab(): void {
    if (this.tabs.size >= MAX_TABS) return
    void this.create(this.identity.homeUrl).catch(() => undefined)
    this.hooks.focusAddress()
  }

  private state(tab: Tab): TabState {
    const wc = tab.view.webContents
    return {
      tabId: tab.tabId,
      targetId: tab.targetId,
      title: wc.getTitle(),
      url: wc.getURL(),
      active: tab === this.active,
      loading: wc.isLoadingMainFrame(),
      suspended: tab.suspended
    }
  }
  list(): TabState[] {
    return [...this.tabs.values()]
      .filter((t) => !t.view.webContents.isDestroyed())
      .map((t) => this.state(t))
  }
  children(): ChildWindowState[] {
    return this.livePopups().map(({ window, targetId, opener }) => ({
      targetId,
      openerTabId: opener,
      url: window.webContents.getURL(),
      title: window.webContents.getTitle()
    }))
  }
  private livePopups(): Popup[] {
    return [...this.popups.values()].filter(
      (p) => !p.window.isDestroyed() && !p.window.webContents.isDestroyed()
    )
  }
  // Recorder observers must not thaw or mark inactive tabs as recently used.
  recordingPages(): { page: WebContents; opener?: string; popup?: boolean }[] {
    return [
      ...[...this.tabs.values()].map((t) => ({ page: t.view.webContents, opener: t.opener })),
      ...this.livePopups().map((p) => ({
        page: p.window.webContents,
        opener: p.opener,
        popup: true
      }))
    ].filter(({ page }) => !page.isDestroyed())
  }
  private pages(): WebContents[] {
    return [
      ...[...this.tabs.values()].map((t) => t.view.webContents),
      ...this.livePopups().map((p) => p.window.webContents)
    ].filter((w) => !w.isDestroyed())
  }
  owns(wcId: number): boolean {
    return this.pages().some((w) => w.id === wcId)
  }
  updatePolicy(): void {
    for (const wc of this.pages()) this.policy(wc)
    if (!this.identity.idleMinutes) for (const tab of this.tabs.values()) this.thaw(tab)
  }
  private policy(wc: WebContents): void {
    wc.setWebRTCIPHandlingPolicy(this.identity.proxy ? 'disable_non_proxied_udp' : 'default')
  }
  stats(): { memoryKB: number; cpu: number; tabs: number; suspended: number; processes: number } {
    const ids = new Set(this.pages().map((wc) => wc.getOSProcessId()))
    const rows = app.getAppMetrics().filter((r) => ids.has(r.pid))
    return {
      memoryKB: rows.reduce((sum, r) => sum + r.memory.workingSetSize, 0),
      cpu: rows.reduce((sum, r) => sum + r.cpu.percentCPUUsage, 0),
      tabs: this.tabs.size,
      suspended: this.list().filter((t) => t.suspended).length,
      processes: rows.length
    }
  }

  moveTo(next: BrowserWindow): void {
    const previous = this.host.window
    this.host.moveTo(next)
    for (const { window } of this.livePopups()) {
      if (window.getParentWindow() === previous) window.setParentWindow(next)
    }
  }

  layout(bounds: Electron.Rectangle): void {
    this.bounds = bounds
    for (const tab of this.tabs.values()) tab.view.setBounds(bounds)
  }
  private match(target: string): Tab | undefined {
    return this.tabs.get(target) ?? [...this.tabs.values()].find((t) => t.targetId === target)
  }
  private require(target: string): Tab {
    const tab = this.match(target)
    if (!tab || tab.view.webContents.isDestroyed()) throw new Error('TAB_NOT_FOUND')
    return tab
  }
  // Capture the document without thawing a queued tab. URLs alone cannot
  // distinguish a reload from the original page.
  pin(target?: string): { target: string; check: (beforeStart?: boolean) => void } {
    if (!target && this.tabs.size !== 1) throw Error('TARGET_REQUIRED')
    const tab = target ? this.tabs.get(target) : this.active
    if (!tab) throw Error('TARGET_NOT_FOUND')
    const wc = tab.view.webContents
    if (wc.isDestroyed()) throw Error('TARGET_CLOSED')
    if (wc.isLoadingMainFrame()) throw Error('PAGE_LOADING')
    const version = tab.documentVersion
    const url = wc.getURL()
    return {
      target: tab.tabId,
      check: (beforeStart = false) => {
        if (wc.isDestroyed() || this.tabs.get(tab.tabId) !== tab) throw Error('TARGET_CLOSED')
        if (tab.documentVersion !== version || (beforeStart && wc.getURL() !== url))
          throw Error('DOCUMENT_CHANGED')
      }
    }
  }

  page(target?: string): WebContents {
    const tab = target === undefined ? this.active : this.match(target)
    if (tab && !tab.view.webContents.isDestroyed()) {
      tab.lastUsed = Date.now()
      this.thaw(tab)
      return tab.view.webContents
    }
    if (target) {
      const children = this.livePopups()
      const popup =
        children.find((p) => p.targetId === target) ??
        (/^\d+$/.test(target) ? children[Number(target)] : undefined)
      if (popup) return popup.window.webContents
    }
    throw new Error('TARGET_NOT_FOUND')
  }

  async create(raw: string, background = false, opener?: string): Promise<TabState> {
    if (this.tabs.size >= MAX_TABS) throw Error('TAB_LIMIT')
    const url = webUrl(raw)
    if (this.host.window.isDestroyed()) throw new Error('WINDOW_CLOSED')
    const view = new WebContentsView({
      webPreferences: {
        partition: this.partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    })
    const wc = view.webContents
    const tab: Tab = {
      opener,
      tabId: 'tab-' + wc.id,
      view,
      targetId: null,
      documentVersion: 0,
      lastUsed: Date.now(),
      suspended: false
    }
    this.tabs.set(tab.tabId, tab)
    wc.once('destroyed', () => {
      // A page may close itself while an agent is waiting. Never leave its
      // stale tab identifier active or silently reuse it for another view.
      if (!this.tabs.delete(tab.tabId) || this.host.window.isDestroyed()) return
      if (this.active === tab) {
        this.active = undefined
        const remaining = this.tabs.keys().next().value
        if (remaining) this.activate(remaining)
        else this.host.close()
      }
      this.hooks.changed()
    })
    this.bindShortcuts(wc)
    wc.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) {
        tab.documentVersion++
        tab.failure = undefined
      }
    })
    wc.on('did-fail-load', (_e, code, description, url, main) => {
      if (!main || code === -3 || !/^https?:/i.test(url)) return
      tab.failure = { url, code: description || String(code) }
      this.hooks.changed()
    })
    wc.on('render-process-gone', () => {
      if (wc.isDestroyed()) return
      tab.failure = { url: wc.getURL() || url, code: 'RENDERER_EXIT' }
      this.hooks.changed()
    })
    this.policy(wc)
    this.watch(wc, null, tab.tabId)
    this.host.contentView.addChildView(view)
    view.setBounds(this.bounds)
    if (background && this.active) view.setVisible(false)
    else this.activate(tab.tabId)
    // Keep an unreachable page as a normal tab so the user can retry in place.
    const ready = wc.loadURL(url).catch(() => undefined)
    tab.targetId = await getTargetId(wc)
    // Do not hold the lease indefinitely on a slow subresource. The caller
    // can explicitly wait for the relevant text or selector once assigned.
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      ready,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 12000)
      })
    ]).finally(() => clearTimeout(timer))
    this.require(tab.tabId)
    this.hooks.changed()
    return this.state(tab)
  }

  activate(target: string): TabState {
    const next = this.require(target)
    if (this.active && this.active !== next) {
      this.active.lastUsed = Date.now()
      this.active.view.setVisible(false)
    }
    this.active = next
    next.lastUsed = Date.now()
    this.thaw(next)
    next.view.setVisible(true)
    if (this.host.contentView.getVisible()) next.view.webContents.focus()
    this.hooks.changed()
    return this.state(next)
  }

  close(target: string): { closed: string } {
    const tab = this.require(target)
    if (this.tabs.size === 1) throw new Error('LAST_TAB: close the identity window instead')
    const order = [...this.tabs.keys()]
    const index = order.indexOf(tab.tabId)
    if (this.active === tab) this.activate(order[index + 1] ?? order[index - 1])
    const url = tab.failure?.url || tab.view.webContents.getURL()
    if (/^https?:/i.test(url)) {
      this.closedUrls.push(url)
      if (this.closedUrls.length > 10) this.closedUrls.shift()
    }
    this.tabs.delete(tab.tabId)
    for (const popup of this.livePopups())
      if (popup.opener === tab.tabId && !popup.window.isDestroyed()) popup.window.destroy()
    this.host.contentView.removeChildView(tab.view)
    tab.view.webContents.close()
    this.hooks.changed()
    return { closed: tab.tabId }
  }

  private watch(wc: WebContents, parent: BrowserWindow | null, opener: string): void {
    void watchDialogs(wc).catch(() => undefined)
    // Activation belongs to this particular view. A click in tab A must not unblock tab B.
    let activatedAt = 0
    wc.on('input-event', (_e, input) => {
      if (activation.has(input.type)) activatedAt = Date.now()
      if (input.type === 'mouseDown' && this.hooks.busy()) {
        const { x, y } = input as Electron.MouseInputEvent
        this.hooks.pointer(wc, x, y)
      }
    })
    wc.on('did-navigate', this.hooks.changed)
    wc.on('did-navigate-in-page', this.hooks.changed)
    wc.on('page-title-updated', this.hooks.changed)
    wc.on('did-start-loading', this.hooks.changed)
    wc.on('did-stop-loading', this.hooks.changed)
    wc.setWindowOpenHandler(({ url, disposition }) => {
      const userActivated = Date.now() - activatedAt < 1000
      const decision = classifyWindowOpen({
        url,
        disposition,
        userActivated,
        popupBlockerEnabled: this.hooks.blocker()
      })
      if (decision === 'allow-child')
        return {
          action: 'allow',
          outlivesOpener: false,
          overrideBrowserWindowOptions: {
            parent: parent ?? this.host.window,
            width: 520,
            height: 640,
            autoHideMenuBar: true,
            webPreferences: {
              partition: this.partition,
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true
            }
          }
        }
      if (decision === 'ignore') {
        if (/^https?:/i.test(url)) this.hooks.blocked(url)
      } else if (
        userActivated &&
        parent === null &&
        ['background-tab', 'foreground-tab'].includes(disposition)
      ) {
        void this.create(
          url,
          disposition === 'background-tab' || this.current !== wc,
          opener
        ).catch(() => undefined)
      } else void wc.loadURL(url).catch(() => undefined)
      return { action: 'deny' }
    })
    wc.on('did-create-window', (child) => {
      if (child.isDestroyed()) return
      const inner = child.webContents
      const id = inner.id
      const popup: Popup = { window: child, targetId: null, opener }
      this.popups.set(id, popup)
      this.hooks.changed()
      this.policy(inner)
      this.watch(inner, child, opener)
      child.on('closed', () => {
        this.popups.delete(id)
        this.hooks.changed()
      })
      void getTargetId(inner).then((targetId) => {
        popup.targetId = targetId
        this.hooks.changed()
      })
    })
  }

  // Freeze in memory rather than unloading the tab and losing form state.
  private freezeIdle(): void {
    const minutes = this.identity.idleMinutes
    if (!minutes || this.hooks.busy() || this.popups.size) return
    for (const tab of this.tabs.values()) {
      const wc = tab.view.webContents
      if (
        tab === this.active ||
        tab.suspended ||
        Date.now() - tab.lastUsed < minutes * 60000 ||
        wc.isDestroyed() ||
        wc.isLoading() ||
        wc.isCurrentlyAudible() ||
        !wc.debugger.isAttached()
      )
        continue
      this.lifecycle(tab, true)
    }
  }
  private thaw(tab: Tab): void {
    if (tab.suspended) this.lifecycle(tab, false)
  }
  private lifecycle(tab: Tab, frozen: boolean): void {
    const wc = tab.view.webContents
    if (wc.isDestroyed()) return
    const execute = async (): Promise<void> => {
      if (!wc.debugger.isAttached()) wc.debugger.attach('1.3')
      await wc.debugger.sendCommand('Page.setWebLifecycleState', {
        state: frozen ? 'frozen' : 'active'
      })
    }
    tab.suspended = frozen
    void execute()
      .catch(() => {
        if (tab.suspended === frozen) tab.suspended = !frozen
      })
      .finally(this.hooks.changed)
  }

  destroy(): void {
    clearInterval(this.timer)
    this.active = undefined
    for (const popup of this.livePopups()) if (!popup.window.isDestroyed()) popup.window.destroy()
    const remaining = [...this.tabs.values()]
    this.tabs.clear()
    for (const tab of remaining)
      if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close()
    this.popups.clear()
  }
}
