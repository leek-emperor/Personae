import { useEffect, useState } from 'react'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import type { IdentityState } from '../../preload/types'
import type { Scenario, ScenarioRun } from '../../shared/scenario'
import { Button } from './components/ui/button'
import { Select } from './Select'
import { Demo, ScenarioLaunch } from './ScenarioLaunch'
import { RunMonitor } from './RunMonitor'
import './assets/live.css'

export type LiveSelection = { type: 'scenario'; name?: string } | { type: 'run'; runId?: string }

interface Props {
  identities: IdentityState[]
  zh: boolean
  selection?: LiveSelection
  select: (selection: LiveSelection) => void
  edit: (scenario?: Scenario) => void
}

function message(e: unknown): string {
  return String(e).split('Error: ').pop() || String(e)
}

export function LiveView({ identities, zh, selection, select, edit }: Props): React.JSX.Element {
  const [scenarios, setScenarios] = useState<Scenario[]>([])
  const [runs, setRuns] = useState<ScenarioRun[]>([])
  const [failure, setFailure] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const api = window.api.scenario

  // Tasks and saved scenarios can also arrive from a connected agent.
  useEffect(() => {
    let disposed = false
    let timer: number
    let loadPlansAt = 0
    async function refresh(): Promise<void> {
      let delay = 1600
      try {
        if (!document.hidden) {
          const [next, saved] = await Promise.all([
            api.runs(),
            Date.now() >= loadPlansAt ? api.list() : undefined
          ])
          if (disposed) return
          if (saved) {
            setScenarios(saved)
            loadPlansAt = Date.now() + 5000
          }
          setRuns(next.sort((a, b) => b.startedAt - a.startedAt))
          if (next.some((run) => run.state === 'running')) delay = 320
          setFailure('')
        }
      } catch (e) {
        if (!disposed) setFailure(message(e))
      }
      if (!disposed) timer = window.setTimeout(refresh, delay)
    }
    void refresh()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [api, selection])

  function change(next: LiveSelection): void {
    setError('')
    select(next)
  }
  async function execute(task: () => Promise<void>): Promise<void> {
    setPending(true)
    setError('')
    try {
      await task()
    } catch (e) {
      setError(message(e))
    } finally {
      setPending(false)
    }
  }
  function launch(request: () => Promise<string>): void {
    void execute(async () => change({ type: 'run', runId: await request() }))
  }
  const latest = runs[0]
  const history = selection ? selection.type === 'run' : !!latest
  const current =
    selection?.type === 'run' && selection.runId
      ? runs.find((r) => r.runId === selection.runId)
      : latest
  const plan =
    selection?.type === 'scenario' ? scenarios.find((s) => s.name === selection.name) : undefined
  const remove = zh ? '删除场景' : 'Delete scenario'
  const label = zh ? '选择场景' : 'Choose a scenario'
  const live = runs.filter((r) => r.state === 'running' || r.state === 'paused').length

  return (
    <section className="live-view">
      <div className="lv-bar">
        <div className="lv-tabs">
          <button aria-pressed={!history} onClick={() => change({ type: 'scenario' })}>
            {zh ? '场景库' : 'Library'}
          </button>
          <button aria-pressed={history} onClick={() => change({ type: 'run' })}>
            {zh ? '运行记录' : 'Runs'} {live > 0 && <i className="signal" />}
            <span>{runs.length}</span>
          </button>
        </div>
        <Button variant="outline" onClick={() => edit()} disabled={pending}>
          <Plus /> {zh ? '新建场景' : 'New scenario'}
        </Button>
      </div>
      {(failure || error) && (
        <p role="alert" className="err">
          {failure || error}
        </p>
      )}
      {history ? (
        <>
          {latest && (
            <div className="lv-picker">
              <Select
                label={zh ? '选择运行记录' : 'Choose a run'}
                value={current?.runId ?? ''}
                onChange={(runId) => change({ type: 'run', runId })}
                options={runs.map((run) => ({
                  value: run.runId,
                  label:
                    run.name +
                    ' · ' +
                    new Date(run.startedAt).toLocaleString(zh ? 'zh-CN' : 'en-GB') +
                    (run.state === 'running' ? (zh ? ' · 执行中' : ' · Live') : '')
                }))}
              />
            </div>
          )}
          {current ? (
            <RunMonitor
              key={current.runId}
              run={current}
              identities={identities}
              zh={zh}
              execute={execute}
              busy={pending}
            />
          ) : (
            <p className="empty">
              {latest
                ? zh
                  ? '此记录已过期，请选择其他记录。'
                  : 'This run expired. Select another run.'
                : zh
                  ? '运行场景后，来这里查看各角色的操作。'
                  : 'Run a scenario to see what each role did.'}
            </p>
          )}
        </>
      ) : (
        <>
          {scenarios.length > 0 && (
            <div className="lv-picker">
              <Select
                label={label}
                value={plan?.name ?? ''}
                onChange={(name) => change({ type: 'scenario', name })}
                options={[
                  { value: '', label: zh ? '内置演示 · 订单退款' : 'Demo · Order refunds' },
                  ...scenarios.map((s) => ({ value: s.name, label: s.name }))
                ]}
              />
              {plan && (
                <>
                  <Button variant="ghost" onClick={() => edit(plan)} disabled={pending}>
                    <Pencil />
                    {zh ? '编辑' : 'Edit'}
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    title={remove}
                    aria-label={remove}
                    disabled={pending}
                    onClick={() => {
                      if (
                        window.confirm(
                          zh ? '确认删除场景「' + plan.name + '」？' : 'Delete “' + plan.name + '”?'
                        )
                      )
                        void execute(async () => {
                          await api.remove(plan.name)
                          change({ type: 'scenario' })
                        })
                    }}
                  >
                    <Trash2 />
                  </Button>
                </>
              )}
            </div>
          )}
          {plan ? (
            <ScenarioLaunch
              key={JSON.stringify(plan)}
              scenario={plan}
              execute={execute}
              identities={identities}
              zh={zh}
              pending={pending}
              launch={launch}
            />
          ) : (
            <Demo zh={zh} pending={pending} launch={launch} />
          )}
        </>
      )}
    </section>
  )
}
