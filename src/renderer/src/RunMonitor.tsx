import { useEffect, useRef, useState } from 'react'
import {
  Camera,
  CircleCheck,
  CircleDashed,
  CircleX,
  Download,
  Hand,
  Maximize2,
  Minimize2,
  Monitor,
  MousePointer2,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  Square
} from 'lucide-react'
import type { IdentityState } from '../../preload/types'
import type {
  ScenarioControl,
  ScenarioFrame,
  ScenarioItem,
  ScenarioRun
} from '../../shared/scenario'
import { identityColor } from '../../shared/colors'
import { Button } from './components/ui/button'
import { Select } from './Select'

interface Props {
  run: ScenarioRun
  identities: IdentityState[]
  zh: boolean
  execute: (task: () => Promise<void>) => Promise<void>
  busy: boolean
}

const icons = {
  queued: CircleDashed,
  running: Play,
  failed: CircleX,
  skipped: SkipForward,
  done: CircleCheck,
  cancelled: Square
}
const formats = [
  { value: 'html', label: 'HTML' },
  { value: 'md', label: 'Markdown' },
  { value: 'json', label: 'JSON' },
  { value: 'webm', label: 'WebM' }
] as const

function actionLabel(action: string, zh: boolean): string {
  if (!zh) return action.replaceAll('_', ' ')
  const translated: Record<string, string> = {
    click: '点击',
    fill: '填写',
    type: '输入',
    press: '按键',
    select: '选择',
    wait_for: '等待',
    get_text: '读取',
    get_url: '读取网址',
    run_skill: '回放技能',
    open: '打开页面'
  }
  return translated[action] ?? action
}

function stepName(step: ScenarioItem): string {
  return step.title || step.id
}

function seconds(ms: number): string {
  return (Math.max(0, ms) / 1000).toFixed(1) + ' s'
}

// RunMonitor is keyed by runId. Stop reading when hidden, and fetch one final
// batch when the execution finishes so replay includes the last screenshot.
function useFrames(runId: string, active: boolean): { frames: ScenarioFrame[]; error: string } {
  const [frames, setFrames] = useState<ScenarioFrame[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    let disposed = false
    let timer: number
    let since: number | undefined
    async function read(): Promise<void> {
      try {
        if (!document.hidden || !active) {
          const batch = await window.api.scenario.frames(runId, since)
          if (disposed) return
          if (!active) setFrames(batch)
          else if (batch.length) {
            // A live preview needs only the newest image for each role.
            setFrames((old) =>
              Array.from(new Map([...old, ...batch].map((f) => [f.role, f])).values())
            )
          }
          if (batch.length) since = batch[batch.length - 1].at
          setError('')
        }
      } catch (e) {
        if (!disposed) setError(String(e))
      }
      if (active && !disposed) timer = window.setTimeout(read, 220)
    }
    void read()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [runId, active])
  return { frames, error }
}

function ExportReport({
  runId,
  captured,
  zh,
  busy,
  execute
}: Pick<Props, 'zh' | 'busy' | 'execute'> & {
  runId: string
  captured: boolean
}): React.JSX.Element {
  const [format, setFormat] = useState('html')
  const [exported, setExported] = useState(false)
  const options = captured ? formats : formats.slice(0, 3)
  const current = options.find((f) => f.value === format)?.value ?? 'html'
  const label =
    current === 'webm' ? (zh ? '导出录像' : 'Export video') : zh ? '导出报告' : 'Export report'
  const status = busy
    ? zh
      ? '导出中…'
      : 'Exporting…'
    : exported
      ? zh
        ? '已导出'
        : 'Exported'
      : label
  return (
    <div className="row lv-export">
      <Select
        label={zh ? '导出格式' : 'Export format'}
        value={current}
        options={[...options]}
        onChange={(v) => {
          setFormat(v)
          setExported(false)
        }}
      />
      <Button
        variant="outline"
        disabled={busy}
        onClick={() =>
          void execute(async () => {
            setExported(false)
            setExported(await window.api.scenario.export(runId, current))
          })
        }
      >
        {exported ? <CircleCheck /> : <Download />}
        {status}
      </Button>
    </div>
  )
}

