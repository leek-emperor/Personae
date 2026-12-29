import { useEffect, useState } from 'react'
import { Mic, MicOff } from 'lucide-react'
import type { IdentityState } from '../../preload/types'
import type { TaskAvailability, TaskInput } from '../../shared/tasks'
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

function taskHint(code: string, zh: boolean): string {
  switch (code) {
    case 'MODEL_CONFIG_REQUIRED':
    case 'INVALID_MODEL_URL':
    case 'MODEL_HTTP_401':
    case 'MODEL_HTTP_403':
      return zh
        ? '请检查模型地址和密钥，设置后重启应用。'
        : 'Check your model endpoint and key, then restart the app.'
    case 'MODEL_HTTP_429':
      return zh
        ? '模型服务限流，请检查额度或稍后再试。'
        : 'Model rate limit reached. Check your quota or try later.'
    case 'AGENT_DISABLED':
    case 'UNKNOWN_IDENTITY':
      return zh
        ? '请在工作台检查这个身份的 Agent 权限。'
        : 'Check Agent access for this identity in Workspace.'
    case 'SESSION_BUSY':
    case 'TASK_IN_PROGRESS':
      return zh
        ? '此身份正在使用中，请等待当前任务结束。'
        : 'This identity is busy. Wait for the current task to finish.'
    case 'SESSION_INTERRUPTED':
    case 'SESSION_PAUSED':
      return zh
        ? '会话已暂停或由人工接管，请先核对页面并恢复控制。'
        : 'Session paused or taken over. Check the page and restore control first.'
    case 'ORIGIN_CHANGED':
    case 'INVALID_TASK_SCOPE':
    case 'TARGET_NOT_FOUND':
    case 'TARGET_CLOSED':
      return zh
        ? '原标签页或站点已变更，请重新选择。'
        : 'The tab or site changed. Select the intended tab again.'
    case 'PAGE_LOADING':
    case 'DOCUMENT_CHANGED':
      return zh
        ? '网页正在变化，请等加载完成后核对内容。'
        : 'Wait for the page to load and review its contents.'
    case 'DIALOG_OPEN':
    case 'USER_INPUT_REQUIRED':
      return zh
        ? '请在原标签页手动处理弹窗或输入。'
        : 'Handle the prompt or input directly in the original tab.'
    case 'APPROVAL_REQUIRED':
      return zh ? '已拒绝这批操作。' : 'This batch was declined.'
    case 'REPEATED_ACTION':
    case 'ACTION_OUTCOME_UNKNOWN':
      return zh
        ? '为避免重复操作，任务已停止。请先到原网页核对是否已提交。'
        : 'Stopped to avoid a duplicate. Check the original page before submitting again.'
    default:
      return zh
        ? '请核对页面上已执行的操作，再检查模型配置和网络连接。'
        : 'Review any actions already taken, then check the model settings and network.'
  }
}

