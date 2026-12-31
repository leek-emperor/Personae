import { registerTasks } from './tasks-ipc'
import { registerScenarios } from './scenario-ipc'
import { registerScenarioRecording } from './scenario-record'
import { bindStrip, refreshStrips, setupStrip, windowFrame } from './window-strip'
import { bindUpdates, identityChanged } from './events'
import { dispatch } from './runtime'
import { setupSessions, forgetSession } from './sessions'
import { setupRemote } from './remote'
import { app, shell, BrowserWindow, ipcMain, nativeTheme } from 'electron'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { enableCdp, discoverCdpPort, listTargets } from './cdp'
import { identityManager, DEFAULT_HOME } from './identity'
import { secretStore } from './secret-store'
import {
  startAgentBridge,
  stopAgentBridge,
  bridgePort,
  bridgeFilePath,
  agentBrowserPath
} from './agent-bridge'
import { getMcpSetupInfo, changeHost, verifyMcp, refreshManagedSkills } from './mcp-setup'

// 必须在 app ready 之前开启 CDP —— 命令行 switch 只在启动时生效
const debugPort = process.env.PERSONAE_DEBUG_CDP === '1'
if (debugPort) enableCdp()

let mainWindow: BrowserWindow | null = null

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1220,
    ...windowFrame,
    minWidth: 780,
    minHeight: 540,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#191a1c' : '#ffffff',
    height: 860,
    show: false,
    autoHideMenuBar: true,
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      additionalArguments: [
        `--personae-locale=${app.getPreferredSystemLanguages()[0] || app.getLocale()}`
      ],
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  const win = mainWindow
  bindStrip(win)
  win.once('ready-to-show', () => win.show())
  win.once('closed', () => {
    if (mainWindow === win) {
      mainWindow = null
    }
  })

  // 控制台窗口自身的外链走系统浏览器（它不是身份窗口，不受单 target 约束）
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault())
  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (/^https?:\/\//i.test(details.url)) void shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function registerIpc(): void {
  registerTasks(() => mainWindow?.webContents)
  registerScenarios(() => mainWindow?.webContents)
  registerScenarioRecording(() => mainWindow?.webContents)
  setupStrip(() => {
    if (!mainWindow) createWindow()
    mainWindow?.show()
    mainWindow?.focus()
  })
  ipcMain.handle('runtime:command', (event, name, args) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame)
      throw Error('LOCAL_ONLY')
    return dispatch(name, args, 'local', 'Personae')
  })
  ipcMain.handle('identity:list', () => identityManager.list())

  ipcMain.handle('identity:add', async (_e, name: string, homeUrl?: string) => {
    return identityManager.add(name, homeUrl || DEFAULT_HOME)
  })

  ipcMain.handle('identity:open', async (_e, id: string) => {
    const state = await identityManager.openWindow(id)

    return state
  })

  ipcMain.handle('identity:close', (_e, id: string) => {
    identityManager.closeWindow(id)
    return true
  })

  ipcMain.handle('identity:remove', async (_e, id: string) => {
    await identityManager.remove(id)
    forgetSession(id)
    return true
  })

  ipcMain.handle('identity:setProxy', async (_e, id: string, input: unknown) =>
    identityManager.setProxy(id, input as Parameters<typeof identityManager.setProxy>[1])
  )

  ipcMain.handle('identity:clearProxy', async (_e, id: string) => identityManager.clearProxy(id))

  ipcMain.handle('identity:testProxy', async (_e, id: string) => identityManager.testProxy(id))

  ipcMain.handle('agent:info', async () => {
    let cdpPort: number | null = null
    let cdpError: string | null = null
    try {
      if (debugPort) cdpPort = await discoverCdpPort(3000)
    } catch (err) {
      cdpError = err instanceof Error ? err.message : String(err)
    }
    return {
      cdpPort,
      cdpError,
      bridgePort: bridgePort(),
      bridgeUrl: `http://127.0.0.1:${bridgePort()}`,
      bridgeFile: bridgeFilePath(),
      agentBrowserPath: agentBrowserPath()
    }
  })

  ipcMain.handle('agent:targets', async () => {
    try {
      return { targets: debugPort ? await listTargets() : [] }
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) }
    }
  })

  // ── MCP 一键配置：用户无需装 Node / agent-browser ──────────────
  function requireDashboard(event: Electron.IpcMainInvokeEvent): void {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame)
      throw Error('LOCAL_ONLY')
  }
  ipcMain.handle('mcp:info', (event) => {
    requireDashboard(event)
    return getMcpSetupInfo()
  })
  ipcMain.handle('mcp:verify', (event) => {
    requireDashboard(event)
    return verifyMcp()
  })
  ipcMain.handle('mcp:installClient', (event, key) => {
    requireDashboard(event)
    return changeHost(key, 'config', 'install')
  })
  ipcMain.handle('mcp:installSkill', (event, key) => {
    requireDashboard(event)
    return changeHost(key, 'skill', 'install')
  })
  for (const operation of ['remove', 'restore'] as const) {
    ipcMain.handle('mcp:' + operation, (event, key, kind) => {
      requireDashboard(event)
      return changeHost(key, kind, operation)
    })
  }

  // Keep the browser chrome in sync even when the dashboard is closed on macOS.
  let appearance: 'system' | 'dark' | 'light' = 'system'
  const applyTheme = (): void => {
    const theme =
      appearance === 'system' ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light') : appearance
    identityManager.setTheme(theme)
    refreshStrips(theme)
    mainWindow?.setBackgroundColor(theme === 'dark' ? '#191a1c' : '#ffffff')
  }
  nativeTheme.on('updated', applyTheme)
  ipcMain.handle('app:setTheme', (_event, mode) => {
    appearance = mode === 'dark' || mode === 'light' ? mode : 'system'
    applyTheme()
  })
  ipcMain.handle('app:setLanguage', (_e, lang: string) => {
    identityManager.setLanguage(lang)
    refreshStrips(undefined, lang)
  })

  // 弹窗拦截开关：默认开，与主流浏览器一致。
  ipcMain.handle('app:getPopupBlocker', () => identityManager.popupBlockerEnabled())
  ipcMain.handle('app:setPopupBlocker', (_e, enabled: boolean) => {
    identityManager.setPopupBlocker(!!enabled)
    return identityManager.popupBlockerEnabled()
  })
}

