import { app } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export function loadBrowserSdk(): Promise<typeof import('../../packages/personae-mcp/client.mjs')> {
  const path = app.isPackaged
    ? join(process.resourcesPath, 'client.mjs')
    : join(app.getAppPath(), 'packages/personae-mcp/client.mjs')
  return import(/* @vite-ignore */ pathToFileURL(path).href)
}