export function RunMonitor({ run, identities, zh, execute, busy }: Props): React.JSX.Element {
  const stage = useRef<HTMLDivElement>(null)
  const [focus, setFocus] = useState('')
  const [cursor, setCursor] = useState(-1)
  const [playing, setPlaying] = useState(false)
  const active = run.state === 'running' || run.state === 'paused'
  const { frames, error } = useFrames(run.runId, active)
  const index = cursor < 0 ? frames.length - 1 : Math.min(cursor, frames.length - 1)
  const frame = frames[index]
  const next = frames[index + 1]
  useEffect(() => {
    if (!playing || !frame || !next) return
    const timer = setTimeout(
      () => {
        setCursor(index + 1)
        if (index + 2 >= frames.length) setPlaying(false)
      },
      Math.min(1500, Math.max(100, next.at - frame.at))
    )
    return () => clearTimeout(timer)
  }, [playing, frame, next, index, frames.length])

  const api = window.api.scenario
  const states = zh
    ? {
        running: '执行中',
        paused: '已暂停',
        failed: '失败',
        done: '已完成',
        cancelled: '已停止',
        queued: '等待中',
        skipped: '已跳过'
      }
    : {
        running: 'Running',
        paused: 'Paused',
        failed: 'Failed',
        done: 'Completed',
        cancelled: 'Stopped',
        queued: 'Queued',
        skipped: 'Skipped'
      }
  const demoRoles: Record<string, string> = zh
    ? { seller: '商家', buyer: '买家', support: '客服' }
    : { seller: 'Seller', buyer: 'Buyer', support: 'Support' }
  const roleName = (role: string): string =>
    identities.some((i) => i.id === run.roles[role].identity && i.name.startsWith('Demo · ')) &&
    Object.hasOwn(demoRoles, role)
      ? demoRoles[role]
      : role
  const done = run.steps.filter((s) => s.state === 'done').length
  const paused = run.state === 'paused'
  const unchecked = run.steps.filter((step) => step.outcome === 'unverified').length
  const resume = zh ? '恢复' : 'Resume'
  const pause = zh ? '当前步骤结束后暂停' : 'Pause after the current step'
  const takeover = zh ? '接管此身份' : 'Take over'
  const replay = cursor >= 0 && !active && !!frame
  const roles = Object.entries(run.roles)
  function control(action: ScenarioControl, role?: string): void {
    if (
      action === 'cancel' &&
      !window.confirm(
        zh
          ? '停止任务？已执行的操作不会撤销。'
          : 'Stop this run? Completed actions cannot be undone.'
      )
    )
      return
    void execute(() => api.control(run.runId, action, role))
  }
  function takeOver(role: string): void {
    if (
      window.confirm(
        zh
          ? '接管后将中断此角色的自动操作，并打开对应身份。继续吗？'
          : 'Interrupt automation for this role and open its browser?'
      )
    )
      void execute(() => api.takeover(run.runId, role))
  }
  function seek(position: number): void {
    setPlaying(false)
    setCursor(position)
  }
  return (
    <section className="lv-run">
      <div className="lv-bar">
        <div className="lv-stats" role="status">
          <strong className={'lv-state ' + run.state}>{states[run.state]}</strong>
          <span>
            {done} / {run.steps.length} {zh ? '步已完成' : 'steps done'}
          </span>
          {unchecked > 0 && (
            <span className="lv-state paused">
              {zh ? unchecked + ' 步待验证' : unchecked + ' unverified'}
            </span>
          )}
          {run.endedAt && <span>{seconds(run.endedAt - run.startedAt)}</span>}
        </div>
        {active ? (
          <div className="row">
            <Button
              size="sm"
              disabled={busy}
              title={paused ? resume : pause}
              onClick={() => control(paused ? 'resume' : 'pause')}
            >
              {paused ? <Play /> : <Pause />}
              {paused ? resume : zh ? '暂停' : 'Pause'}
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => control('cancel')}>
              <Square />
              {zh ? '停止' : 'Stop'}
            </Button>
          </div>
        ) : (
          <ExportReport
            runId={run.runId}
            captured={!!frame}
            zh={zh}
            busy={busy}
            execute={execute}
          />
        )}
      </div>
      {error && (
        <p role="alert" className="err">
          {error}
        </p>
      )}
      <div
        className="lv-windows"
        ref={stage}
        style={{ '--columns': focus ? 1 : Math.min(3, roles.length) } as React.CSSProperties}
      >
        {roles.map(([role, binding]) => {
          if (focus && focus !== role) return null
          const profile = identities.findIndex((i) => i.id === binding.identity)
          const steps = run.steps.filter((s) => s.role === role)
          const latest = frames.findLast((f, i) => i <= index && f.role === role)
          const current = steps.find((s) => s.state === 'running')
          const step = replay
            ? steps.find((s) => s.id === latest?.step)
            : (current ??
              steps.find((s) => s.state === 'failed') ??
              steps.findLast((s) => s.startedAt) ??
              steps[0])
          const highlighted = replay ? frame.role === role : !!current
          const pausedRole = run.pausedRoles.includes(role)
          const zoom = focus ? (zh ? '还原分屏' : 'Show all roles') : zh ? '放大' : 'Expand'
          const action = replay
            ? latest?.action
            : current && (latest?.step === current.id ? latest?.action : current.action)
          const status = pausedRole && active && !current ? 'paused' : (step?.state ?? 'queued')
          return (
            <article
              className="lv-window"
              key={role}
              data-active={highlighted}
              style={
                {
                  '--id-color': profile < 0 ? 'var(--dim)' : identityColor(profile)
                } as React.CSSProperties
              }
            >
              <div className="lv-head">
                <i />
                <strong className="ellip" title={role}>
                  {roleName(role)}
                </strong>
                <span className="ellip" title={binding.identity}>
                  {identities[profile]?.name ?? binding.identity}
                </span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  title={zoom}
                  aria-label={zoom + ' · ' + roleName(role)}
                  onClick={() => setFocus(focus ? '' : role)}
                >
                  {focus ? <Minimize2 /> : <Maximize2 />}
                </Button>
              </div>
              <div className="lv-screen">
                {latest ? (
                  <div className="lv-image">
                    <img
                      src={latest.image}
                      alt={roleName(role) + ' · ' + latest.step}
                      onLoad={({ currentTarget: img }) =>
                        img.parentElement?.style.setProperty(
                          '--ratio',
                          String(img.naturalWidth / img.naturalHeight)
                        )
                      }
                    />
                    {latest.x !== undefined && latest.y !== undefined && highlighted && (
                      <div
                        key={latest.at}
                        className="lv-pointer"
                        style={{ left: latest.x * 100 + '%', top: latest.y * 100 + '%' }}
                      >
                        <MousePointer2 size={19} />
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="lv-blind">
                    <Monitor size={23} />
                    {replay
                      ? zh
                        ? '尚未操作'
                        : 'Not started'
                      : zh
                        ? '暂无页面截图'
                        : 'No capture'}
                  </div>
                )}
              </div>
              <div className="lv-foot">
                <div className="lv-info">
                  <span className={'lv-state ' + status}>
                    {action ? actionLabel(action, zh) : states[status]}
                  </span>
                  <span className="ellip" title={step && stepName(step)}>
                    {step && stepName(step)}
                  </span>
                </div>
                {active && steps.some((s) => s.state === 'queued' || s.state === 'running') && (
                  <>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      disabled={busy || paused}
                      title={pausedRole ? resume : pause}
                      aria-label={(pausedRole ? resume : pause) + ' · ' + roleName(role)}
                      onClick={() => control(pausedRole ? 'resume' : 'pause', role)}
                    >
                      {pausedRole ? <Play /> : <Pause />}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      disabled={busy}
                      title={takeover}
                      aria-label={takeover + ' · ' + roleName(role)}
                      onClick={() => takeOver(role)}
                    >
                      <Hand />
                    </Button>
                  </>
                )}
              </div>
            </article>
          )
        })}
      </div>
      {!active && frames.length > 1 && (
        <div className="lv-player">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              if (!playing && !next) setCursor(0)
              setPlaying(!playing)
            }}
          >
            {playing ? <Pause /> : next ? <Play /> : <RotateCcw />}
            {playing ? (zh ? '暂停' : 'Pause') : zh ? '回放' : 'Replay'}
          </Button>
          <input
            type="range"
            aria-label={zh ? '回放进度' : 'Replay position'}
            min={0}
            max={frames.length - 1}
            value={index}
            onChange={(e) => seek(Number(e.target.value))}
          />
          <span>{seconds(frame.at - run.startedAt)}</span>
        </div>
      )}
      <h3>{zh ? '执行时间线' : 'Timeline'}</h3>
      <ol className="lv-steps">
        {run.steps.map((step) => {
          const Icon = icons[step.state]
          const proof = frames.findLastIndex((f) => f.step === step.id && f.role === step.role)
          const view = zh ? '查看截图' : 'View screenshot'
          return (
            <li
              key={step.id}
              data-active={replay ? frame.step === step.id : step.state === 'running'}
            >
              <Icon
                size={16}
                className={'lv-state ' + step.state}
                aria-label={states[step.state]}
              />
              <span className="ellip" title={step.role}>
                {roleName(step.role)}
              </span>
              <div>
                {stepName(step)}
                {(step.reason || step.outcome) && (
                  <small className={step.state === 'failed' ? 'bad' : 'dim'}>
                    {[step.reason, step.outcome].filter(Boolean).join(' · ')}
                  </small>
                )}
              </div>
              {step.startedAt && step.endedAt && (
                <time>{seconds(step.endedAt - step.startedAt)}</time>
              )}
              {!active && proof >= 0 && (
                <Button
                  size="icon-sm"
                  variant="ghost"
                  title={view}
                  aria-label={view + ' · ' + stepName(step)}
                  onClick={() => {
                    setFocus(step.role)
                    seek(proof)
                    requestAnimationFrame(() => stage.current?.scrollIntoView({ block: 'center' }))
                  }}
                >
                  <Camera />
                </Button>
              )}
            </li>
          )
        })}
      </ol>
    </section>
  )
}
