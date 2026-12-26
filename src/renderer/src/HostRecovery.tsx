import { useState } from 'react'
import type { HostInfo, SetupTarget } from '../../preload/types'
import { Button } from './components/ui/button'

type Operation = 'restore' | 'remove'

interface Props {
  host: HostInfo
  zh: boolean
  busy: boolean
  onApply: (operation: Operation, kind: SetupTarget) => void
}

export function HostRecovery({ host, zh, busy, onApply }: Props): React.JSX.Element | null {
  const [pending, setPending] = useState<{
    operation: Operation
    kind: SetupTarget
    label: string
  }>()
  if (!host.canRestore && !host.canRestoreSkill && !host.installed && !host.canRemoveSkill)
    return null
  function action(operation: Operation, kind: SetupTarget, label: string): React.JSX.Element {
    return (
      <Button
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() => setPending({ operation, kind, label })}
      >
        {label}
      </Button>
    )
  }
  return (
    <details
      onToggle={(e) => {
        if (!e.currentTarget.open) setPending(undefined)
      }}
    >
      <summary>{zh ? '恢复或移除' : 'Restore or remove'}</summary>
      <p>
        {zh
          ? '恢复会撤销 Personae 上次对该文件的修改。文件如有其他更改，将保留现有内容。'
          : 'Restore undoes the last change Personae made to a file. Files edited since then are left untouched.'}
      </p>
      <div className="row">
        {host.canRestore && action('restore', 'config', zh ? '恢复配置' : 'Restore config')}
        {host.canRestoreSkill && action('restore', 'skill', zh ? '恢复 Skill' : 'Restore skill')}
        {host.installed &&
          action('remove', 'config', zh ? '移除 Personae 服务' : 'Remove Personae server')}
        {host.canRemoveSkill && action('remove', 'skill', zh ? '移除 Skill' : 'Remove skill')}
      </div>
      {pending && (
        <div className="note" role="alert">
          <strong>
            {pending.label}
            {zh ? '？' : '?'}
          </strong>
          <code className="path">{pending.kind === 'skill' ? host.path : host.configPath}</code>
          <p>
            {zh
              ? '共用此文件的客户端都会受到影响。'
              : 'This affects every client sharing this file.'}
          </p>
          <div className="row">
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => setPending(undefined)}
            >
              {zh ? '取消' : 'Cancel'}
            </Button>
            <Button
              variant={pending.operation === 'remove' ? 'destructive' : 'default'}
              size="sm"
              disabled={busy}
              onClick={() => {
                setPending(undefined)
                onApply(pending.operation, pending.kind)
              }}
            >
              {zh ? '确认' : 'Confirm'}
            </Button>
          </div>
        </div>
      )}
    </details>
  )
}