function setupHint(ready: boolean, variables: string, zh: boolean): React.JSX.Element {
  if (ready)
    return (
      <span>
        {zh
          ? '本机已配置，启动时验证连接。'
          : 'Configured locally. Connection checked on first use.'}
      </span>
    )
  return (
    <span className="bad">
      {zh ? '请设置 ' : 'Set '}
      <code>{variables}</code>
      {zh ? ' 后重启应用。' : ' and restart the app.'}
    </span>
  )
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
  const [available, setAvailable] = useState<TaskAvailability | null>()
  const [model, setModel] = useState<TaskInput['model']>()
  const [provider, setProvider] = useState<LiveProvider>()
  useEffect(() => {
    let current = true
    window.api.task.availability().then(
      (value) => {
        if (current) setAvailable(value)
      },
      () => {
        if (current) setAvailable(null)
      }
    )
    return () => {
      current = false
    }
  }, [])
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

  if (!available)
    return (
      <div role="status" className={available === null ? 'err' : 'task-help'}>
        {available === null
          ? zh
            ? '无法读取模型配置，请重新打开任务面板。'
            : 'Could not read model settings. Reopen Browser tasks.'
          : zh
            ? '正在读取模型配置…'
            : 'Checking model settings…'}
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
      available={available}
      model={
        model ??
        (['gpt', 'deepseek', 'custom'] as const).find((name) => available.models[name]) ??
        'gpt'
      }
      setModel={setModel}
      provider={
        provider ?? (available.voice.gemini && !available.voice.openai ? 'gemini' : 'openai')
      }
      setProvider={setProvider}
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
  available: TaskAvailability
  model: TaskInput['model']
  setModel: (value: TaskInput['model']) => void
  provider: LiveProvider
  setProvider: (value: LiveProvider) => void
  all: ReturnType<typeof targets>
  tabs: ReturnType<typeof targets>
  tab?: Target
  select: (target: Target) => void
}

function TaskPanel({
  identities,
  available,
  model,
  setModel,
  provider,
  setProvider,
  zh,
  openWorkspace,
  all,
  tabs,
  tab,
  select
}: PanelProps): React.JSX.Element {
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
  const edited = draft.trim() !== goal
  const ready = available.models[model]
  const voiceReady = available.voice[provider]
  const locked = active || voice
  const phase = {
    observe: zh ? '读取页面' : 'Reading page',
    decision: zh ? '规划操作' : 'Planning',
    action: zh ? '执行操作' : 'Acting',
    recovery: zh ? '重新规划' : 'Replanning',
    wait: zh ? '等待页面变化' : 'Waiting for changes'
  }
  const status = {
    done:
      result?.verification === 'changed'
        ? zh
          ? '操作后页面文字已更新'
          : 'Page text updated after action'
        : zh
          ? '根据页面内容回答'
          : 'Answer from page text',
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
      {!locked && (
        <div className="task-help" role="status">
          {modelLabel} · {setupHint(ready, keys[model], zh)}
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
              disabled={missing || !draft.trim() || !edited || !!proposal}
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
            <Button
              disabled={missing || !ready || !draft.trim()}
              onClick={() => void start(draft.trim())}
            >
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
            {progress && progress.step > 0 && ' · ' + (zh ? '步骤 ' : 'Step ') + progress.step}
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
          <strong>
            {zh ? '允许在以下站点执行这批操作？' : 'Allow this batch on the following site?'}
          </strong>
          <bdi>{tab?.origin}</bdi>
          <ol>
            {approval.actions.map((action, i) => (
              <li key={i}>
                <bdi>
                  {zh
                    ? action
                        .replace(/^click /, '点击 ')
                        .replace(/^fill /, '填入 ')
                        .replace(/^scroll /, '滚动 ')
                    : action}
                </bdi>
              </li>
            ))}
          </ol>
          {edited && (
            <div className="task-help">
              {zh
                ? '目标已编辑，请先修改并继续，或还原目标再确认。'
                : 'The goal was edited. Update it or restore the original before approving.'}
            </div>
          )}
          <div className="task-controls">
            {[true, false].map((allow) => (
              <Button
                key={String(allow)}
                disabled={allow && (missing || edited)}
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
          {taskHint(error, zh)}
        </div>
      )}
      {result && (
        <div role="status" className="task-review">
          <strong>
            {status[result.state]} · {result.steps}
            {zh ? ' 步' : result.steps === 1 ? ' step' : ' steps'}
          </strong>
          {result.verification === 'changed' && (
            <div className="task-help">
              {zh
                ? '涉及提交或付款时，请另行核对业务结果。'
                : 'Verify any submission or payment separately.'}
            </div>
          )}
          <div>
            {result.state === 'done' ||
            (result.state === 'blocked' &&
              !/^[A-Z0-9_]+$|^(partial|stopped|unknown)$/.test(result.message))
              ? result.message
              : result.state === 'blocked'
                ? taskHint(result.message, zh)
                : zh
                  ? '再次尝试前，请先核对已执行的操作。'
                  : 'Review any actions already taken before trying again.'}
          </div>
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
                ? '语音会发送给所选服务。确认目标后才会执行。'
                : 'Audio goes to this provider. Confirm each goal before it runs.'}{' '}
              {setupHint(
                voiceReady,
                provider === 'openai' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY',
                zh
              )}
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
              <Button
                variant="outline"
                disabled={missing || !ready || !voiceReady}
                onClick={() => void connect(provider)}
              >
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
