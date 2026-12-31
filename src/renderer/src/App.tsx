import { Appearance } from './Appearance'
import { useCallback, useEffect, useRef, useState } from 'react'
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import type { AgentInfo, IdentityState, McpSetupInfo } from '../../preload/types'
import { DICTS, detectLang, saveLang, type Lang } from './i18n'
import { Workspace } from './Workspace'
import type { Scenario } from '../../shared/scenario'
import { LiveView, type LiveSelection } from './LiveView'
import { ScenarioEditor, TeachingStatus } from './ScenarioEditor'
import { Tasks, type TaskBadge } from './Tasks'
import { Activity } from './Activity'
import { useDashboard } from './useDashboard'
import { QuickOpen } from './QuickOpen'
import { modKey, panes, type Pane } from './navigation'
import { Icon, Mark } from './ShellIcons'
import { Connections } from './Connections'
import './assets/workspace.css'
import './assets/shell.css'

function App(): React.JSX.Element {
  const [identities, setIdentities] = useState<IdentityState[] | null>(null)
  const [info, setInfo] = useState<AgentInfo | null>(null)
  const [mcp, setMcp] = useState<McpSetupInfo | null>(null)
  const [view, setView] = useState<Pane>('workspace')
  const [editor, setEditor] = useState<{ scenario?: Scenario }>()
  const [selection, setSelection] = useState<LiveSelection>()
  const [quick, setQuick] = useState(false)
  const [lang, setLang] = useState<Lang>(detectLang)
  const [popup, setPopup] = useState<boolean | null>(null)
  const [blocked, setBlocked] = useState('')
  const [error, setError] = useState('')
  const [taskBadge, setTaskBadge] = useState<TaskBadge>('idle')
  const [railCollapsed, setRailCollapsed] = useState(
    () => localStorage.getItem('personae:rail-collapsed') === '1'
  )
  const { dashboard, refreshDashboard, dashboardError } = useDashboard()
  const request = useRef(0)
  const t = DICTS[lang],
    zh = lang === 'zh'
  const names = {
    workspace: zh ? '工作台' : 'Workspace',
    tasks: zh ? '浏览器任务' : 'Browser tasks',
    activity: zh ? '操作记录' : 'Activity',
    live: zh ? '多角色场景' : 'Scenarios',
    connect: zh ? '连接与配置' : 'Connections'
  }
  const jump = useCallback((next: Pane, id?: string) => {
    setView(next)
    requestAnimationFrame(() => {
      if (id) window.dispatchEvent(new CustomEvent('personae:reveal', { detail: id }))
      else document.getElementById('pane-title')?.focus({ preventScroll: true })
    })
  }, [])

  useEffect(() => {
    document.documentElement.lang = zh ? 'zh-CN' : 'en'
    void window.api.app.setLanguage(lang).catch((e) => setError(String(e)))
  }, [lang, zh])

  const list = useCallback(async () => {
    const seq = ++request.current
    try {
      const next = await window.api.identity.list()
      if (seq === request.current) setIdentities(next)
    } catch (e) {
      setError(String(e))
    }
  }, [])
  const refresh = useCallback(async () => {
    await Promise.all([list(), refreshDashboard()])
  }, [list, refreshDashboard])
  const inspect = useCallback(async () => {
    try {
      const [agent, setup, blocker] = await Promise.all([
        window.api.agent.info(),
        window.api.mcp.info(),
        window.api.app.getPopupBlocker()
      ])
      setInfo(agent)
      setMcp(setup)
      setPopup(blocker)
    } catch (e) {
      setError(String(e))
    }
  }, [])
  useEffect(() => {
    // Collapse bursts of navigation events into one snapshot per paint. MCP
    // configuration and bridge discovery are independent of page changes.
    let frame = 0
    const schedule = (): void => {
      // Occluded Electron windows can suspend animation frames while a task tab opens.
      if (document.hidden) {
        cancelAnimationFrame(frame)
        frame = 0
        void list()
        return
      }
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0
          void list()
        })
    }
    schedule()
    const start = setTimeout(() => void inspect(), 0)
    const unsubscribe = window.api.identity.onChanged(schedule)
    let timer: ReturnType<typeof setTimeout>
    const unsubscribePopup = window.api.app.onPopupBlocked((url) => {
      try {
        setBlocked(new URL(url).host)
      } catch {
        return
      }
      clearTimeout(timer)
      timer = setTimeout(() => setBlocked(''), 4000)
    })
    return () => {
      unsubscribe()
      unsubscribePopup()
      cancelAnimationFrame(frame)
      clearTimeout(start)
      clearTimeout(timer)
    }
  }, [list, inspect])
  useEffect(() => {
    if (info && !info.bridgePort) {
      const retry = setTimeout(() => void inspect(), 3000)
      return () => clearTimeout(retry)
    }
    return undefined
  }, [info, inspect])
  useEffect(() => {
    function keydown(e: KeyboardEvent): void {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.altKey ||
        e.shiftKey ||
        !(e.ctrlKey || e.metaKey) ||
        document.querySelector('dialog[open],[aria-modal=true]')
      )
        return
      if (e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setQuick(true)
      }
      if (e.key.toLowerCase() === 'b') {
        e.preventDefault()
        setRailCollapsed((prev) => {
          const next = !prev
          localStorage.setItem('personae:rail-collapsed', next ? '1' : '0')
          return next
        })
      }
      const pane = panes[Number(e.key) - 1]
      if (pane) {
        e.preventDefault()
        jump(pane)
      }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [jump])
  async function togglePopup(): Promise<void> {
    const before = popup
    setPopup(null)
    try {
      setPopup(await window.api.app.setPopupBlocker(!before))
    } catch (e) {
      setError(String(e))
      setPopup(before)
    }
  }
  const sessions = dashboard?.sessions ?? []
  const waiting = sessions.filter((s) => s.status === 'waiting_user').length
  const open = identities?.filter((i) => i.isOpen).length ?? 0
  const index = new Map(identities?.map((i) => [i.id, i.name]))
  const ready = !!info?.bridgePort
  return (
    <div className={railCollapsed ? 'shell rail-collapsed' : 'shell'}>
      <aside className="rail">
        <div className="wordmark">
          <Mark />
          <strong>Personae</strong>
          <button
            type="button"
            className="quiet rail-toggle"
            title={
              (railCollapsed
                ? zh
                  ? '展开导航栏'
                  : 'Expand sidebar'
                : zh
                  ? '收起导航栏'
                  : 'Collapse sidebar') +
              ' · ' +
              modKey +
              'B'
            }
            aria-label={zh ? '切换主导航栏折叠' : 'Toggle navigation sidebar'}
            onClick={() =>
              setRailCollapsed((prev) => {
                const next = !prev
                localStorage.setItem('personae:rail-collapsed', next ? '1' : '0')
                return next
              })
            }
          >
            {railCollapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
          </button>
        </div>
        <button
          className="launch"
          onClick={() => setQuick(true)}
          title={zh ? '快速定位' : 'Quick find'}
        >
          <Icon name="search" />
          <span>{zh ? '快速定位' : 'Quick find'}</span>
          <kbd>{modKey}K</kbd>
        </button>
        <nav aria-label={zh ? '主导航' : 'Navigation'}>
          {panes.map((key, i) => (
            <button
              className="quiet"
              key={key}
              title={names[key] + ' · ' + modKey + (i + 1)}
              aria-label={names[key]}
              aria-current={view === key ? 'page' : undefined}
              onClick={() => jump(key)}
            >
              <Icon name={key} size={18} />
              <span>{names[key]}</span>
              {key === 'workspace' && waiting > 0 && <b className="attention">{waiting}</b>}
              {key === 'tasks' && taskBadge === 'attention' && <b className="attention">1</b>}
              {key === 'tasks' && taskBadge === 'running' && <i className="signal" />}
            </button>
          ))}
        </nav>
        <section className="session-rail">
          <h2>
            {zh ? '控制会话' : 'Sessions'}
            <span>{sessions.length}</span>
          </h2>
          {!sessions.length && (
            <p>
              {zh
                ? 'Agent 接管身份后，可在这里查看进度。'
                : 'When an agent takes control, its session appears here.'}
            </p>
          )}
          {sessions.map((s) => (
            <button
              className="quiet"
              key={s.identity}
              title={index.get(s.identity)}
              onClick={() => jump('workspace', s.identity)}
            >
              <i className={'signal ' + s.status} />
              <span className="ellip">
                {index.get(s.identity) ?? s.identity}
                <small className="ellip">
                  {
                    {
                      waiting_user: zh ? '等待接管' : 'Needs help',
                      running: s.clientName,
                      paused: zh ? '已暂停' : 'Paused',
                      manual: zh ? '人工操作' : 'Manual'
                    }[s.status]
                  }
                </small>
              </span>
            </button>
          ))}
        </section>
        <TeachingStatus zh={zh} onReview={() => setEditor({})} />
        <footer>
          <button
            className="quiet"
            role="switch"
            aria-label={t.popupBlocker}
            aria-checked={!!popup}
            title={t.popupBlockerHint}
            disabled={popup === null}
            onClick={() => void togglePopup()}
          >
            <Icon name="shield" />
            <span>{t.popupBlocker}</span>
            <i className="block-switch" />
          </button>
          <button
            className="quiet bridge"
            title={zh ? '查看连接状态' : 'Connection status'}
            onClick={() => jump('connect')}
          >
            <i className={'signal ' + (!ready ? 'paused' : '')} />
            <span>
              {!info
                ? t.loading
                : ready
                  ? zh
                    ? '本地服务就绪'
                    : 'Bridge ready'
                  : zh
                    ? '等待本地服务'
                    : 'Connecting…'}
            </span>
          </button>
        </footer>
      </aside>
      <main className={view === 'tasks' ? 'desk desk-tasks' : 'desk'}>
        {view !== 'tasks' && (
          <header className="page-top">
            <div>
              <h1 id="pane-title" tabIndex={-1}>
                {names[view]}
              </h1>
              <p>
                {view === 'workspace'
                  ? zh
                    ? `已打开 ${open} 个身份 · ${sessions.length} 个控制会话`
                    : `${open} open · ${sessions.length} session${sessions.length === 1 ? '' : 's'}`
                  : view === 'live'
                    ? zh
                      ? '让多个身份接力完成任务，实时查看各角色的页面和验收结果。'
                      : 'Run a workflow across identities and review each role’s actions.'
                    : view === 'activity'
                      ? zh
                        ? '仅保留本次运行的最近 300 条操作，不含输入和页面内容。'
                        : 'Up to 300 recent actions in memory. Inputs and page content stay out of this log.'
                      : zh
                        ? '选择要连接的 Agent，授权它使用本机浏览器。'
                        : 'Connect an agent to your local browser.'}
              </p>
            </div>
            <div className="utilities">
              <Appearance zh={zh} onError={setError} />
              <button
                className="quiet"
                title={zh ? 'Switch to English' : '切换到中文'}
                onClick={() => {
                  const next = zh ? 'en' : 'zh'
                  saveLang(next)
                  setLang(next)
                }}
              >
                <Icon name="globe" />
                {zh ? 'EN' : '中文'}
              </button>
            </div>
          </header>
        )}
        {blocked && (
          <div role="status" className="popup-toast">
            {t.popupBlocked(blocked)}
          </div>
        )}
        {error && (
          <div className="err row" role="alert">
            {error}
            <button
              onClick={() => {
                setError('')
                void inspect()
                void list()
              }}
            >
              {t.refresh}
            </button>
          </div>
        )}
        {dashboardError && (
          <div className="err" role="alert">
            {dashboardError}
          </div>
        )}
        {identities === null ? (
          <p role="status">{t.loading}</p>
        ) : (
          <>
            <div className="pane" hidden={view !== 'workspace'} data-pane="workspace">
              {!identities.length && (
                <div className="intro">
                  <Icon name="window" size={23} />
                  <div>
                    <strong>
                      {zh ? '创建第一个浏览器身份' : 'Create your first browser identity'}
                    </strong>
                    <p>
                      {zh
                        ? '填写名称和常用网址，打开身份登录。每个身份独立保存登录状态。'
                        : 'Enter a name and website, then open it to sign in. Each identity keeps its own sign-in.'}
                    </p>
                  </div>
                  <button
                    onClick={() => {
                      setSelection({ type: 'scenario' })
                      jump('live')
                    }}
                  >
                    <Icon name="live" />
                    {zh ? '体验多角色演示' : 'Try the demo'}
                  </button>
                  <button onClick={() => jump('connect')}>
                    {zh ? '接入 Agent' : 'Connect an agent'}
                    <Icon name="arrow" />
                  </button>
                </div>
              )}
              <Workspace
                identities={identities}
                dashboard={dashboard}
                lang={lang}
                refresh={refresh}
              />
            </div>
            <div className="pane" hidden={view !== 'tasks'} data-pane="tasks">
              <Tasks
                identities={identities}
                zh={zh}
                visible={view === 'tasks' && !quick && !editor}
                openWorkspace={() => jump('workspace')}
                onStatus={setTaskBadge}
              />
            </div>
            {view === 'live' && (
              <div className="pane">
                <LiveView
                  zh={zh}
                  identities={identities}
                  selection={selection}
                  select={setSelection}
                  edit={(scenario) => setEditor({ scenario })}
                />
              </div>
            )}
            {view === 'activity' && (
              <div className="pane">
                <Activity
                  identities={identities}
                  dashboard={dashboard}
                  lang={lang}
                  refresh={refreshDashboard}
                />
              </div>
            )}
            <div hidden={view !== 'connect'} className="pane">
              <Connections
                identities={identities}
                lang={lang}
                info={info}
                mcp={mcp}
                refresh={inspect}
              />
            </div>
          </>
        )}
      </main>
      {editor && (
        <ScenarioEditor
          zh={zh}
          identities={identities ?? []}
          scenario={editor.scenario}
          onSave={(scenario) => {
            setSelection({ type: 'scenario', name: scenario.name })
            jump('live')
          }}
          onClose={() => setEditor(undefined)}
        />
      )}
      {quick && (
        <QuickOpen
          close={() => setQuick(false)}
          names={names}
          jump={jump}
          identities={identities ?? []}
          zh={zh}
        />
      )}
    </div>
  )
}
export default App
