import { ipcRenderer } from 'electron'
import type { TeachingAPI } from '../shared/teaching'

export const teaching: TeachingAPI = {
  status: () => ipcRenderer.invoke('teaching:status'),
  start: (name, roles) => ipcRenderer.invoke('teaching:start', name, roles),
  stop: () => ipcRenderer.invoke('teaching:stop'),
  discard: () => ipcRenderer.invoke('teaching:discard'),
  library: () => ipcRenderer.invoke('teaching:library'),
  import: () => ipcRenderer.invoke('teaching:import'),
  export: (draft) => ipcRenderer.invoke('teaching:export', draft),
  validate: (scenario) => ipcRenderer.invoke('teaching:validate', scenario),
  save: (draft, editing) => ipcRenderer.invoke('teaching:save', draft, editing)
}
