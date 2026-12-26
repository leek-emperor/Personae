import type { McpSetupInfo } from '../../preload/types'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue
} from './components/ui/select'

import { clients, titles, type Client } from './hosts'

interface Props {
  client: Client
  hosts: McpSetupInfo['hosts']
  zh: boolean
  busy: boolean
  onSelect: (key: Client) => void
}

export function HostPicker({ client, hosts, zh, busy, onSelect }: Props): React.JSX.Element {
  const active =
    client === 'openclawNode' ? 'openclaw' : client === 'vscodeLocal' ? 'vscode' : client
  const detected = clients.filter((key) => hosts[key].detected)
  const others = clients.filter((key) => !hosts[key].detected)
  const custom = zh ? '其他 MCP 客户端' : 'Other MCP client'
  const label = zh ? '选择客户端' : 'Choose client'
  function group(keys: typeof clients, heading: string): React.JSX.Element | null {
    if (!keys.length) return null
    return (
      <SelectGroup>
        <SelectLabel>{heading}</SelectLabel>
        {keys.map((key) => (
          <SelectItem key={key} value={key} textValue={titles[key]}>
            {titles[key]}
          </SelectItem>
        ))}
      </SelectGroup>
    )
  }

  return (
    <div className="pick-client">
      <strong>{label}</strong>
      <Select value={active} disabled={busy} onValueChange={(next) => onSelect(next as Client)}>
        <SelectTrigger aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" align="start" collisionPadding={10}>
          {group(detected, zh ? '检测到客户端或配置' : 'Client or settings found')}
          {group(others, zh ? '更多客户端' : 'More clients')}
          <SelectSeparator />
          <SelectItem value="custom">{custom}</SelectItem>
        </SelectContent>
      </Select>
      {active === 'vscode' && (
        <div role="group" aria-label={zh ? '会话类型' : 'Session type'}>
          {(['vscode', 'vscodeLocal'] as const).map((key) => (
            <button
              key={key}
              className="quiet"
              aria-pressed={client === key}
              disabled={busy}
              onClick={() => onSelect(key)}
            >
              {key === 'vscode' ? 'Copilot' : 'Local'}
            </button>
          ))}
        </div>
      )}
      {active === 'openclaw' && (
        <div role="group" aria-label={zh ? '运行方式' : 'Deployment'}>
          {(['openclaw', 'openclawNode'] as const).map((key) => (
            <button
              key={key}
              className="quiet"
              aria-pressed={client === key}
              disabled={busy}
              onClick={() => onSelect(key)}
            >
              {key === 'openclaw'
                ? zh
                  ? '本机'
                  : 'Local'
                : zh
                  ? '远程网关 · 只读'
                  : 'Remote gateway · Read-only'}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
