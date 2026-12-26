import type { Host } from '../../preload/types'

export const titles = {
  codex: 'Codex',
  claude: 'Claude Code',
  antigravity: 'Google Antigravity',
  cursor: 'Cursor',
  dsh: 'Dsh',
  copilot: 'GitHub Copilot CLI',
  hermes: 'Hermes Agent',
  kimi: 'Kimi Code CLI',
  openclaw: 'OpenClaw',
  opencode: 'OpenCode',
  pi: 'pi',
  qwen: 'Qwen Code',
  vscode: 'VS Code Copilot'
} satisfies Record<Exclude<Host, 'openclawNode'>, string>

export const clients = Object.keys(titles) as (keyof typeof titles)[]
export type Client = Host | 'custom' | 'vscodeLocal'

export function checkHint(client: Client, zh: boolean): string {
  switch (client) {
    case 'custom':
      return ''
    case 'vscode':
    case 'vscodeLocal':
      return zh
        ? '从命令面板运行「MCP: List Servers」，按提示启动 Personae。'
        : 'Run “MCP: List Servers” in the command palette and start Personae if prompted.'
    case 'cursor':
      return zh
        ? '在 Cursor 设置的 Tools & MCP 中查看服务状态。'
        : 'Check Tools & MCP in Cursor settings.'
    case 'kimi':
    case 'qwen':
      return zh ? '在对话中输入 /mcp 查看服务。' : 'Use /mcp in the chat to inspect servers.'
    case 'openclawNode':
      return zh
        ? '在这台电脑上运行 openclaw node restart，再从已配对的网关发起验证。'
        : 'Run openclaw node restart on this desktop, then verify from the paired gateway.'
    default:
      return (
        (zh ? '可在终端检查配置，运行 ' : 'Check in a terminal with ') +
        {
          codex: 'codex mcp get personae',
          claude: 'claude mcp list',
          dsh: 'dsh web --dump-config',
          pi: 'pi mcp list',
          opencode: 'opencode mcp list',
          openclaw: 'openclaw mcp doctor personae',
          hermes: 'hermes mcp test personae',
          antigravity: 'agy mcp list',
          copilot: 'copilot mcp list'
        }[client]
      )
  }
}
