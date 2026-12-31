import { BrowserWindow, WebContentsView, session, app, ipcMain, net } from 'electron'
import { writeFile, readFile, mkdir, rename } from 'fs/promises'
import { join, dirname } from 'path'
import { is } from '@electron-toolkit/utils'
import { IdentityHost } from './identity-host'
import { setBoostEnabled, stopBoost } from './background-speed'
import { MAX_TABS } from '../../packages/personae-harness/src/tab-routing.mjs'
import { TabWorkspace, webUrl } from './workspace'
import { identityColor } from '../shared/colors'
import type { IdentityPreferences, TabState, ToolbarAction, ToolbarStatus } from '../shared/tabs'
import { normalizeInput } from './url-input'
import { parseProxyInput, buildProxyRules, type ProxyScheme, type ProxyFields } from './proxy'
import { secretStore } from './secret-store'

export const DEFAULT_HOME = 'https://www.baidu.com'

/** 顶栏高度，与 chrome.html 里的 --h 保持一致 */
const CHROME_HEIGHT = 80

/** 测试连接时用来回显出口 IP 的服务（返回 {"ip":"x.x.x.x"}） */
const IP_ECHO_URL = 'https://api.ipify.org?format=json'

/**
 * 存进 identities.json 的代理配置。**不含密码明文** —— 密码由 secretStore
 * 单独加密存储。username 属于弱敏感，跟随明文存（多数代理面板本身也明文展示）。
 */
export type ProxyConfig = {
  scheme: ProxyScheme
  host: string
  port: number
  username?: string
}

export type Identity = IdentityPreferences & {
  /** 稳定 id，作为 partition 名与 agent-browser session 名的基础 */
  id: string
  name: string
  homeUrl: string
  createdAt: number
  /** 可选代理出口；不设则该身份走直连 */
  proxy?: ProxyConfig
}

/** 回传给渲染层 / agent 的代理视图：绝不含密码，只用布尔位表达状态 */
export type ProxyState = {
  scheme: ProxyScheme
  host: string
  port: number
  username?: string
  /** 是否已保存密码 */
  hasPassword: boolean
  /** 已保存的密码是否为加密态（false 说明降级明文，界面据此提示） */
  secretEncrypted: boolean
}

export type IdentityState = Omit<Identity, 'proxy'> & {
  partition: string
  isOpen: boolean
  detached: boolean
  /** CDP targetId，窗口打开后才有；窗口重建会变 */
  targetId: string | null
  currentUrl: string | null
  title: string | null
  /**
   * 该身份下正在打开的子窗口（OAuth / 分享等由 window.open 弹出的窗口）。
   * 每个子窗口是独立的 CDP target，agent 可用 targetId 单独寻址。
   */
  children: ChildWindowState[]
  tabs: TabState[]
  /** 代理状态（不含密码明文）；未配置则为 null */
  proxy: ProxyState | null
}

/** 一个被追踪的子窗口（弹窗）。归属某个身份，随主窗口关闭而消失。 */
export type ChildWindowState = {
  openerTabId?: string
  targetId: string | null
  url: string | null
  title: string | null
}

type Listener = () => void

type DetachedFactory = (id: string, name: string) => BrowserWindow

/** Each identity owns its partition and tabs independently of the displaying window. */
class IdentityManager {
  private identities = new Map<string, Identity>()
  private hosts = new Map<string, IdentityHost>()
  private dashboard?: BrowserWindow
  private createDetached?: DetachedFactory
  private active: string | null = null
  private docked: string | null = null
  /** 顶栏视图（本地 chrome.html） */
  private chromes = new Map<string, WebContentsView>()
  private workspaces = new Map<string, TabWorkspace>()
  private opening = new Map<string, Promise<IdentityState>>()
  private toolbar = new Map<string, ToolbarStatus>()
  private toolbarHandler?: (id: string, action: ToolbarAction) => void
  private writing: Promise<void> = Promise.resolve()
  /** 每个身份的状态推送函数 */
  private pushers = new Map<string, () => void>()
  private listeners = new Set<Listener>()
  private storePath = join(app.getPath('userData'), 'identities.json')
  /**
   * 顶栏语言。主界面切换后经 IPC 设进来，再推给所有已打开的顶栏。
   * 默认 en —— 面向英文开发者社区，无法判断时英文更安全。
   */
  private theme: 'light' | 'dark' = 'dark'
  setTheme(theme: 'light' | 'dark'): void {
    if ((theme === 'dark' || theme === 'light') && theme !== this.theme) {
      this.theme = theme
      this.pushAll()
    }
  }
  private lang = 'en'

