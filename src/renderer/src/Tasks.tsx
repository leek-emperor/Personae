import { useState } from 'react'
import { Mic, MicOff } from 'lucide-react'
import type { IdentityState } from '../../preload/types'
import type { TaskInput } from '../../shared/tasks'
import type { LiveProvider } from '../../../packages/personae-harness/src/live/index.mjs'
import { Button } from './components/ui/button'
import { Select } from './Select'
import { useBrowserTask, type Target } from './useBrowserTask'
import './assets/tasks.css'

type Props = { identities: IdentityState[]; zh: boolean; openWorkspace: () => void }

const keys = {
  gpt: 'OPENAI_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
  custom: 'PERSONAE_MODEL_URL + PERSONAE_MODEL (+ PERSONAE_MODEL_KEY)'
}

function targets(identities: IdentityState[]): (Target & { label: string; active: boolean })[] {
  return identities
    .filter((i) => i.isOpen)
    .flatMap((i) =>
      i.tabs.flatMap((tab) => {
        if (tab.suspended || !/^https?:\/\//i.test(tab.url) || !URL.canParse(tab.url)) return []
        const origin = new URL(tab.url).origin
        return [
          {
            identity: i.id,
            target: tab.tabId,
            origin,
            active: tab.active,
            label: (tab.title ? tab.title + ' · ' : '') + origin
          }
        ]
      })
    )
}

export function Tasks({ identities, zh, openWorkspace }: Props): React.JSX.Element {
  const all = targets(identities)
  const [selected, select] = useState<Target | undefined>(
    () => all.find((t) => t.identity === all[0]?.identity && t.active) ?? all[0]
  )
  if (!all.length)
    return (
      <div className="empty">
        <b>{zh ? '请先用一个身份打开网页' : 'Open a webpage in an identity first'}</b>
        {zh ? '仅支持已打开的 HTTP 或 HTTPS 标签页。' : 'Use an open HTTP or HTTPS tab.'}
        <div>
          <Button onClick={openWorkspace}>{zh ? '前往工作台' : 'Go to workspace'}</Button>
        </div>
      </div>
    )

  const identity = selected?.identity ?? all[0].identity
  const tabs = all.filter((item) => item.identity === identity)
  const tab = selected
    ? tabs.find((item) => item.target === selected.target && item.origin === selected.origin)
    : (tabs.find((item) => item.active) ?? tabs[0])
  // Never carry a draft, model response or live microphone across scopes.
  return (
    <TaskPanel
      key={JSON.stringify([identity, tab?.target, tab?.origin])}
      identities={identities}
      zh={zh}
      openWorkspace={openWorkspace}
      all={all}
      tabs={tabs}
      tab={tab}
      select={select}
    />
  )
}

type PanelProps = Props & {
  all: ReturnType<typeof targets>
  tabs: ReturnType<typeof targets>
  tab?: Target
  select: (target: Target) => void
}

function TaskPanel({
  identities,
  zh,
  openWorkspace,
  all,
  tabs,
  tab,
  select
}: PanelProps): React.JSX.Element {
  const [model, setModel] = useState<TaskInput['model']>('gpt')
  const [provider, setProvider] = useState<LiveProvider>('openai')
  const {
    draft,
    setDraft,
    goal,
    paused,
    progress,
    approval,
    result,
    error,
    active,
    start,
    control,
    approve,
    voice,
    state,
    stop,
    connect,
    proposal
  } = useBrowserTask(tab, model)
  const missing = !tab
  const locked = active || voice
  const phase = {
    observe: zh ? '读取页面' : 'Reading page',
    decision: zh ? '规划操作' : 'Planning',
    action: zh ? '执行操作' : 'Acting',
    recovery: zh ? '重新规划' : 'Replanning',
    wait: zh ? '等待页面变化' : 'Waiting for changes'
  }
  const status = {
    done: zh ? '已完成' : 'Completed',
    blocked: zh ? '需要处理' : 'Blocked',
    budget: zh ? '已达上限' : 'Limit reached',
    cancelled: zh ? '已取消' : 'Cancelled',
    timeout: zh ? '已超时' : 'Timed out'
  }
  const identityLabel = zh ? '浏览器身份' : 'Identity'
  const tabLabel = zh ? '标签页' : 'Tab'
  const modelLabel = zh ? '执行模型' : 'Task model'

  return (
    <div className="task-panel">
      <fieldset disabled={locked} className="task-target">
        <div>
          {identityLabel}
          <Select
            label={identityLabel}
            value={tabs[0]?.identity ?? ''}
            options={identities
              .filter((i) => all.some((t) => t.identity === i.id))
              .map((i) => ({ value: i.id, label: i.name }))}
            onChange={(id) => {
              const options = all.filter((item) => item.identity === id)
              select(options.find((item) => item.active) ?? options[0])
            }}
          />
        </div>
        <div>
          {tabLabel}
          <Select
            label={tabLabel}
            value={tab?.target ?? ''}
            options={tabs.map((item) => ({ value: item.target, label: item.label }))}
            onChange={(id) => {
              const next = tabs.find((item) => item.target === id)
              if (next) select(next)
            }}
          />
        </div>
        <div>
          {modelLabel}
          <Select
            label={modelLabel}
            value={model}
            options={[
              { value: 'gpt', label: 'GPT' },
              { value: 'deepseek', label: 'DeepSeek' },
              { value: 'custom', label: zh ? '自定义' : 'Custom' }
            ]}
            onChange={(value) => setModel(value as TaskInput['model'])}
          />
        </div>
      </fieldset>
      {tab ? (
        <div className="task-help">
          <bdi>{tab.origin}</bdi> ·{' '}
          {zh
            ? '任务和页面文本将发送至所选模型。'
            : 'The selected model receives your goal and page text.'}
        </div>
      ) : (
        <div className="err" role="alert">
          {zh
            ? '原标签页或站点不可用，请重新选择。'
            : 'Tab or site unavailable. Select a tab again.'}
          <Button variant="outline" onClick={openWorkspace}>
            {zh ? '工作台' : 'Workspace'}
          </Button>
        </div>
      )}
      {(!voice || active) && (
        <label className="task-goal">
          {active ? (zh ? '修改目标' : 'Revise goal') : zh ? '任务目标' : 'Goal'}
          <textarea
            value={draft}
            maxLength={2000}
            rows={3}
            placeholder={
              zh
                ? '例如，查找最近三笔订单，列出金额与配送状态。'
                : 'Find the three most recent orders and list their totals and delivery status.'
            }
            onChange={(e) => setDraft(e.target.value)}
          />
        </label>
      )}
      <div className="task-controls">
        {active ? (
          <>
            <Button
              disabled={missing || !draft.trim() || goal === draft.trim() || !!proposal}
              onClick={() => control('update', draft.trim())}
            >
              {zh ? '修改并继续' : 'Update and resume'}
            </Button>
            <Button
              variant="outline"
              disabled={!!proposal}
              onClick={() => control(paused ? 'resume' : 'pause')}
            >
              {paused ? (zh ? '继续' : 'Resume') : zh ? '暂停' : 'Pause'}
            </Button>
            {!voice && (
              <Button variant="outline" onClick={() => control('cancel')}>
                {zh ? '取消任务' : 'Cancel task'}
              </Button>
            )}
          </>
        ) : (
          !voice && (
            <Button disabled={missing || !draft.trim()} onClick={() => void start(draft.trim())}>
              {zh ? '开始任务' : 'Start task'}
            </Button>
          )
        )}
        {voice && (
          <Button variant="outline" onClick={stop}>
            <MicOff />
            {state === 'connecting'
              ? zh
                ? '取消连接'
                : 'Cancel connection'
              : zh
                ? '结束语音和任务'
                : 'End voice and task'}
          </Button>
        )}
        {active && (
          <span role="status">
            {paused
              ? zh
                ? '已暂停'
                : 'Paused'
              : approval
                ? zh
                  ? '等待确认'
                  : 'Awaiting approval'
                : progress
                  ? phase[progress.type]
                  : zh
                    ? '准备中'
                    : 'Starting'}
            {progress && ' · ' + (zh ? '步骤 ' : 'Step ') + progress.step}
          </span>
        )}
      </div>
      {proposal && (
        <div role="alert" className="task-review">
          <strong>{zh ? '确认语音目标' : 'Confirm spoken goal'}</strong>
          <div>{proposal.goal}</div>
          <div className="task-controls">
            <Button disabled={missing} onClick={() => proposal.respond(true)}>
              {zh ? '确认目标' : 'Confirm goal'}
            </Button>
            <Button variant="outline" onClick={() => proposal.respond(false)}>
              {zh ? '拒绝' : 'Reject'}
            </Button>
          </div>
        </div>
      )}
      {approval && !paused && !proposal && (
        <div role="alert" className="task-review" key={approval.id}>
          <strong>{zh ? '允许以下操作？' : 'Allow these actions?'}</strong>
          <ol>
            {approval.actions.map((action, i) => (
              <li key={i}>{action}</li>
            ))}
          </ol>
          <div className="task-controls">
            {[true, false].map((allow) => (
              <Button
                key={String(allow)}
                disabled={missing}
                variant={allow ? 'default' : 'outline'}
                onClick={() => approve(approval.id, allow)}
              >
                {allow ? (zh ? '仅允许这次' : 'Allow once') : zh ? '拒绝' : 'Deny'}
              </Button>
            ))}
          </div>
        </div>
      )}
      {error && (
        <div role="alert" className="err">
          {error}
        </div>
      )}
      {result && (
        <div role="status" className="task-review">
          <strong>
            {status[result.state]} · {result.steps}
            {zh ? ' 步' : ' steps'}
          </strong>
          {result.state === 'done' && result.verification === 'observed' && (
            <div className="task-help">
              {zh ? '只读回答 · 未执行操作' : 'Read only · no action taken'}
            </div>
          )}
          <div>{result.message}</div>
        </div>
      )}
      {!active && !voice && (
        <div className="task-help">
          {zh ? '启动应用前设置环境变量 ' : 'Set before starting the app '}
          <code>{keys[model]}</code>
        </div>
      )}
      {voice ? (
        <div className="task-help" role="status">
          {provider === 'openai' ? 'OpenAI' : 'Gemini'} ·{' '}
          {state === 'connecting'
            ? zh
              ? '正在连接麦克风…'
              : 'Connecting microphone…'
            : zh
              ? '麦克风开启，正在聆听'
              : 'Microphone on, listening'}
        </div>
      ) : (
        !active && (
          <details>
            <summary>{zh ? '使用实时语音' : 'Use live voice'}</summary>
            <p className="task-help">
              {zh
                ? '语音会发送给以下服务。确认目标后才会执行。'
                : 'Audio goes to this provider. Confirm each goal before it runs.'}{' '}
              <code>{provider === 'openai' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY'}</code>
            </p>
            <div className="task-controls">
              <Select
                label={zh ? '语音服务' : 'Voice provider'}
                value={provider}
                onChange={(value) => setProvider(value as LiveProvider)}
                options={[
                  { label: 'OpenAI', value: 'openai' },
                  { label: 'Gemini', value: 'gemini' }
                ]}
              />
              <Button variant="outline" disabled={missing} onClick={() => void connect(provider)}>
                <Mic />
                {zh ? '开启麦克风' : 'Turn on microphone'}
              </Button>
            </div>
          </details>
        )
      )}
      {state === 'failed' && (
        <div role="alert" className="err">
          {zh
            ? '语音连接已断开。请检查麦克风权限、网络和服务密钥。'
            : 'Voice disconnected. Check microphone access, network and provider key.'}
        </div>
      )}
    </div>
  )
}