app.whenReady().then(async () => {
  electronApp.setAppUserModelId('com.electron')

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  await identityManager.load()
  // 预加载密码存储缓存，使 list() 里的 hasPassword / secretEncrypted 同步可靠
  await secretStore.init()

  // 代理认证：带账密的代理需要 HTTP 407 认证，Chromium 触发 app 级 'login' 事件。
  // 只处理 isProxy 的认证，按触发的 webContents 反查所属身份并回填其凭据；
  // 非代理认证（如站点 basic auth）不介入，交还默认行为。
  app.on('login', (event, webContents, _details, authInfo, callback) => {
    if (!authInfo.isProxy) return // 站点认证：放行默认处理
    const id = webContents ? identityManager.identityOfWebContents(webContents.id) : null
    if (!id) return
    event.preventDefault()
    void identityManager.proxyCredentials(id).then((cred) => {
      if (cred) callback(cred.username, cred.password)
      else callback() // 无凭据：放弃认证，让请求按失败处理
    })
  })

  bindUpdates((topic) => {
    if (topic === 'identity') refreshStrips()
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(topic + ':changed')
  })
  // 身份状态变化 → 通知渲染层
  identityManager.onChange(() => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      identityChanged()
      // 有被拦截的弹窗则单独推给界面做提示（读一次即消费）
      const blocked = identityManager.takeBlockedPopup()
      if (blocked) mainWindow.webContents.send('app:popupBlocked', blocked.url)
    }
  })

  setupSessions()
  if (app.isPackaged) void refreshManagedSkills()
  setupRemote((name, args, id, label) => dispatch(name, args, 'remote:' + id, label))
  registerIpc()
  // 身份窗口顶栏的导航 IPC（后退/前进/刷新/主页/地址栏）
  identityManager.registerChromeIpc()
  try {
    await startAgentBridge()
  } catch (err) {
    console.error('[main] agent bridge 启动失败:', err)
  }

  createWindow()
  if (debugPort)
    try {
      const port = await discoverCdpPort(8000)
      console.log(`\n[personae] CDP 端口: ${port}`)
      console.log(`[personae] Agent Bridge: http://127.0.0.1:${bridgePort()}/info`)
      console.log(`[personae] 发现文件: ${bridgeFilePath()}`)
      console.log(`[personae] agent-browser: ${agentBrowserPath()}\n`)
    } catch (err) {
      console.error('[main] CDP 端口发现失败:', err)
    }

  app.on('activate', () => {
    if (!mainWindow) createWindow()
    else mainWindow.show()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  // 关掉身份窗口与 bridge，避免留下孤儿进程/端口
  identityManager.closeAll()
  stopAgentBridge()
})
