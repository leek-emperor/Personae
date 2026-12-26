import { fileURLToPath } from 'node:url'

const keys = [
  'PERSONAE_BRIDGE_FILE',
  'PERSONAE_APP_NAME',
  'XDG_CONFIG_HOME',
  'APPDATA',
  'HOME',
  'USERPROFILE'
]
export const server = {
  command: process.execPath,
  args: [fileURLToPath(new URL('../../scripts/mcp-server.mjs', import.meta.url))],
  env: Object.fromEntries(
    keys.filter((key) => process.env[key]).map((key) => [key, process.env[key]])
  )
}