  /**
   * 弹窗拦截器开关，默认开 —— 与主流浏览器一致。
   * 开启时，只有「弹窗前很短时间内有真实用户输入」的 window.open 才放行为子窗口，
   * 纯脚本自动弹窗（广告 / pop-under）被拦下。关闭则所有新窗口一律放行。
   */
  private popupBlocker = true

  /** 最近一次被拦截的弹窗 url（供界面做不打扰的提示） */
  private lastBlockedPopup: { identityId: string; url: string; at: number } | null = null

  /** 主界面切换弹窗拦截开关时调用。 */
  setPopupBlocker(enabled: boolean): void {
    this.popupBlocker = enabled
  }

  popupBlockerEnabled(): boolean {
    return this.popupBlocker
  }

  /** 取出并清空最近一次被拦截的弹窗记录（读一次即消费）。 */
  takeBlockedPopup(): { identityId: string; url: string; at: number } | null {
    const v = this.lastBlockedPopup
    this.lastBlockedPopup = null
    return v
  }

  /** 主界面切换语言时调用：记下来并立刻刷新所有顶栏。 */
  setLanguage(lang: string): void {
    if (lang !== 'en' && lang !== 'zh') return
    if (this.lang === lang) return
    this.lang = lang
    this.pushAll()
  }

  async load(): Promise<void> {
    try {
      const raw = await readFile(this.storePath, 'utf8')
      const list = JSON.parse(raw) as Identity[]
      for (const it of list) this.identities.set(it.id, it)
    } catch {
      // 首次启动，无存档
    }
  }

  private persist(): Promise<void> {
    const pending = this.writing.then(async () => {
      await mkdir(dirname(this.storePath), { recursive: true })
      const tmp = this.storePath + '.tmp'
      await writeFile(
        tmp,
        JSON.stringify(
          [...this.identities.values()].filter((it) => !this.temporary.has(it.id)),
          null,
          2
        ),
        { mode: 0o600 }
      )
      await rename(tmp, this.storePath)
    })
    this.writing = pending.catch((err) => console.error('[identity] save failed', err))
    return pending
  }

  onChange(fn: Listener): void {
    this.listeners.add(fn)
  }

  private emit(): void {
    for (const fn of this.listeners) {
      try {
        fn()
      } catch (err) {
        console.error('[identity] listener 报错:', err)
      }
    }
  }

  private temporary = new Set<string>()

  addDemo(name: string, homeUrl: string): string {
    const id = 'demo-' + crypto.randomUUID()
    this.temporary.add(id)
    this.identities.set(id, { id, name, group: 'Demo', homeUrl, createdAt: Date.now() })
    return id
  }

  partitionOf(id: string): string {
    if (this.temporary.has(id)) return id
    return `persist:identity_${id}`
  }

  /** agent-browser 的 --session 名，与身份一一对应 */
  sessionNameOf(id: string): string {
    return `identity_${id}`
  }

  list(): IdentityState[] {
    return [...this.identities.values()]
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((it) => {
        const win = this.hosts.get(it.id)?.window
        const alive = !!win && !win.isDestroyed()
        // url / title 必须读内容视图而非外壳窗口 —— 外壳本身不加载远端内容
        const cwc = this.workspaces.get(it.id)?.current
        const contentAlive = alive && !!cwc && !cwc.isDestroyed()
        return {
          ...it,
          partition: this.partitionOf(it.id),
          isOpen: alive,
          detached: alive && win !== this.dashboard,
          targetId: this.workspaces.get(it.id)?.targetId ?? null,
          currentUrl: contentAlive ? cwc.getURL() : null,
          title: contentAlive ? cwc.getTitle() : null,
          children: this.workspaces.get(it.id)?.children() ?? [],
          tabs: this.workspaces.get(it.id)?.list() ?? [],
          proxy: this.proxyStateOf(it)
        }
      })
  }

  /** 把内部 proxy 配置 + 密码存储状态，组合成不含明文密码的对外视图。 */
  private proxyStateOf(it: Identity): ProxyState | null {
    if (!it.proxy) return null
    return {
      scheme: it.proxy.scheme,
      host: it.proxy.host,
      port: it.proxy.port,
      username: it.proxy.username,
      hasPassword: secretStore.has(it.id),
      secretEncrypted: secretStore.isEncrypted(it.id)
    }
  }

