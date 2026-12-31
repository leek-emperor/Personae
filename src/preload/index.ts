import type { TaskApi, TaskEvent } from '../shared/tasks'
import { scenario } from './scenario'
import { teaching } from './teaching'
import type { Host, SetupTarget } from './types'
import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'

const task: TaskApi = {
  prepareTarget: (bound, claimed) => ipcRenderer.invoke('task:prepareTarget', bound, claimed),
  readHistory: () => ipcRenderer.invoke('task:readHistory'),
  saveHistory: (history) => ipcRenderer.invoke('task:saveHistory', history),
  availability: () => ipcRenderer.invoke('task:availability'),
  run: (input) => ipcRenderer.invoke('task:run', input),
  control: (action, goal) => ipcRenderer.invoke('task:control', action, goal),
  approve: (id, allow) => ipcRenderer.invoke('task:approve', id, allow),
  setApprovalMode: (mode) => ipcRenderer.invoke('task:setApprovalMode', mode),
  reply: (id, answer) => ipcRenderer.invoke('task:reply', id, answer),
  dock: (request) => ipcRenderer.invoke('task:dock', request),
  exchange: (provider, offer, id) => ipcRenderer.invoke('task:exchange', provider, offer, id),
  cancelExchange: (id) => ipcRenderer.invoke('task:cancelExchange', id),
  onEvent(callback) {
    const receive = (_: Electron.IpcRendererEvent, event: TaskEvent): void => callback(event)
    ipcRenderer.on('task:event', receive)
    return () => ipcRenderer.removeListener('task:event', receive)
  }
}

const api = {
  task,
  scenario,
  teaching,
  command: (name: string, args: Record<string, unknown>) =>
    ipcRenderer.invoke('runtime:command', name, args),
  identity: {
    list: () => ipcRenderer.invoke('identity:list'),
    add: (name: string, homeUrl?: string) => ipcRenderer.invoke('identity:add', name, homeUrl),
    open: (id: string) => ipcRenderer.invoke('identity:open', id),
    close: (id: string) => ipcRenderer.invoke('identity:close', id),
    remove: (id: string) => ipcRenderer.invoke('identity:remove', id),
    setProxy: (id: string, input: unknown) => ipcRenderer.invoke('identity:setProxy', id, input),
    clearProxy: (id: string) => ipcRenderer.invoke('identity:clearProxy', id),
    testProxy: (id: string) => ipcRenderer.invoke('identity:testProxy', id),
    onChanged: (cb: () => void) => {
      const handler = (): void => cb()
      ipcRenderer.on('identity:changed', handler)
      return () => ipcRenderer.removeListener('identity:changed', handler)
    }
  },
  agent: {
    info: () => ipcRenderer.invoke('agent:info'),
    targets: () => ipcRenderer.invoke('agent:targets')
  },
  mcp: {
    info: () => ipcRenderer.invoke('mcp:info'),
    installSkill: (key: Host) => ipcRenderer.invoke('mcp:installSkill', key),
    verify: () => ipcRenderer.invoke('mcp:verify'),
    installClient: (key: Host) => ipcRenderer.invoke('mcp:installClient', key),
    remove: (key: Host, kind: SetupTarget) => ipcRenderer.invoke('mcp:remove', key, kind),
    restore: (key: Host, kind: SetupTarget) => ipcRenderer.invoke('mcp:restore', key, kind)
  },
  app: {
    setTheme: (theme: 'system' | 'dark' | 'light') => ipcRenderer.invoke('app:setTheme', theme),
    onDashboardChanged: (handler: () => void) => {
      ipcRenderer.on('dashboard:changed', handler)
      return () => ipcRenderer.removeListener('dashboard:changed', handler)
    },
    // 语言由主界面决定，主进程负责广播给各身份窗口的顶栏 ——
    // 顶栏是独立文档，读不到主界面的 localStorage。
    systemLocale: process.argv.find((arg) => arg.startsWith('--personae-locale='))?.split('=')[1],
    setLanguage: (lang: string) => ipcRenderer.invoke('app:setLanguage', lang),
    getPopupBlocker: () => ipcRenderer.invoke('app:getPopupBlocker'),
    setPopupBlocker: (enabled: boolean) => ipcRenderer.invoke('app:setPopupBlocker', enabled),
    onPopupBlocked: (cb: (url: string) => void) => {
      const handler = (_e: unknown, url: string): void => cb(url)
      ipcRenderer.on('app:popupBlocked', handler)
      return () => ipcRenderer.removeListener('app:popupBlocked', handler)
    }
  }
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronAPI
  // @ts-ignore (define in dts)
  window.api = api
}
