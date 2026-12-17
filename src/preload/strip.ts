import { contextBridge, ipcRenderer } from 'electron'
contextBridge.exposeInMainWorld('strip', {
  mac: process.platform === 'darwin',
  action: (name: string, id?: string) => ipcRenderer.invoke('strip:action', name, id),
  subscribe: (listener: (state: unknown) => void) => {
    ipcRenderer.on('strip:state', (_, state) => listener(state))
  }
})