  setToolbar(id: string, status: ToolbarStatus | null): void {
    const host = this.hosts.get(id)
    if (host && status?.status !== 'running') stopBoost(host.window)
    if (status) this.toolbar.set(id, status)
    else this.toolbar.delete(id)
    this.pushers.get(id)?.()
  }

  onToolbar(handler: (id: string, action: ToolbarAction) => void): void {
    this.toolbarHandler = handler
  }

  pointer(wc: Electron.WebContents, x: number, y: number): void {
    if (wc.isDestroyed() || !Number.isFinite(x) || !Number.isFinite(y)) return
    void wc
      .executeJavaScriptInIsolatedWorld(999, [
        {
          code: `(()=>{
      const pointer = document.createElement('div')
      pointer.style.cssText='position:fixed;z-index:2147483647;pointer-events:none;left:${x}px;top:${y}px;width:18px;height:18px;border-radius:50%;border:2px solid white;background:#2479ffb0;box-shadow:0 0 0 4px #2479ff55'
      document.documentElement.append(pointer)
      pointer.animate([{transform:'translate(-50%,-50%) scale(.5)'},{transform:'translate(-50%,-50%) scale(1.6)',opacity:0}],{duration:720,fill:'both'})
      setTimeout(()=>pointer.remove(),750)
    })()`
        }
      ])
      .catch(() => undefined)
  }

  recordingPages(id: string): { page: Electron.WebContents; opener?: string; popup?: boolean }[] {
    return this.workspaces.get(id)?.recordingPages() ?? []
  }

  hasIdentity(id: string): boolean {
    return this.identities.has(id)
  }

  pinTab(id: string, target?: string): ReturnType<TabWorkspace['pin']> {
    const workspace = this.workspaces.get(id)
    if (!workspace) throw Error('IDENTITY_NOT_OPEN')
    return workspace.pin(target)
  }

  page(id: string, target?: string): Electron.WebContents {
    const workspace = this.workspaces.get(id)
    if (!workspace) throw new Error('IDENTITY_NOT_OPEN')
    return workspace.page(target)
  }

  async createTaskTab(id: string, url?: string): Promise<TabState> {
    const workspace = this.workspaces.get(id)
    const identity = this.identities.get(id)
    if (!workspace || !identity) throw Error('IDENTITY_NOT_OPEN')
    return workspace.create(url ?? identity.homeUrl, true)
  }

  async command(name: string, args: Record<string, unknown>): Promise<unknown> {
    const id = String(args.identity)
    const identity = this.identities.get(id)
    if (!identity) throw new Error('IDENTITY_NOT_FOUND')
    const workspace = this.workspaces.get(id)
    if (name === 'identity_stats')
      return workspace?.stats() ?? { memoryKB: 0, cpu: 0, tabs: 0, suspended: 0, processes: 0 }
    if (name === 'list_tabs') return workspace?.list() ?? []
    if (name === 'update_identity') {
      const patch: Partial<Identity> = {}
      const label = (v: unknown): string => {
        if (typeof v !== 'string' || v.length > 128)
          throw new Error('Expected text up to 128 characters')
        return v.trim()
      }
      if (args.name !== undefined) {
        patch.name = label(args.name)
        if (!patch.name) throw new Error('Name required')
      }
      if (args.homeUrl !== undefined) patch.homeUrl = webUrl(args.homeUrl)
      if (args.group !== undefined) patch.group = label(args.group)
      for (const key of ['tags', 'favorites'] as const) {
        const raw = args[key]
        if (raw === undefined) continue
        if (!Array.isArray(raw) || raw.length > 200) throw new Error('Expected up to 200 items')
        patch[key] = [...new Set(raw.map(key === 'tags' ? label : webUrl).filter(Boolean))]
      }
      if (args.idleMinutes !== undefined) {
        const n = args.idleMinutes
        if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0 || n > 10080)
          throw new Error('Expected 0–10080 idle minutes')
        patch.idleMinutes = n
      }
      if (args.backgroundBoost !== undefined) {
        if (typeof args.backgroundBoost !== 'boolean')
          throw Error('Expected backgroundBoost boolean')
        patch.backgroundBoost = args.backgroundBoost
      }
      Object.assign(identity, patch)
      const host = this.hosts.get(id)
      if (host && host.window !== this.dashboard && patch.backgroundBoost !== undefined)
        setBoostEnabled(host.window, patch.backgroundBoost)
      workspace?.updatePolicy()
      await this.persist()
      this.pushers.get(id)?.()
      this.emit()
      return this.list().find((i) => i.id === id)
    }
    if (!workspace) throw new Error('IDENTITY_NOT_OPEN')
    if (name === 'create_tab')
      return workspace.create(webUrl(args.url ?? identity.homeUrl), args.background === true)
    if (typeof args.target !== 'string' || !args.target) throw new Error('TAB_REQUIRED')
    if (name === 'activate_tab') return workspace.activate(args.target)
    if (name === 'close_tab') return workspace.close(args.target)
    throw new Error('UNKNOWN_TAB_COMMAND')
  }

  async add(name: string, homeUrl = DEFAULT_HOME): Promise<IdentityState> {
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    const identity: Identity = {
      id,
      name: name.trim() || `Identity ${this.identities.size + 1}`,
      homeUrl: webUrl(normalizeInput(homeUrl.trim() || DEFAULT_HOME)),
      createdAt: Date.now()
    }
    this.identities.set(id, identity)
    await this.persist()
    this.emit()
    return this.list().find((x) => x.id === id)!
  }

  async remove(id: string): Promise<void> {
    this.closeWindow(id)
    this.identities.delete(id)
    this.temporary.delete(id)
    await this.persist()
    this.emit()
    // 身份色按列表序号取，删掉靠前的一个会让后面所有身份的颜色前移。
    // 主界面靠 emit 重渲染就够了，但各窗口顶栏是 push 模式，
    // 不主动重推的话色点会停在旧颜色，和主界面对不上。
    this.pushAll()
  }

  /** 重推所有已打开窗口的顶栏状态。用于身份集合发生变化后同步派生信息（如身份色）。 */
  private pushAll(): void {
    for (const push of this.pushers.values()) push()
  }

  bindDashboard(win: BrowserWindow, createDetached: DetachedFactory): void {
    this.dashboard = win
    this.createDetached = createDetached
    win.on('resize', () => {
      if (this.active) this.hosts.get(this.active)?.layout()
    })
    win.once('closed', () => {
      for (const [id, host] of this.hosts) if (host.window === win) this.dispose(id)
      if (this.dashboard === win) this.dashboard = undefined
    })
  }

  activeIdentity(): string | null {
    return this.active
  }

  private hideActive(): void {
    if (!this.active) return
    this.hosts.get(this.active)?.contentView.setVisible(false)
    this.active = null
  }

  undock(): void {
    if (!this.docked) return
    const id = this.docked
    this.docked = null
    const host = this.hosts.get(id)
    if (!host) return
    host.setDock(null)
    if (this.active !== id && host.window === this.dashboard) {
      host.contentView.setVisible(false)
    } else {
      host.layout()
    }
  }

  async dock(
    id: string,
    target: string | undefined,
    rect: Electron.Rectangle,
    attachIfDetached = false
  ): Promise<boolean> {
    if (!this.dashboard || this.dashboard.isDestroyed() || this.active !== null) return false
    if (!this.identities.has(id)) return false
    let host = this.hosts.get(id)
    if (!host || host.window.isDestroyed()) {
      await this.openWindow(id)
      this.hideActive()
      host = this.hosts.get(id)
    }
    if (!host || host.window.isDestroyed()) return false
    if (host.window !== this.dashboard) {
      if (!attachIfDetached) return false
      const previous = host.window
      setBoostEnabled(previous, false)
      this.workspaces.get(id)?.moveTo(this.dashboard)
      previous.destroy()
    }
    if (this.docked && this.docked !== id) this.undock()
    if (target) {
      try {
        const ws = this.workspaces.get(id)
        const currentList = ws?.list() ?? []
        const activeTab = currentList.find((t) => t.active)
        if (ws && activeTab?.tabId !== target && currentList.some((t) => t.tabId === target)) {
          ws.activate(target)
        }
      } catch {
        // Ignore stale tab id during transition
      }
    }
    this.docked = id
    host.setDock(rect)
    this.pushers.get(id)?.()
    return true
  }

  showDashboard(): void {
    this.hideActive()
    if (this.dashboard && !this.dashboard.isDestroyed()) this.dashboard.webContents.focus()
    this.emit()
  }

  private standalone(id: string): BrowserWindow {
    if (!this.createDetached) throw Error('WINDOW_NOT_READY')
    const identity = this.identities.get(id)!
    const win = this.createDetached(id, identity.name)
    setBoostEnabled(win, identity.backgroundBoost === true)
    win.on('resize', () => this.hosts.get(id)?.layout())
    win.once('closed', () => {
      setBoostEnabled(win, false)
      // An emptied shell also closes after reattachment. Its tabs have a new owner.
      if (this.hosts.get(id)?.window === win) this.dispose(id)
    })
    return win
  }

  private present(id: string, host: IdentityHost): void {
    if (host.window === this.dashboard) {
      this.undock()
      if (this.active !== id) this.hideActive()
      this.active = id
    }
    host.show()
    this.workspaces.get(id)?.current?.focus()
    this.pushers.get(id)?.()
    this.emit()
  }

  detach(id: string): void {
    const host = this.hosts.get(id)
    if (!host) throw Error('IDENTITY_NOT_OPEN')
    if (this.docked === id) this.undock()
    if (host.window === this.dashboard) {
      const win = this.standalone(id)
      if (this.active === id) this.hideActive()
      this.workspaces.get(id)!.moveTo(win)
    }
    this.present(id, host)
  }

  attach(id: string): void {
    const host = this.hosts.get(id)
    if (!host) throw Error('IDENTITY_NOT_OPEN')
    if (!this.dashboard || this.dashboard.isDestroyed()) throw Error('DASHBOARD_CLOSED')
    const previous = host.window
    if (previous !== this.dashboard) {
      setBoostEnabled(previous, false)
      this.workspaces.get(id)!.moveTo(this.dashboard)
      previous.destroy()
    }
    this.present(id, host)
  }

  /**
   * 打开（或聚焦）该身份的窗口。
   * 返回时 targetId 已解析完成，保证调用方拿到的映射可直接给 agent 用。
   */
  async openWindow(id: string, background = false): Promise<IdentityState> {
    const pending = this.opening.get(id)
    if (pending) {
      if (background) return pending
      const host = this.hosts.get(id)
      if (host) this.present(id, host)
      else {
        await pending
        const opened = this.hosts.get(id)
        if (opened) this.present(id, opened)
      }
      return pending
    }
    const task = this.ensureWindow(id, background)
    this.opening.set(id, task)
    try {
      return await task
    } finally {
      if (this.opening.get(id) === task) this.opening.delete(id)
    }
  }

  private async ensureWindow(id: string, background: boolean): Promise<IdentityState> {
    const identity = this.identities.get(id)
    if (!identity) throw new Error(`身份不存在: ${id}`)

    const existing = this.hosts.get(id)
    if (existing && !existing.window.isDestroyed()) {
      if (!background) this.present(id, existing)
      return this.list().find((x) => x.id === id)!
    }

    const partition = this.partitionOf(id)
    await this.applyProxyToSession(identity)
    if (!this.identities.has(id)) throw new Error('IDENTITY_REMOVED')
    const homeUrl = webUrl(normalizeInput(identity.homeUrl))
    identity.homeUrl = homeUrl
    identity.lastUsedAt = Date.now()
    void this.persist().catch(() => undefined)

    if (background && (!this.dashboard || this.dashboard.isDestroyed()))
      throw Error('DASHBOARD_CLOSED')
    const host = new IdentityHost(this.dashboard ?? this.standalone(id), () => this.closeWindow(id))
    this.hosts.set(id, host)

    // 顶栏：本地页面 + 专用 preload
    const chrome = new WebContentsView({
      webPreferences: {
        preload: join(__dirname, '../preload/chrome.js'),
        contextIsolation: true,
        nodeIntegration: false
      }
    })

    host.contentView.addChildView(chrome)
    this.chromes.set(id, chrome)
    const workspace = new TabWorkspace(host, identity, partition, {
      focusAddress: () => {
        if (!host.contentView.getVisible() || chrome.webContents.isDestroyed()) return
        chrome.webContents.focus()
        chrome.webContents.send('chrome:address')
      },
      favorite: () => this.toggleFavorite(id),
      changed: () => {
        if (this.hosts.get(id) !== host) return
        this.pushers.get(id)?.()
        this.emit()
      },
      blocker: () => this.popupBlocker,
      busy: () => this.toolbar.has(id),
      pointer: (wc, x, y) => this.pointer(wc, x, y),
      blocked: (url) => {
        this.lastBlockedPopup = { identityId: id, url, at: Date.now() }
        this.emit()
      }
    })
    workspace.bindShortcuts(chrome.webContents)
    this.workspaces.set(id, workspace)

    host.contentView.on('bounds-changed', () => {
      const { width, height } = host.contentView.getBounds()
      chrome.setBounds({ x: 0, y: 0, width, height: CHROME_HEIGHT })
      workspace.layout({
        x: 0,
        y: CHROME_HEIGHT,
        width,
        height: Math.max(0, height - CHROME_HEIGHT)
      })
    })

    // ── 顶栏状态同步 ──────────────────────────────────────────────
    const pushState = (): void => {
      const win = host.window
      if (win.isDestroyed() || chrome.webContents.isDestroyed()) return
      const wc = workspace.current
      if (!wc) return
      if (win !== this.dashboard) win.setTitle(identity.name + ' — ' + wc.getTitle())
      chrome.webContents.send('chrome:state', {
        tabs: workspace.list(),
        tabLimit: MAX_TABS,
        theme: this.theme,
        failure: workspace.failure,
        canReopen: workspace.canReopen,
        favorites: identity.favorites ?? [],
        agent: this.toolbar.get(id) ?? null,
        url: workspace.failure?.url || wc.getURL() || null,
        title: wc.getTitle() || null,
        canGoBack: wc.navigationHistory.canGoBack(),
        canGoForward: wc.navigationHistory.canGoForward(),
        loading: wc.isLoading(),
        identityName: identity.name,
        // 每次推送时重算序号：中途删掉别的身份后颜色要跟着主界面一起变，
        // 缓存下来反而会和列表不一致。
        identityColor: identityColor([...this.identities.keys()].indexOf(id)),
        partition,
        // 顶栏是独立文档，拿不到主界面的 localStorage，语言只能由主进程带过来
        lang: this.lang
      })
    }
    this.pushers.set(id, pushState)

    // Give Chromium a viewport without covering the task pane or taking focus.
    if (background) host.layout(true)
    else this.present(id, host)

    // 顶栏与内容并行加载
    const chromeHtml =
      is.dev && process.env['ELECTRON_RENDERER_URL']
        ? `${process.env['ELECTRON_RENDERER_URL']}/chrome.html`
        : join(__dirname, '../renderer/chrome.html')

    try {
      const loading = Promise.all([
        chromeHtml.startsWith('http')
          ? chrome.webContents.loadURL(chromeHtml)
          : chrome.webContents.loadFile(chromeHtml),
        workspace.create(homeUrl)
      ])
      // Chromium needs a nonzero initial viewport before the first document
      // loads. Return focus in the same tick so the demo never covers the workspace.
      if (this.temporary.has(id) && this.active === id) this.showDashboard()
      await loading
    } catch (error) {
      if (this.hosts.get(id) === host) this.closeWindow(id)
      throw error
    }

    // 顶栏 title 带上身份名，便于在 CDP target 列表里区分是哪个身份的框架页
    // （否则多身份的顶栏 title 全是 "导航栏"，排查时无法分辨）。
    // 同时绑 did-finish-load：并发打开多身份时单次调用可能赶在加载完成前，
    // 导致 title 停在 "chrome.html"。
    const chromeTitle = `[chrome] ${identity.name}`
    const setChromeTitle = (): void => {
      if (chrome.webContents.isDestroyed()) return
      void chrome.webContents
        .executeJavaScript(`document.title = ${JSON.stringify(chromeTitle)}`)
        .catch(() => {
          /* 顶栏已销毁，忽略 */
        })
    }
    chrome.webContents.on('did-finish-load', setChromeTitle)
    setChromeTitle()

    pushState()

    this.emit()
    return this.list().find((x) => x.id === id)!
  }

  private dispose(id: string): void {
    const host = this.hosts.get(id)
    if (!host) return
    if (this.docked === id) this.docked = null
    this.hosts.delete(id)
    this.opening.delete(id)
    host.unmount()
    if (this.active === id) this.active = null
    this.pushers.delete(id)
    const chrome = this.chromes.get(id)
    this.chromes.delete(id)
    const workspace = this.workspaces.get(id)
    this.workspaces.delete(id)
    workspace?.destroy()
    if (chrome && !chrome.webContents.isDestroyed()) chrome.webContents.close()
    this.emit()
  }

  closeWindow(id: string): void {
    const win = this.hosts.get(id)?.window
    if (win && win !== this.dashboard && !win.isDestroyed()) win.close()
    else this.dispose(id)
  }

  // ── 代理 ────────────────────────────────────────────────────────

  /**
   * 把某身份的代理配置应用到它的 partition session。
   * 未配置代理时显式设为 direct —— 否则复用了同名 partition 的旧 session
   * 可能残留上一次的代理配置。
   */
  private async applyProxyToSession(identity: Identity): Promise<void> {
    const sess = session.fromPartition(this.partitionOf(identity.id))
    if (identity.proxy) {
      await sess.setProxy({ proxyRules: buildProxyRules(identity.proxy) })
    } else {
      await sess.setProxy({ mode: 'direct' })
    }
    await sess.forceReloadProxyConfig()
  }

  /**
   * 设置（或更新）某身份的代理。密码单独加密存储，绝不进 identities.json。
   * 若窗口已打开，即时对其 session 生效并同步 WebRTC 策略，无需重开窗口。
   */
  async setProxy(id: string, input: ProxyFields | string): Promise<IdentityState> {
    const identity = this.identities.get(id)
    if (!identity) throw new Error(`身份不存在: ${id}`)

    const parsed = parseProxyInput(input)
    if ('error' in parsed) throw new Error(parsed.error)

    identity.proxy = {
      scheme: parsed.scheme,
      host: parsed.host,
      port: parsed.port,
      username: parsed.username
    }
    // 密码：给了就存，没给则保留原有（编辑时用户常不重填密码）
    if (parsed.password !== undefined) {
      await secretStore.set(id, parsed.password)
    } else if (!parsed.username) {
      // 既无用户名也无密码：视为无认证代理，清掉可能的旧密码
      await secretStore.remove(id)
    }

    await this.persist()
    await this.applyProxyToSession(identity)

    this.workspaces.get(id)?.updatePolicy()
    this.emit()
    return this.list().find((x) => x.id === id)!
  }

  /** 清除某身份的代理，恢复直连。 */
  async clearProxy(id: string): Promise<IdentityState> {
    const identity = this.identities.get(id)
    if (!identity) throw new Error(`身份不存在: ${id}`)

    delete identity.proxy
    await secretStore.remove(id)
    await this.persist()
    await this.applyProxyToSession(identity)

    this.workspaces.get(id)?.updatePolicy()
    this.emit()
    return this.list().find((x) => x.id === id)!
  }

  /**
   * 测试某身份的代理是否生效：用该 partition 的 session 请求一个回显 IP 的服务，
   * 返回实际出口 IP。
   *
   * 认证：window 的请求走 app.on('login')（能反查 webContents → 身份）；
   * 但这里是无 webContents 的 net.request，app 级 login 拿不到身份，
   * 所以在请求对象上直接挂 'login' 回填凭据。
   */
  async testProxy(id: string): Promise<{ ok: boolean; ip?: string; error?: string }> {
    const identity = this.identities.get(id)
    if (!identity) throw new Error(`身份不存在: ${id}`)

    const sess = session.fromPartition(this.partitionOf(id))
    // 确保 session 上的代理配置是最新的（可能窗口还没开过）
    await this.applyProxyToSession(identity)
    const cred = await this.proxyCredentials(id)

    return new Promise((resolve) => {
      const req = net.request({ url: IP_ECHO_URL, session: sess, useSessionCookies: false })
      let body = ''
      const timer = setTimeout(() => {
        req.abort()
        resolve({ ok: false, error: '测试超时（15s）—— 代理可能不可达或认证失败' })
      }, 15_000)

      // 代理认证：net.request 无 webContents，只能在请求上直接回填
      req.on('login', (authInfo, callback) => {
        if (authInfo.isProxy && cred) callback(cred.username, cred.password)
        else callback()
      })

      req.on('response', (res) => {
        res.on('data', (c) => (body += c))
        res.on('end', () => {
          clearTimeout(timer)
          try {
            const ip = JSON.parse(body).ip as string
            resolve({ ok: true, ip })
          } catch {
            resolve({ ok: false, error: `响应无法解析: ${body.slice(0, 200)}` })
          }
        })
      })
      req.on('error', (err) => {
        clearTimeout(timer)
        resolve({ ok: false, error: err.message })
      })
      req.end()
    })
  }

  /** 供 MCP / 工具层查询：身份 → CDP target 映射 */
  mapping(): Array<{
    id: string
    name: string
    partition: string
    sessionName: string
    targetId: string | null
    url: string | null
    isOpen: boolean
    children: ChildWindowState[]
    tabs: TabState[]
    group?: string
    tags?: string[]
    proxy: ProxyState | null
  }> {
    return this.list().map((it) => ({
      id: it.id,
      name: it.name,
      partition: it.partition,
      sessionName: this.sessionNameOf(it.id),
      targetId: it.targetId,
      url: it.currentUrl,
      isOpen: it.isOpen,
      children: it.children,
      tabs: it.tabs,
      group: it.group,
      tags: it.tags,
      proxy: it.proxy
    }))
  }

  closeAll(): void {
    for (const id of [...this.hosts.keys()]) this.closeWindow(id)
  }

  /** 由顶栏 webContents 反查它属于哪个身份 */
  private identityOfChrome(wcId: number): string | null {
    for (const [id, view] of this.chromes) {
      if (!view.webContents.isDestroyed() && view.webContents.id === wcId) return id
    }
    return null
  }

  /**
   * 由内容视图或其子窗口的 webContents.id 反查所属身份。
   * 供 app.on('login') 定位是哪个身份触发了代理认证。
   */
  identityOfWebContents(wcId: number): string | null {
    for (const [id, workspace] of this.workspaces) if (workspace.owns(wcId)) return id
    return null
  }

  /** 取某身份的代理认证凭据（供 app.on('login') 回填）。无则返回 null。 */
  async proxyCredentials(id: string): Promise<{ username: string; password: string } | null> {
    const identity = this.identities.get(id)
    if (!identity?.proxy?.username) return null
    const password = (await secretStore.get(id)) ?? ''
    return { username: identity.proxy.username, password }
  }

  /**
   * 注册顶栏导航 IPC。
   *
   * 关键点：动作一律作用在**内容视图**上，绝不作用在外壳窗口或顶栏，
   * 否则会把顶栏自己导航掉，或产生额外 target 破坏身份映射。
   */
  private toggleFavorite(id: string): void {
    const url = this.workspaces.get(id)?.current?.getURL()
    if (!url || !/^https?:/i.test(url)) return
    const favorites = new Set(this.identities.get(id)?.favorites)
    if (!favorites.delete(url)) favorites.add(url)
    void this.command('update_identity', { identity: id, favorites: [...favorites] }).catch(() =>
      this.pushers.get(id)?.()
    )
  }

  registerChromeIpc(): void {
    const contentOf = (wcId: number): Electron.WebContents | undefined => {
      const id = this.identityOfChrome(wcId)
      return id ? this.workspaces.get(id)?.current : undefined
    }
    ipcMain.on('chrome:control', (e, action: ToolbarAction) => {
      const id = this.identityOfChrome(e.sender.id)
      if (id && ['pause', 'takeover', 'resume'].includes(action)) this.toolbarHandler?.(id, action)
    })
    ipcMain.on('chrome:tab', (e, name: string, target?: string) => {
      const id = this.identityOfChrome(e.sender.id)
      if (!id) return
      if (name === 'reopen_tab') return this.workspaces.get(id)?.reopen()
      if (name === 'create_tab') return this.workspaces.get(id)?.newTab()
      if (!['activate_tab', 'close_tab'].includes(name)) return
      void this.command(name, { identity: id, target }).catch(() => this.pushers.get(id)?.())
    })
    ipcMain.on('chrome:favorite', (e) => {
      const id = this.identityOfChrome(e.sender.id)
      if (id) this.toggleFavorite(id)
    })
    ipcMain.on('chrome:back', (e) => {
      const wc = contentOf(e.sender.id)
      if (wc?.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
    })

    ipcMain.on('chrome:forward', (e) => {
      const wc = contentOf(e.sender.id)
      if (wc?.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
    })

    ipcMain.on('chrome:reload', (e) => {
      const wc = contentOf(e.sender.id)
      if (!wc) return
      // 加载中则停止，否则刷新 —— 与顶栏按钮的双态一致
      if (wc.isLoading()) wc.stop()
      else {
        const id = this.identityOfChrome(e.sender.id)
        if (id) this.workspaces.get(id)?.reload()
      }
    })

    ipcMain.on('chrome:home', (e) => {
      const id = this.identityOfChrome(e.sender.id)
      if (!id) return
      const home = this.identities.get(id)?.homeUrl ?? DEFAULT_HOME
      void contentOf(e.sender.id)
        ?.loadURL(normalizeInput(home))
        .catch(() => undefined)
    })

    ipcMain.on('chrome:navigate', (e, raw: string) => {
      const wc = contentOf(e.sender.id)
      if (!wc || !raw) return
      wc.focus()
      const url = normalizeInput(raw)
      if (/^https?:\/\//i.test(url)) void wc.loadURL(url).catch(() => undefined)
    })

    ipcMain.on('chrome:refresh', (e) => {
      const id = this.identityOfChrome(e.sender.id)
      if (id) this.pushers.get(id)?.()
    })

    ipcMain.on('chrome:ready', (e) => {
      const id = this.identityOfChrome(e.sender.id)
      if (id) this.pushers.get(id)?.()
    })
  }
}

export const identityManager = new IdentityManager()
