import { MAX_TABS } from '../../../packages/personae-harness/src/tab-routing.mjs'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  ArrowUp,
  ArrowUpRight,
  Ban,
  Check,
  CheckCheck,
  CheckCircle2,
  Clock,
  Compass,
  Copy,
  CornerDownRight,
  ExternalLink,
  Eye,
  FileText,
  Globe,
  Hand,
  Layers,
  ListChecks,
  Loader2,
  MessageSquareMore,
  Mic,
  MicOff,
  MousePointerClick,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  Plus,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  TextCursorInput,
  Trash2,
  X,
  Zap
} from 'lucide-react'
import type { IdentityState } from '../../preload/types'
import type {
  ChatHistory,
  SessionTurn,
  Target,
  TraceStep,
  TaskAvailability,
  TaskInput
} from '../../shared/tasks'
import type { LiveProvider } from '../../../packages/personae-harness/src/live/index.mjs'
import {
  AgentStepItem,
  AgentSteps,
  AgentStepsContent,
  AgentStepsTrigger,
  TextShimmer
} from './components/ui/agent-steps'
import { Button } from './components/ui/button'
import { ApprovalModeDropdown, ContextTelemetryBadge } from './components/ui/context-telemetry'
import { Select } from './Select'
import { resolveTarget } from './chatHistory'
import { useBrowserTask } from './useBrowserTask'
import './assets/tasks.css'

export type TaskBadge = 'idle' | 'running' | 'attention'

type Props = {
  identities: IdentityState[]
  zh: boolean
  visible: boolean
  openWorkspace: () => void
  onStatus?: (badge: TaskBadge) => void
}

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
        ? '会话已暂停或由人工接管，请在网页中检查状态后点击下方继续。'
        : 'Session paused or taken over. Review the page and continue below.'
    case 'TAB_LIMIT':
      return zh
        ? '这个身份已打开 10 个标签页。请选择已有页面，或关闭一个标签页后重试。'
        : 'This identity has 10 tabs. Select an existing tab or close one and retry.'
    case 'AMBIGUOUS_TAB':
      return zh
        ? '有多个相同的网页，请选定一个标签页。'
        : 'Multiple tabs match. Select the intended tab.'
    case 'ORIGIN_CHANGED':
      return zh
        ? '页面已跳转到新的站点域名，请核对右侧页面内容后决定是否在新站点继续执行。'
        : 'The tab navigated to a new site origin. Review the page and continue if intended.'
    case 'INVALID_TASK_SCOPE':
    case 'TARGET_NOT_FOUND':
    case 'TARGET_CLOSED':
      return zh
        ? '原标签页或站点已变更，请新建对话或重新选择页面。'
        : 'The tab or site changed. Start a new chat or select the tab again.'
    case 'PAGE_LOADING':
    case 'DOCUMENT_CHANGED':
      return zh
        ? '网页正在变化，请等加载完成后核对内容。'
        : 'Wait for the page to load and review its contents.'
    case 'DIALOG_OPEN':
      return zh
        ? '网页弹出了原生对话框，请先在右侧网页中点击确认或关闭，完成后继续执行。'
        : 'A browser dialog is open on the page. Handle it in the webpage first, then continue.'
    case 'USER_INPUT_REQUIRED':
      return zh
        ? '密码框或文件选择受安全保护不会自动代填，请在右侧网页手动输入后点击继续。'
        : 'Password and file inputs are protected. Enter them manually on the page, then continue.'
    case 'APPROVAL_REQUIRED':
      return zh ? '已取消执行这批网页操作。' : 'This action batch was declined.'
    case 'REPEATED_ACTION':
    case 'ACTION_OUTCOME_UNKNOWN':
      return zh
        ? '为避免重复提交，任务已停止。请先核对网页上的实际状态。'
        : 'Stopped to avoid a duplicate action. Check the page state first.'
    case 'BRIDGE_UNAVAILABLE':
      return zh
        ? '与浏览器标签页的连接中断或页面加载超时，请确认页面已加载完成后重试。'
        : 'Browser bridge timed out while the page was loading. Check the tab and retry.'
    default:
      return zh
        ? '请核对页面上已执行的操作，再检查模型配置和网络连接。'
        : 'Review any actions already taken, then check model settings and network.'
  }
}

function isDeclinedTurn(turn: SessionTurn): boolean {
  if (turn.rawCode === 'APPROVAL_REQUIRED') return true
  return turn.state === 'blocked' && turn.trace.some((step) => step.status === 'rejected')
}

function needsTakeoverCard(turn: SessionTurn): boolean {
  if (turn.state !== 'blocked' || isDeclinedTurn(turn)) return false
  if (
    turn.rawCode &&
    ['INVALID_TASK_SCOPE', 'TARGET_NOT_FOUND', 'TARGET_CLOSED'].includes(turn.rawCode)
  ) {
    return false
  }
  return true
}

function turnStatusLabel(turn: SessionTurn, zh: boolean): string {
  switch (turn.state) {
    case 'done':
      return turn.verification === 'changed'
        ? zh
          ? '已操作并核验页面更新'
          : 'Page updated & verified'
        : zh
          ? '基于页面内容核对'
          : 'Verified from page text'
    case 'blocked':
      if (isDeclinedTurn(turn)) return zh ? '已取消执行' : 'Declined'
      return zh ? '等待人工协作' : 'Human action needed'
    case 'budget':
      return zh ? '已达步数上限' : 'Step limit reached'
    case 'cancelled':
      return zh ? '已取消' : 'Cancelled'
    case 'timeout':
      return zh ? '已超时' : 'Timed out'
  }
}

function turnBodyText(turn: SessionTurn, zh: boolean): string {
  if (
    turn.state === 'done' ||
    (turn.state === 'blocked' && !/^[A-Z0-9_]+$|^(partial|stopped|unknown)$/.test(turn.message))
  ) {
    return turn.message
  }
  if (turn.state === 'blocked') return taskHint(turn.message, zh)
  return zh
    ? '再次尝试前，请先核对网页上已执行的操作。'
    : 'Review any actions already taken on the page before retrying.'
}

function formatDuration(ms?: number): string {
  if (!ms || ms < 1) return ''
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

function roleLabel(role: string, zh: boolean): string {
  if (!zh) return role
  switch (role.toLowerCase()) {
    case 'button':
      return '按钮'
    case 'textbox':
    case 'searchbox':
      return '输入框'
    case 'link':
      return '链接'
    case 'checkbox':
      return '复选框'
    case 'radio':
      return '单选项'
    case 'combobox':
    case 'listbox':
      return '下拉框'
    case 'tab':
      return '标签项'
    default:
      return role
  }
}

type ParsedAction = {
  badge: string
  targetName: string
  valueText?: string
  meta?: string
}

function formatActionLine(raw: string, zh: boolean): ParsedAction {
  if (raw.startsWith('switch_tab '))
    return {
      badge: zh ? '切换标签页' : 'Switch tab',
      targetName: raw.slice(11)
    }
  const navMatch = raw.match(/^navigate\s+"(.*)"$/s)
  if (navMatch) {
    let urlText = navMatch[1]
    try {
      urlText = JSON.parse(`"${navMatch[1]}"`)
    } catch {
      /* keep raw */
    }
    return {
      badge: zh ? '跳转' : 'Open',
      targetName: urlText,
      meta: zh ? '网址导航' : 'Navigate URL'
    }
  }
  const structured = raw.match(
    /^(click|fill)\s+(@e\d+)\s+"([^"]*)"\s+"([^"]*)"(?:\s+→\s+"(.*)")?$/s
  )
  if (structured) {
    const [, kind, ref, role, label, value] = structured
    const cleanRole = roleLabel(role, zh)
    return {
      badge: kind === 'fill' ? (zh ? '填入' : 'Fill') : zh ? '点击' : 'Click',
      targetName: label || cleanRole || ref,
      valueText: value,
      meta: label ? `${cleanRole} · ${ref}` : ref
    }
  }
  if (raw.startsWith('scroll ')) {
    return {
      badge: zh ? '滚动' : 'Scroll',
      targetName: raw.slice(7)
    }
  }
  return { badge: zh ? '操作' : 'Act', targetName: raw }
}

function ActionParts({ parsed }: { parsed: ParsedAction }): React.JSX.Element {
  return (
    <div className="chat-action-content">
      <div className="chat-action-head">
        <span className="chat-action-target" title={parsed.targetName}>
          <bdi>{parsed.targetName}</bdi>
        </span>
        {parsed.meta && <span className="chat-action-meta">{parsed.meta}</span>}
      </div>
      {parsed.valueText !== undefined && (
        <div className="chat-action-val-row">
          <CornerDownRight size={12} className="chat-action-arrow" />
          <code className="chat-action-val">
            <bdi>{parsed.valueText}</bdi>
          </code>
        </div>
      )}
    </div>
  )
}

function stepVisuals(
  step: TraceStep,
  zh: boolean
): {
  icon: React.ReactNode
  label: string
  detailText?: string
} {
  const spinning = step.status === 'active'
  switch (step.kind) {
    case 'observe': {
      let detailText: string | undefined
      if (step.detail) {
        const parts = step.detail.split(' · ')
        if (parts.length === 2 && /^\d+$/.test(parts[1])) {
          detailText = zh
            ? `${parts[0]} · 识别 ${parts[1]} 个可交互控件`
            : `${parts[0]} · ${parts[1]} interactive controls`
        } else {
          detailText = step.detail
        }
      }
      return {
        icon: spinning ? <Loader2 className="animate-spin" /> : <Eye />,
        label: spinning
          ? zh
            ? '读取页面结构与可见内容…'
            : 'Reading page structure & text…'
          : zh
            ? '读取页面结构与可见内容'
            : 'Read page structure & text',
        detailText
      }
    }
    case 'decision':
      return {
        icon: spinning ? <Loader2 className="animate-spin" /> : <Sparkles />,
        label: spinning
          ? zh
            ? '分析页面上下文并规划下一步…'
            : 'Reasoning & planning next step…'
          : zh
            ? '分析页面上下文并生成决策'
            : 'Analyzed page & planned decision'
      }
    case 'compact':
      return {
        icon: <Layers />,
        label: zh
          ? '上下文达 200k 阈值，已完成缓存安全压缩'
          : 'Compacted context (Prompt-Cache-Safe)',
        detailText: step.detail
      }
    case 'approval': {
      const count = step.items?.length ?? 0
      const isNav = count === 1 && step.items?.[0]?.startsWith('navigate ')
      const autoMode = step.detail === 'auto_safe' || step.detail === 'always' ? step.detail : null
      const label =
        step.status === 'active'
          ? isNav
            ? zh
              ? '等待确认跳转目标网址…'
              : 'Waiting for navigation approval…'
            : zh
              ? `等待确认 ${count} 项网页操作…`
              : `Waiting for approval (${count})…`
          : step.status === 'rejected'
            ? zh
              ? '已拒绝执行网页操作'
              : 'Declined page actions'
            : autoMode === 'auto_safe'
              ? zh
                ? `已替你自动批准 ${count} 项常规操作`
                : `Auto-approved ${count} safe actions`
              : autoMode === 'always'
                ? zh
                  ? `已自动允许执行 ${count} 项网页操作`
                  : `Auto-allowed ${count} page actions`
                : isNav
                  ? zh
                    ? '已允许跳转到目标网址'
                    : 'Approved URL navigation'
                  : zh
                    ? `已确认允许执行 ${count} 项网页操作`
                    : `Approved ${count} page actions`
      return {
        icon:
          step.status === 'active' || step.status === 'rejected' ? (
            <ShieldAlert />
          ) : autoMode === 'always' ? (
            <Zap />
          ) : (
            <ShieldCheck />
          ),
        label
      }
    }
    case 'question':
      return {
        icon: <MessageSquareMore />,
        label:
          step.status === 'active'
            ? zh
              ? '等待你的确认或补充说明…'
              : 'Waiting for your confirmation or input…'
            : step.status === 'rejected'
              ? zh
                ? '已取消人工确认'
                : 'Clarification cancelled'
              : zh
                ? '已收到你的人工确认并继续'
                : 'Received your input & resumed',
        detailText: step.detail
      }
    case 'action': {
      if (step.detail?.startsWith('switch_tab ') || step.detail?.startsWith('create_tab ')) {
        const switching = step.detail.startsWith('switch_tab ')
        return {
          icon: <Compass />,
          label: switching
            ? zh
              ? '切换标签页'
              : 'Switch tab'
            : zh
              ? '新建标签页'
              : 'Open new tab',
          detailText: step.detail.slice(11)
        }
      }
      const isNavAction = step.detail?.startsWith('navigate ')
      return {
        icon: spinning ? (
          <Loader2 className="animate-spin" />
        ) : isNavAction ? (
          <Compass />
        ) : (
          <MousePointerClick />
        ),
        label: spinning
          ? isNavAction
            ? zh
              ? '正在跳转到目标页面…'
              : 'Navigating to target URL…'
            : zh
              ? '正在当前标签页执行操作…'
              : 'Executing actions on tab…'
          : isNavAction
            ? zh
              ? '已跳转到目标页面'
              : 'Navigated to target URL'
            : zh
              ? '已在当前标签页执行操作'
              : 'Executed actions on tab',
        detailText: step.detail
      }
    }
    case 'worker':
      return {
        icon: spinning ? <Loader2 className="animate-spin" /> : <Clock />,
        label: zh ? '子 Agent' : 'Subagent',
        detailText: step.detail
      }
    case 'wait':
      if (step.detail)
        return {
          icon: <Clock />,
          label: zh ? '子任务管理' : 'Manage subagents',
          detailText: step.detail
        }
      return {
        icon: spinning ? <Loader2 className="animate-spin" /> : <Clock />,
        label: spinning
          ? zh
            ? '等待页面异步响应与更新…'
            : 'Waiting for page response…'
          : zh
            ? '等待页面响应完成'
            : 'Waited for page update'
      }
    case 'recovery':
      return {
        icon: <RotateCcw />,
        label: zh ? '检测到页面状态变化，重新观察规划' : 'Page changed, re-observing & replanning',
        detailText: step.detail
      }
    case 'update':
      return {
        icon: <CornerDownRight />,
        label: zh ? '已接收新指令并更新执行目标' : 'Updated goal with new instruction',
        detailText: step.detail
      }
    case 'verify':
      return {
        icon: <CheckCheck />,
        label:
          step.detail === 'changed'
            ? zh
              ? '核验页面变更证据并生成回答'
              : 'Verified page change & composed answer'
            : zh
              ? '核对页面原文证据并生成回答'
              : 'Verified page text evidence & composed answer'
      }
  }
}

const FormattedReply = memo(function FormattedReply({ text, zh }: { text: string; zh: boolean }) {
  return (
    <div className="chat-prose">
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          a: ({ href, children }) =>
            href && /^https?:\/\//i.test(href) && URL.canParse(href) ? (
              <a href={href} title={href} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
          // Remote images must not issue requests from the privileged dashboard.
          img: ({ alt }) => <span>{alt}</span>,
          table: ({ children }) => (
            <div className="chat-table-scroll">
              <table>{children}</table>
            </div>
          ),
          pre: ({ node, children }) => {
            const code = node?.children[0]
            const body = code?.type === 'element' ? code.children[0] : null
            const language =
              code?.type === 'element'
                ? String(code.properties.className ?? '').match(/language-([^, ]+)/)?.[1]
                : undefined
            return (
              <div className="chat-code-block">
                <div className="chat-code-head">
                  <span>{language ?? (zh ? '代码' : 'Code')}</span>
                  {body?.type === 'text' && (
                    <CopyReplyButton text={body.value.replace(/\n$/, '')} zh={zh} code />
                  )}
                </div>
                <pre>{children}</pre>
              </div>
            )
          }
        }}
      >
        {text}
      </Markdown>
    </div>
  )
})

function CompletedStepTrace({ turn, zh }: { turn: SessionTurn; zh: boolean }): React.JSX.Element {
  const steps = turn.trace
  const count = steps.length || Math.max(1, turn.steps)
  const durationLabel = formatDuration(turn.elapsedMs)
  const declined = isDeclinedTurn(turn)
  const icon =
    turn.state === 'done' ? (
      <CheckCircle2 className="size-3.5 text-[var(--ok)]" />
    ) : turn.state === 'cancelled' || declined ? (
      <Ban className="size-3.5 text-muted-foreground" />
    ) : (
      <AlertCircle className="size-3.5 text-[var(--warn)]" />
    )

  const summaryText =
    turn.state === 'done'
      ? zh
        ? `已完成 ${count} 个步骤`
        : `Completed ${count} ${count === 1 ? 'step' : 'steps'}`
      : zh
        ? `已执行 ${count} 个步骤 · ${turnStatusLabel(turn, zh)}`
        : `${count} ${count === 1 ? 'step' : 'steps'} · ${turnStatusLabel(turn, zh)}`

  return (
    <AgentSteps defaultOpen={false}>
      <AgentStepsTrigger icon={icon} badge={durationLabel}>
        {summaryText}
      </AgentStepsTrigger>
      <AgentStepsContent>
        {steps.map((step, idx) => {
          const { icon: stepIcon, label, detailText } = stepVisuals(step, zh)
          return (
            <AgentStepItem
              key={step.id}
              icon={stepIcon}
              label={label}
              meta={formatDuration(step.durationMs)}
              detail={detailText ? <bdi>{detailText}</bdi> : undefined}
              status={step.status}
              isLast={idx === steps.length - 1}
            >
              {step.items && step.items.length > 0 && (
                <div className="chat-step-actions">
                  {step.items.map((raw, i) => {
                    const parsed = formatActionLine(raw, zh)
                    return (
                      <div key={i} className="chat-step-action-pill">
                        <span className="tag">{parsed.badge}</span>
                        <ActionParts parsed={parsed} />
                      </div>
                    )
                  })}
                </div>
              )}
            </AgentStepItem>
          )
        })}
      </AgentStepsContent>
    </AgentSteps>
  )
}

function LiveStepTrace({
  steps,
  startedAt,
  paused,
  hasHitlPending,
  zh
}: {
  steps: TraceStep[]
  startedAt: number
  paused: boolean
  hasHitlPending: boolean
  zh: boolean
}): React.JSX.Element {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!startedAt || paused) return
    const id = window.setInterval(() => setNow(Date.now()), 120)
    return () => window.clearInterval(id)
  }, [startedAt, paused])

  const elapsed = startedAt ? Math.max(100, now - startedAt) : 0
  const latest = steps.at(-1)
  const headline = paused
    ? zh
      ? '任务已暂停，点击可展开已执行步骤'
      : 'Task paused · click to inspect steps'
    : latest
      ? stepVisuals(latest, zh).label
      : zh
        ? '正在连接当前标签页…'
        : 'Connecting to active tab…'

  const triggerIcon = paused ? (
    <Pause className="size-3.5 text-[var(--warn)]" />
  ) : hasHitlPending ? (
    <ShieldAlert className="size-3.5 text-[var(--warn)]" />
  ) : (
    <Loader2 className="size-3.5 animate-spin text-primary" />
  )

  return (
    <AgentSteps defaultOpen={false}>
      <AgentStepsTrigger icon={triggerIcon} badge={formatDuration(elapsed)} swapIconOnHover={false}>
        {paused || hasHitlPending ? <span>{headline}</span> : <TextShimmer>{headline}</TextShimmer>}
      </AgentStepsTrigger>
      {steps.length > 0 && (
        <AgentStepsContent>
          {steps.map((step, idx) => {
            const { icon: stepIcon, label, detailText } = stepVisuals(step, zh)
            const stepElapsed =
              step.status === 'active'
                ? formatDuration(Math.max(50, now - step.startedAt))
                : formatDuration(step.durationMs)
            return (
              <AgentStepItem
                key={step.id}
                icon={stepIcon}
                label={label}
                meta={stepElapsed}
                detail={detailText ? <bdi>{detailText}</bdi> : undefined}
                status={step.status}
                isLast={idx === steps.length - 1}
              >
                {step.items && step.items.length > 0 && (
                  <div className="chat-step-actions">
                    {step.items.map((raw, i) => {
                      const parsed = formatActionLine(raw, zh)
                      return (
                        <div key={i} className="chat-step-action-pill">
                          <span className="tag">{parsed.badge}</span>
                          <ActionParts parsed={parsed} />
                        </div>
                      )
                    })}
                  </div>
                )}
              </AgentStepItem>
            )
          })}
        </AgentStepsContent>
      )}
    </AgentSteps>
  )
}

function QuestionHitlCard({
  promptText,
  disabled,
  zh,
  onSubmit,
  onCancel
}: {
  promptText: string
  disabled: boolean
  zh: boolean
  onSubmit: (answer: string) => void
  onCancel: () => void
}): React.JSX.Element {
  const [input, setInput] = useState('')
  const defaultConfirm = zh ? '已确认，请继续执行' : 'Confirmed, please proceed.'

  function submit(): void {
    if (disabled) return
    onSubmit(input.trim() || defaultConfirm)
  }

  return (
    <div className="chat-approval-card chat-hitl-question">
      <div className="chat-approval-head">
        <div className="chat-approval-title is-question">
          <MessageSquareMore size={15} />
          <strong>{zh ? '需要你的确认或补充信息' : 'Confirmation or input needed'}</strong>
        </div>
        <span className="chat-approval-origin">{zh ? '人工确认 · HITL' : 'Human-in-the-Loop'}</span>
      </div>
      <div className="chat-hitl-body">
        <FormattedReply zh={zh} text={promptText} />
      </div>
      <div className="chat-hitl-input-row">
        <input
          type="text"
          value={input}
          maxLength={800}
          placeholder={
            zh
              ? '可直接输入补充说明，或留空点击下方「确认并继续」…'
              : 'Type an optional answer or click Confirm below…'
          }
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              submit()
            }
          }}
        />
      </div>
      <div className="chat-approval-actions">
        <Button size="sm" disabled={disabled} onClick={submit}>
          <Check />
          {input.trim()
            ? zh
              ? '发送回复并继续'
              : 'Reply & continue'
            : zh
              ? '确认并继续'
              : 'Confirm & continue'}
        </Button>
        <Button size="sm" variant="outline" onClick={onCancel}>
          {zh ? '取消' : 'Cancel'}
        </Button>
      </div>
    </div>
  )
}

function TakeoverHitlCard({
  turn,
  body,
  webOpen,
  canContinue,
  zh,
  onOpenWeb,
  onContinue
}: {
  turn: SessionTurn
  body: string
  webOpen: boolean
  canContinue: boolean
  zh: boolean
  onOpenWeb: () => void
  onContinue: () => void
}): React.JSX.Element {
  const title =
    turn.rawCode === 'USER_INPUT_REQUIRED'
      ? zh
        ? '请在网页中手动填写受保护字段'
        : 'Enter protected input on the webpage'
      : turn.rawCode === 'DIALOG_OPEN'
        ? zh
          ? '请先在网页中处理浏览器弹窗'
          : 'Handle the browser dialog on the webpage'
        : turn.rawCode === 'ORIGIN_CHANGED'
          ? zh
            ? '页面已跳转至新站点，确认后可继续'
            : 'Navigated to a new site · confirm to continue'
          : zh
            ? '需要人工协作确认后继续'
            : 'Human assistance required to continue'

  return (
    <div className="chat-approval-card chat-hitl-takeover">
      <div className="chat-approval-head">
        <div className="chat-approval-title">
          <Hand size={15} />
          <strong>{title}</strong>
        </div>
        <span className="chat-approval-origin">{zh ? '人工接管 · HITL' : 'Manual Handoff'}</span>
      </div>
      <div className="chat-hitl-body">
        <FormattedReply zh={zh} text={body} />
      </div>
      <div className="chat-approval-actions">
        {!webOpen && (
          <Button size="sm" variant="outline" onClick={onOpenWeb}>
            <PanelRightOpen />
            {zh ? '在右侧打开网页处理' : 'Open webpage sidebar'}
          </Button>
        )}
        <Button size="sm" disabled={!canContinue} onClick={onContinue}>
          <Check />
          {zh ? '我已处理，继续执行' : 'Done, continue task'}
        </Button>
      </div>
    </div>
  )
}

function CopyReplyButton({
  text,
  zh,
  code
}: {
  text: string
  zh: boolean
  code?: boolean
}): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  const label = code ? (zh ? '复制代码' : 'Copy code') : zh ? '复制回答' : 'Copy reply'

  return (
    <button
      type="button"
      className="quiet chat-copy-btn"
      title={copied ? (zh ? '已复制' : 'Copied') : label}
      aria-label={label}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true)
          window.setTimeout(() => setCopied(false), 1600)
        })
      }}
    >
      {copied ? <Check size={13} className="ok-txt" /> : <Copy size={13} />}
      <span>{copied ? (zh ? '已复制' : 'Copied') : zh ? '复制' : 'Copy'}</span>
    </button>
  )
}

type OpenTarget = Target & { label: string; shortLabel: string; active: boolean }

function targets(identities: IdentityState[]): OpenTarget[] {
  return identities
    .filter((i) => i.isOpen)
    .flatMap((i) =>
      i.tabs.flatMap((tab) => {
        if (tab.suspended || !/^https?:\/\//i.test(tab.url) || !URL.canParse(tab.url)) return []
        const url = new URL(tab.url)
        const origin = url.origin
        const shortTitle = (tab.title || url.host).trim()
        return [
          {
            identity: i.id,
            identityName: i.name,
            target: tab.tabId,
            origin,
            tabTitle: shortTitle,
            active: tab.active,
            shortLabel: shortTitle.length > 26 ? shortTitle.slice(0, 26) + '…' : shortTitle,
            label: (tab.title ? tab.title + ' · ' : '') + origin
          }
        ]
      })
    )
}

export function Tasks({
  identities,
  zh,
  visible,
  openWorkspace,
  onStatus
}: Props): React.JSX.Element {
  const [history, setHistory] = useState<ChatHistory | null>()
  const [available, setAvailable] = useState<TaskAvailability | null>()
  useEffect(() => {
    let current = true
    Promise.all([
      window.api.task.availability(),
      window.api.task.readHistory().catch(() => null)
    ]).then(
      ([value, saved]) => {
        if (current) {
          setHistory(saved)
          setAvailable(value)
        }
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

  useEffect(() => {
    if (!visible || !all.length || !available) {
      void window.api.task.dock(null).catch(() => {})
    }
  }, [visible, all.length, available])

  useEffect(() => {
    if (!all.length || !available) onStatus?.('idle')
  }, [all.length, available, onStatus])

  if (!available)
    return (
      <div className="task-empty-wrap">
        <div role="status" className={available === null ? 'err' : 'task-help'}>
          {available === null
            ? zh
              ? '无法读取模型配置，请重新打开任务面板。'
              : 'Could not read model settings. Reopen Browser tasks.'
            : zh
              ? '正在读取模型配置…'
              : 'Checking model settings…'}
        </div>
      </div>
    )

  const defaultModel =
    (['gpt', 'deepseek', 'custom'] as const).find((name) => available.models[name]) ?? 'gpt'

  return (
    <ChatTasksWorkspace
      identities={identities}
      history={history}
      available={available}
      defaultModel={defaultModel}
      all={all}
      zh={zh}
      visible={visible}
      openWorkspace={openWorkspace}
      onStatus={onStatus}
    />
  )
}

// Mount once per visible conversation. Closing a tab while chatting must not reopen it.
function TaskBinding({
  bound,
  claimed,
  missing,
  bind,
  zh,
  openWorkspace
}: {
  bound?: Target
  claimed: string[]
  missing: boolean
  bind: (target: Target) => void
  zh: boolean
  openWorkspace: () => void
}): React.JSX.Element | null {
  const [entry] = useState(bound)
  const [reserved] = useState(claimed)
  const request = useRef<Promise<Target | null> | null>(null)
  const [opening, setOpening] = useState(true)
  const [failed, setFailed] = useState('')
  useEffect(() => {
    if (bound !== entry) return
    let current = true
    // StrictMode may replay the effect after the first request has already opened the identity.
    request.current ??= window.api.task.prepareTarget(entry, reserved)
    request.current.then(
      (next) => {
        if (!current) return
        setOpening(false)
        if (next) bind(next)
      },
      (error) => {
        if (!current) return
        setOpening(false)
        setFailed(String(error).includes('TAB_LIMIT') ? 'TAB_LIMIT' : 'OPEN_FAILED')
      }
    )
    return () => {
      current = false
    }
  }, [entry, bound, bind, reserved])

  if (!missing) return null
  if (opening && bound === entry)
    return (
      <div className="chat-banner" role="status">
        <Loader2 size={15} className="animate-spin" />
        {zh ? '正在打开浏览器身份…' : 'Opening browser identity…'}
      </div>
    )
  return (
    <div className="chat-banner warn" role="alert">
      <span>
        {failed === 'TAB_LIMIT'
          ? taskHint(failed, zh)
          : failed
            ? zh
              ? '浏览器身份打开失败，请在工作台检查。'
              : 'Could not open the browser identity. Check the workspace.'
            : zh
              ? '未找到匹配的网页，请选择身份和标签页。'
              : 'No matching page found. Select an identity and tab.'}
      </span>
      <Button variant="outline" size="sm" onClick={openWorkspace}>
        {zh ? '前往工作台' : 'Go to workspace'}
      </Button>
    </div>
  )
}

type WorkspaceProps = Props & {
  history: ChatHistory | undefined | null
  available: TaskAvailability
  defaultModel: TaskInput['model']
  all: OpenTarget[]
}

function ChatTasksWorkspace({
  history,
  identities,
  available,
  defaultModel,
  all,
  openWorkspace,
  zh,
  visible,
  onStatus
}: WorkspaceProps): React.JSX.Element {
  const fallbackTarget = all.find((t) => t.identity === all[0]?.identity && t.active) ?? all[0]
  const {
    historyError,
    sessions,
    session,
    runningSessionId,
    selectSession,
    createSession,
    changeSession,
    bindTarget,
    bindModel,
    approvalMode,
    setApprovalMode,
    usage,
    draft,
    setDraft,
    goal,
    paused,
    progress,
    liveSteps,
    startedAt,
    approval,
    question,
    error,
    active,
    start,
    control,
    approve,
    reply,
    voice,
    state: voiceState,
    stop: stopVoice,
    connect: connectVoice,
    proposal
  } = useBrowserTask(all, fallbackTarget, defaultModel, history)

  const [showArchived, setShowArchived] = useState(false)
  const archivedCount = sessions.filter((item) => item.archived).length
  const inArchive = showArchived && archivedCount > 0
  const listed = sessions.filter((item) => Boolean(item.archived) === inArchive)
  const archiveLabel = inArchive
    ? zh
      ? '恢复对话'
      : 'Restore chat'
    : zh
      ? '归档对话'
      : 'Archive chat'
  function restore(id: string): void {
    changeSession(id, 'restore')
    setShowArchived(false)
  }

  const [listOpen, setListOpen] = useState(true)
  const [webOpen, setWebOpen] = useState(false)
  const [webWidth, setWebWidth] = useState(460)
  const [showVoiceMenu, setShowVoiceMenu] = useState(false)
  const [provider, setProvider] = useState<LiveProvider>(() =>
    available.voice.gemini && !available.voice.openai ? 'gemini' : 'openai'
  )

  const streamRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const webSlotRef = useRef<HTMLDivElement | null>(null)
  const attachOnceRef = useRef(false)

  const hasHitlSignal = Boolean(approval || question || proposal)
  const badge: TaskBadge = hasHitlSignal ? 'attention' : active || voice ? 'running' : 'idle'
  useEffect(() => {
    onStatus?.(badge)
  }, [badge, onStatus])

  const isCurrentRunning = session.id === runningSessionId
  const activeTab = resolveTarget(session.target, all, fallbackTarget)
  const preferredTarget = activeTab ?? session.target
  const currentIdentityId = activeTab?.identity ?? preferredTarget?.identity ?? ''
  const identityTabs = all.filter((item) => item.identity === currentIdentityId)
  const tabCount = identities.find((i) => i.id === currentIdentityId)?.tabs.length ?? 0
  const tabOptions = identityTabs.map((item) => ({
    value: item.target,
    label:
      identityTabs.filter((t) => t.shortLabel === item.shortLabel).length > 1
        ? item.shortLabel + ' · ' + item.target
        : item.shortLabel
  }))
  if (currentIdentityId && tabCount < MAX_TABS)
    tabOptions.push({
      value: 'new',
      label: (zh ? '＋ 新建标签页' : '＋ New tab') + ' · ' + tabCount + '/' + MAX_TABS
    })
  const model = session.model ?? defaultModel
  const ready = available.models[model]
  const voiceReady = available.voice[provider]
  const missingTab = !activeTab

  // Auto-resize composer textarea smoothly
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(160, Math.max(44, el.scrollHeight))}px`
  }, [draft, session.id])

  // Auto-scroll chat stream when turns, running state, or HITL cards update
  useEffect(() => {
    const el = streamRef.current
    if (!el) return
    const raf = requestAnimationFrame(() => {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    })
    const late = window.setTimeout(() => {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    }, 180)
    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(late)
    }
  }, [
    session.id,
    session.turns.length,
    isCurrentRunning,
    approval?.id,
    question?.id,
    proposal?.goal,
    progress
  ])

  // Sync native IdentityHost bounds into the right-hand web drawer
  const syncDock = useCallback(() => {
    const el = webSlotRef.current
    const targetIdentity = activeTab?.identity
    const targetTab = activeTab?.target
    if (!visible || !webOpen || !el || !targetIdentity) {
      void window.api.task.dock(null).catch(() => {})
      return
    }
    const r = el.getBoundingClientRect()
    if (r.width < 160 || r.height < 160) {
      void window.api.task.dock(null).catch(() => {})
      return
    }
    const shouldAttach = attachOnceRef.current
    attachOnceRef.current = false
    void window.api.task
      .dock({
        identity: targetIdentity,
        target: targetTab,
        bounds: {
          x: Math.round(r.left),
          y: Math.round(r.top),
          width: Math.round(r.width),
          height: Math.round(r.height)
        },
        attach: shouldAttach
      })
      .catch(() => {})
  }, [visible, webOpen, activeTab?.identity, activeTab?.target])

  useEffect(() => {
    syncDock()
    if (!visible || !webOpen || !webSlotRef.current) return
    const observer = new ResizeObserver(() => syncDock())
    observer.observe(webSlotRef.current)
    window.addEventListener('resize', syncDock)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', syncDock)
    }
  }, [syncDock, visible, webOpen])

  function handleSend(): void {
    const text = draft.trim()
    if (!text) return
    if (isCurrentRunning) {
      if (question) {
        setDraft('')
        reply(question.id, text)
        return
      }
      control('update', text)
      return
    }
    if (!active && activeTab && ready) {
      void start(text, activeTab)
    }
  }

  function openWebDrawer(): void {
    attachOnceRef.current = true
    if (window.innerWidth < 1320 && listOpen) {
      setListOpen(false)
    }
    setWebOpen(true)
  }

  function toggleWebDrawer(): void {
    setWebOpen((prev) => {
      const next = !prev
      if (next) {
        attachOnceRef.current = true
        if (window.innerWidth < 1320 && listOpen) {
          setListOpen(false)
        }
      }
      return next
    })
  }

  function startResize(e: React.PointerEvent<HTMLDivElement>): void {
    e.preventDefault()
    const handle = e.currentTarget
    handle.setPointerCapture(e.pointerId)
    const startX = e.clientX
    const startW = webWidth
    const onMove = (ev: PointerEvent): void => {
      const maxW = Math.max(360, Math.floor(window.innerWidth * 0.6))
      const next = Math.min(maxW, Math.max(320, startW + (startX - ev.clientX)))
      setWebWidth(next)
    }
    const onUp = (ev: PointerEvent): void => {
      if (handle.hasPointerCapture(ev.pointerId)) handle.releasePointerCapture(ev.pointerId)
      handle.removeEventListener('pointermove', onMove)
      handle.removeEventListener('pointerup', onUp)
      handle.removeEventListener('pointercancel', onUp)
    }
    handle.addEventListener('pointermove', onMove)
    handle.addEventListener('pointerup', onUp)
    handle.addEventListener('pointercancel', onUp)
  }

  const quickStarters = zh
    ? [
        {
          icon: <FileText size={15} />,
          title: '提炼页面摘要',
          prompt: '总结当前页面的核心内容，不要点击任何按钮'
        },
        {
          icon: <ListChecks size={15} />,
          title: '结构化提取数据',
          prompt: '提取页面上的关键条目、编号、金额和状态'
        },
        {
          icon: <TextCursorInput size={15} />,
          title: '受控填写表单',
          prompt: '查看页面上的表单字段，帮我规划填写并在提交前让我确认'
        }
      ]
    : [
        {
          icon: <FileText size={15} />,
          title: 'Summarize page',
          prompt: 'Summarize the main content of this page without clicking anything'
        },
        {
          icon: <ListChecks size={15} />,
          title: 'Extract key records',
          prompt: 'Extract key items, IDs, amounts and statuses from this page'
        },
        {
          icon: <TextCursorInput size={15} />,
          title: 'Assist with form',
          prompt: 'Inspect the form fields on this page and ask before filling or submitting'
        }
      ]

  const identityName =
    identities.find((i) => i.id === (activeTab?.identity ?? preferredTarget?.identity))?.name ??
    preferredTarget?.identityName ??
    ''

  const modelLabel =
    model === 'deepseek' ? 'DeepSeek' : model === 'gpt' ? 'GPT' : zh ? '自定义' : 'Custom'

  const isPureNavApproval =
    Boolean(approval) &&
    approval?.actions.length === 1 &&
    approval.actions[0].startsWith('navigate ')

  return (
    <div className="chat-workspace">
      {listOpen && (
        <aside className="chat-sidebar" aria-label={zh ? '对话列表' : 'Conversations'}>
          <div className="chat-sidebar-top">
            <Button
              variant="outline"
              className="chat-new-btn"
              onClick={() => {
                setShowArchived(false)
                createSession(activeTab ?? fallbackTarget)
              }}
            >
              <Plus />
              {zh ? '新建对话' : 'New chat'}
            </Button>
          </div>
          <div className="chat-sidebar-label">
            <span>
              {inArchive ? (zh ? '已归档' : 'Archived') : zh ? '对话记录' : 'Conversations'}
            </span>
            {archivedCount > 0 && (
              <Button size="xs" variant="ghost" onClick={() => setShowArchived(!inArchive)}>
                {inArchive ? <RotateCcw /> : <Archive />}
                {inArchive
                  ? zh
                    ? '返回列表'
                    : 'Back'
                  : (zh ? '归档' : 'Archived') + ' · ' + archivedCount}
              </Button>
            )}
          </div>
          {inArchive && (
            <p className="chat-archive-hint">
              {zh ? '点击对话可恢复并继续。' : 'Select a chat to restore and continue.'}
            </p>
          )}
          <div className="chat-session-list" role="list">
            {listed.map((item) => {
              const selected = item.id === session.id
              const itemRunning = item.id === runningSessionId
              const itemAttention = itemRunning && hasHitlSignal
              const subIdentity =
                identities.find((i) => i.id === item.target?.identity)?.name ??
                item.target?.identityName ??
                (zh ? '未绑定' : 'Unbound')
              const liveTabForItem =
                item.target &&
                all.find(
                  (t) => t.identity === item.target?.identity && t.target === item.target?.target
                )
              const subPage =
                liveTabForItem?.tabTitle ?? item.target?.tabTitle ?? item.target?.origin ?? ''
              return (
                <div
                  key={item.id}
                  role="listitem"
                  className={'chat-session-card' + (selected ? ' active' : '')}
                  onClick={() => (inArchive ? restore(item.id) : selectSession(item.id))}
                >
                  <div className="chat-session-head">
                    <span className="chat-session-title">
                      {item.title || (zh ? '新对话' : 'New chat')}
                    </span>
                    {itemAttention ? (
                      <i
                        className="signal waiting_user chat-pulse-dot"
                        title={zh ? '等待确认' : 'Needs review'}
                      />
                    ) : itemRunning ? (
                      <i className="signal chat-pulse-dot" title={zh ? '执行中' : 'Running'} />
                    ) : (
                      <div className="chat-session-actions">
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          title={archiveLabel}
                          aria-label={archiveLabel}
                          onClick={(ev) => {
                            ev.stopPropagation()
                            if (inArchive) restore(item.id)
                            else changeSession(item.id, 'archive')
                          }}
                        >
                          {inArchive ? <ArchiveRestore /> : <Archive />}
                        </Button>
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          className="chat-session-del"
                          aria-label={zh ? '删除对话' : 'Delete chat'}
                          title={zh ? '删除对话' : 'Delete chat'}
                          onClick={(ev) => {
                            ev.stopPropagation()
                            const name = item.title || (zh ? '新对话' : 'New chat')
                            if (
                              !window.confirm(
                                zh
                                  ? `永久删除「${name}」及其本地工具结果？此操作无法撤销。`
                                  : `Permanently delete “${name}” and its local tool results? This cannot be undone.`
                              )
                            )
                              return
                            if (inArchive && archivedCount === 1) setShowArchived(false)
                            changeSession(item.id, 'delete')
                          }}
                        >
                          <Trash2 size={13} />
                        </Button>
                      </div>
                    )}
                  </div>
                  <div className="chat-session-sub">
                    <span>
                      {subIdentity}
                      {subPage ? ' · ' + subPage : ''}
                    </span>
                    {item.turns.length > 0 && (
                      <small>
                        {item.turns.length}
                        {zh ? ' 轮' : item.turns.length === 1 ? ' turn' : ' turns'}
                      </small>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </aside>
      )}

      <div className="chat-main">
        <header className="chat-header">
          <div className="chat-header-left">
            <button
              type="button"
              className="quiet chat-icon-btn"
              title={
                listOpen
                  ? zh
                    ? '收起对话列表'
                    : 'Hide chat list'
                  : zh
                    ? '展开对话列表'
                    : 'Show chat list'
              }
              aria-label={zh ? '切换对话列表' : 'Toggle chat list'}
              onClick={() => setListOpen((v) => !v)}
            >
              {listOpen ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
            </button>
            {!listOpen && (
              <button
                type="button"
                className="quiet chat-icon-btn"
                title={zh ? '新建对话' : 'New chat'}
                aria-label={zh ? '新建对话' : 'New chat'}
                onClick={() => {
                  setShowArchived(false)
                  createSession(activeTab ?? fallbackTarget)
                }}
              >
                <Plus size={16} />
              </button>
            )}

            {isCurrentRunning ? (
              <div
                className="chat-bound-pill"
                title={zh ? '任务正在使用的标签页' : 'Tab currently used by the task'}
              >
                <i className="signal chat-pulse-dot" />
                <span className="muted">{identityName}</span>
                <span className="sep">/</span>
                <strong>{activeTab?.shortLabel ?? preferredTarget?.tabTitle}</strong>
              </div>
            ) : (
              <div className="chat-pickers">
                <Select
                  label={zh ? '浏览器身份' : 'Identity'}
                  value={currentIdentityId}
                  options={identities
                    .filter((i) => all.some((t) => t.identity === i.id))
                    .map((i) => ({ value: i.id, label: i.name }))}
                  onChange={(id) => {
                    const opts = all.filter((item) => item.identity === id)
                    const next = opts.find((item) => item.active) ?? opts[0]
                    if (next) {
                      bindTarget(next)
                    }
                  }}
                />
                <Select
                  label={zh ? '标签页' : 'Tab'}
                  value={activeTab?.target ?? ''}
                  options={tabOptions}
                  onChange={(id) => {
                    if (id === 'new' && preferredTarget) {
                      bindTarget({
                        identity: currentIdentityId,
                        origin: preferredTarget.origin,
                        target: '',
                        newTab: true
                      })
                      return
                    }
                    const next = identityTabs.find((item) => item.target === id)
                    if (next) {
                      bindTarget(next)
                    }
                  }}
                />
              </div>
            )}

            <Select
              label={zh ? '执行模型' : 'Model'}
              value={model}
              options={[
                { value: 'gpt', label: 'GPT' },
                { value: 'deepseek', label: 'DeepSeek' },
                { value: 'custom', label: zh ? '自定义' : 'Custom' }
              ]}
              onChange={(value) => bindModel(value as TaskInput['model'])}
            />
          </div>

          <div className="chat-header-right">
            <Button
              variant={webOpen ? 'secondary' : 'outline'}
              size="sm"
              onClick={toggleWebDrawer}
              title={
                webOpen
                  ? zh
                    ? '收起右侧网页侧边栏'
                    : 'Close webpage sidebar'
                  : zh
                    ? '在最右侧分屏打开实时网页'
                    : 'Open live webpage in right sidebar'
              }
            >
              {webOpen ? <PanelRightClose /> : <PanelRightOpen />}
              {webOpen ? (zh ? '收起网页' : 'Hide page') : zh ? '查看网页' : 'View page'}
            </Button>
          </div>
        </header>

        {!ready && (
          <div className="chat-banner warn" role="status">
            {zh ? '当前模型未配置，请设置环境变量 ' : 'Model not configured. Set '}
            <code>{keys[model]}</code>
            {zh ? ' 后重启应用。' : ' and restart the app.'}
          </div>
        )}

        {history === null && (
          <div role="alert" className="chat-banner warn">
            {zh
              ? '无法读取对话记录。为保护原文件，本次更改不会保存。'
              : 'Could not read chat history. Changes will not be saved to protect the original file.'}
          </div>
        )}
        {historyError && (
          <div role="alert" className="chat-banner warn">
            {zh ? '无法在本机保存对话。' : 'Could not save chats on this device.'}
          </div>
        )}
        {visible && !isCurrentRunning && (
          <TaskBinding
            key={session.id + (session.target?.newTab ? '-new' : '')}
            bound={session.target}
            claimed={sessions.flatMap((item) =>
              item.id !== session.id &&
              !item.archived &&
              item.target?.identity === currentIdentityId &&
              item.target.target
                ? [item.target.target]
                : []
            )}
            missing={missingTab}
            bind={bindTarget}
            zh={zh}
            openWorkspace={openWorkspace}
          />
        )}

        <div className="chat-messages" ref={streamRef} role="log">
          <div className="chat-stream-inner">
            {!session.turns.length && !isCurrentRunning && (
              <div className="chat-empty-state">
                <div className="chat-hero-badge" aria-hidden>
                  <Sparkles size={20} />
                </div>
                {preferredTarget ? (
                  <>
                    <div className="chat-hero-context">
                      <Globe size={13} />
                      <span>{identityName}</span>
                      <span className="sep">·</span>
                      <code>{preferredTarget.origin}</code>
                    </div>
                    <strong>
                      {zh
                        ? `与「${activeTab?.shortLabel ?? preferredTarget.origin}」协作对话`
                        : `Chat with "${activeTab?.shortLabel ?? preferredTarget.origin}"`}
                    </strong>
                  </>
                ) : (
                  <strong>{zh ? '新对话' : 'New chat'}</strong>
                )}
                <p>
                  {zh
                    ? '支持多轮连续追问。执行过程自动收敛为可展开的步骤轨迹，网页跳转、填表、点击与追问均通过 HITL 卡片由你确认。'
                    : 'Follow up across turns with collapsible step traces. Navigations, fills, clicks and clarifications use interactive HITL cards.'}
                </p>
                <div className="chat-starter-grid">
                  {quickStarters.map((starter) => (
                    <button
                      key={starter.title}
                      type="button"
                      className="chat-starter-card"
                      onClick={() => {
                        if (!active && activeTab && ready) {
                          void start(starter.prompt, activeTab)
                        } else {
                          setDraft(starter.prompt)
                        }
                      }}
                    >
                      <div className="chat-starter-head">
                        <span className="chat-starter-icon">{starter.icon}</span>
                        <strong>{starter.title}</strong>
                        <ArrowUpRight size={14} className="chat-starter-arrow" />
                      </div>
                      <span className="chat-starter-desc">{starter.prompt}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {session.turns.map((turn, turnIndex) => {
              const body = turnBodyText(turn, zh)
              const showTakeoverCard =
                needsTakeoverCard(turn) &&
                turnIndex === session.turns.length - 1 &&
                !isCurrentRunning
              const declined = isDeclinedTurn(turn)

              return (
                <article key={turn.id} className="chat-turn-group">
                  <div className="chat-row user">
                    <div className="chat-bubble user">
                      <bdi>{turn.goal}</bdi>
                    </div>
                  </div>

                  <div className="chat-row assistant">
                    <div className="chat-agent-header">
                      <span className="chat-agent-avatar" aria-hidden>
                        <Sparkles size={12} />
                      </span>
                      <span className="chat-agent-name">Personae</span>
                      <span className="chat-agent-model">{modelLabel}</span>
                    </div>

                    <div className="chat-agent-trace-wrap">
                      <CompletedStepTrace turn={turn} zh={zh} />
                    </div>

                    {showTakeoverCard ? (
                      <TakeoverHitlCard
                        turn={turn}
                        body={body}
                        webOpen={webOpen}
                        canContinue={!active && Boolean(activeTab) && ready}
                        zh={zh}
                        onOpenWeb={openWebDrawer}
                        onContinue={() => {
                          if (!active && activeTab && ready) {
                            void start(
                              zh
                                ? `我已在页面完成处理，请继续：${turn.goal}`
                                : `I have handled it on the page, please continue: ${turn.goal}`,
                              activeTab
                            )
                          }
                        }}
                      />
                    ) : (
                      <div
                        className={
                          'chat-agent-response' + (turn.state !== 'done' ? ' is-notice' : '')
                        }
                      >
                        <FormattedReply zh={zh} text={body} />
                        {turn.verification === 'changed' && (
                          <div className="chat-subtle-note">
                            {zh
                              ? '涉及提交或付款时，请在右侧网页另行核对最终业务结果。'
                              : 'Verify any submission or payment result directly on the page.'}
                          </div>
                        )}
                      </div>
                    )}

                    <div className="chat-turn-footer">
                      <span
                        className={
                          'chat-verify-badge' +
                          (turn.state === 'done'
                            ? turn.verification === 'changed'
                              ? ' changed'
                              : ''
                            : declined || turn.state === 'cancelled'
                              ? ''
                              : ' warn')
                        }
                      >
                        {turnStatusLabel(turn, zh)}
                      </span>
                      {turn.usage && turn.usage.promptTokens > 0 && (
                        <span className="chat-turn-usage-pill">
                          <Zap size={11} />
                          {zh ? '缓存 ' : 'Cache '}
                          {Math.round((turn.usage.cacheHitTokens / turn.usage.promptTokens) * 100)}%
                          {' · '}
                          {turn.usage.totalTokens < 1000
                            ? `${turn.usage.totalTokens} tok`
                            : `${(turn.usage.totalTokens / 1000).toFixed(1)}k tok`}
                        </span>
                      )}
                      <CopyReplyButton text={body} zh={zh} />
                    </div>
                  </div>
                </article>
              )
            })}

            {isCurrentRunning && (
              <article className="chat-turn-group is-live">
                <div className="chat-row user">
                  <div className="chat-bubble user">
                    <bdi>{goal}</bdi>
                  </div>
                </div>

                <div className="chat-row assistant live-turn">
                  <div className="chat-agent-header">
                    <span className="chat-agent-avatar is-active" aria-hidden>
                      <Sparkles size={12} />
                    </span>
                    <span className="chat-agent-name">Personae</span>
                    <span className="chat-agent-model">{modelLabel}</span>
                  </div>

                  <div className="chat-agent-trace-wrap">
                    <LiveStepTrace
                      steps={liveSteps}
                      startedAt={startedAt}
                      paused={paused}
                      hasHitlPending={Boolean((approval || question) && !paused && !proposal)}
                      zh={zh}
                    />
                  </div>

                  {approval && !paused && !proposal && (
                    <div className="chat-approval-card" key={approval.id}>
                      <div className="chat-approval-head">
                        <div className="chat-approval-title">
                          {isPureNavApproval ? <Compass size={15} /> : <ShieldAlert size={15} />}
                          <strong>
                            {approval.highRisk
                              ? zh
                                ? `检测到高风险操作，请手动确认（${approval.actions.length} 步）`
                                : `High-risk action requires confirmation (${approval.actions.length})`
                              : isPureNavApproval
                                ? zh
                                  ? '请确认网页跳转目标'
                                  : 'Confirm URL navigation'
                                : zh
                                  ? `请确认要执行的网页操作（${approval.actions.length} 步）`
                                  : `Confirm page actions (${approval.actions.length})`}
                          </strong>
                        </div>
                        <span className="chat-approval-origin">
                          {activeTab?.origin ?? preferredTarget?.origin}
                        </span>
                      </div>
                      <div className="chat-approval-list">
                        {approval.actions.map((action, i) => {
                          const parsed = formatActionLine(action, zh)
                          return (
                            <div key={i} className="chat-approval-item">
                              <span className="chat-approval-step-num">{i + 1}</span>
                              <span className="chat-approval-tag">{parsed.badge}</span>
                              <ActionParts parsed={parsed} />
                            </div>
                          )
                        })}
                      </div>
                      <div className="chat-approval-actions">
                        <Button
                          size="sm"
                          disabled={missingTab}
                          onClick={() => approve(approval.id, true)}
                        >
                          <Check />
                          {isPureNavApproval
                            ? zh
                              ? '允许跳转'
                              : 'Allow navigation'
                            : zh
                              ? '允许执行'
                              : 'Allow'}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => approve(approval.id, false)}
                        >
                          {zh ? '拒绝' : 'Deny'}
                        </Button>
                      </div>
                    </div>
                  )}

                  {question && !paused && !proposal && (
                    <QuestionHitlCard
                      key={question.id}
                      promptText={question.question}
                      disabled={missingTab}
                      zh={zh}
                      onSubmit={(ans) => reply(question.id, ans)}
                      onCancel={() => reply(question.id, null)}
                    />
                  )}

                  <div className="chat-live-hint">
                    {zh
                      ? '默认已折叠步骤，点击上方胶囊可实时展开；也可直接在下方输入新指令打断改口'
                      : 'Click the step pill above to expand live progress, or type below to revise'}
                  </div>
                </div>
              </article>
            )}

            {proposal && (
              <div className="chat-row assistant live-turn">
                <div className="chat-approval-card">
                  <div className="chat-approval-head">
                    <div className="chat-approval-title">
                      <Mic size={15} />
                      <strong>{zh ? '确认语音识别目标' : 'Confirm spoken goal'}</strong>
                    </div>
                  </div>
                  <div className="chat-proposal-goal">{proposal.goal}</div>
                  <div className="chat-approval-actions">
                    <Button size="sm" disabled={missingTab} onClick={() => proposal.respond(true)}>
                      <Check />
                      {zh ? '确认执行' : 'Confirm'}
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => proposal.respond(false)}>
                      {zh ? '拒绝' : 'Reject'}
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {error && (
              <div role="alert" className="err">
                {taskHint(error, zh)}
              </div>
            )}
          </div>
        </div>

        <footer className="chat-composer-wrap">
          <div className="chat-composer-shell">
            {showVoiceMenu && !voice && (
              <div className="chat-voice-popover">
                <span className="task-help">
                  {zh
                    ? '音频将发送至所选语音服务，每次识别目标需经你确认后执行。'
                    : 'Audio goes to the selected provider; spoken goals require confirmation.'}
                </span>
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
                    size="sm"
                    disabled={missingTab || !ready || !voiceReady}
                    onClick={() => {
                      setShowVoiceMenu(false)
                      void connectVoice(provider)
                    }}
                  >
                    <Mic />
                    {voiceReady
                      ? zh
                        ? '开启麦克风'
                        : 'Start mic'
                      : zh
                        ? `需配置 ${provider === 'openai' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY'}`
                        : 'Key required'}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setShowVoiceMenu(false)}>
                    <X />
                  </Button>
                </div>
              </div>
            )}

            <div className={'chat-composer' + (isCurrentRunning ? ' is-running' : '')}>
              <textarea
                ref={textareaRef}
                value={draft}
                maxLength={2000}
                rows={1}
                placeholder={
                  question
                    ? zh
                      ? '直接在此输入回答并按 Enter 继续，或点击上方卡片按钮…'
                      : 'Reply here and press Enter to continue, or use the card buttons above…'
                    : isCurrentRunning
                      ? zh
                        ? '直接输入新要求按 Enter 即可打断当前步骤并改口…'
                        : 'Type a new instruction and press Enter to interrupt and revise…'
                      : active
                        ? zh
                          ? '另一个对话正在执行中，请稍候或先切回停止…'
                          : 'Another chat is currently running…'
                        : session.turns.length > 0
                          ? zh
                            ? '继续追问或下达下一步操作…（Enter 发送，Shift + Enter 换行）'
                            : 'Ask a follow-up or request an action… (Enter to send)'
                          : zh
                            ? '输入你想在这个网页上查询或执行的任务…（Enter 发送，Shift + Enter 换行）'
                            : 'Ask a question or describe an action for this page… (Enter to send)'
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    handleSend()
                  }
                }}
                onChange={(e) => setDraft(e.target.value)}
              />
              <div className="chat-composer-bar">
                <div className="chat-composer-left">
                  {voice ? (
                    <Button variant="outline" size="sm" onClick={stopVoice}>
                      <MicOff />
                      <span className="chat-btn-label">
                        {voiceState === 'connecting'
                          ? zh
                            ? '正在连接…'
                            : 'Connecting…'
                          : zh
                            ? '结束语音'
                            : 'End voice'}
                      </span>
                    </Button>
                  ) : (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setShowVoiceMenu((v) => !v)}
                      title={zh ? '使用实时语音对话' : 'Live voice input'}
                    >
                      <Mic />
                      <span className="chat-btn-label">{zh ? '语音' : 'Voice'}</span>
                    </Button>
                  )}
                  {voiceState === 'failed' && (
                    <span className="bad" style={{ fontSize: 12 }}>
                      {zh ? '语音连接失败，请检查权限或密钥' : 'Voice disconnected'}
                    </span>
                  )}
                </div>

                <div className="chat-composer-right">
                  {isCurrentRunning && (
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!!proposal}
                        title={paused ? (zh ? '继续' : 'Resume') : zh ? '暂停' : 'Pause'}
                        onClick={() => control(paused ? 'resume' : 'pause')}
                      >
                        {paused ? <Play /> : <Pause />}
                        <span className="chat-btn-label">
                          {paused ? (zh ? '继续' : 'Resume') : zh ? '暂停' : 'Pause'}
                        </span>
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        title={zh ? '停止' : 'Stop'}
                        onClick={() => control('cancel')}
                      >
                        <Square />
                        <span className="chat-btn-label">{zh ? '停止' : 'Stop'}</span>
                      </Button>
                    </>
                  )}
                  <Button
                    size="sm"
                    className="chat-send-btn"
                    disabled={
                      missingTab ||
                      !ready ||
                      !draft.trim() ||
                      (active && !isCurrentRunning) ||
                      (isCurrentRunning && !question && draft.trim() === goal)
                    }
                    onClick={handleSend}
                  >
                    <ArrowUp />
                    {question
                      ? zh
                        ? '回复并继续'
                        : 'Reply'
                      : isCurrentRunning
                        ? zh
                          ? '打断并发送'
                          : 'Interrupt'
                        : zh
                          ? '发送'
                          : 'Send'}
                  </Button>
                </div>
              </div>
            </div>

            <div className="chat-composer-foot">
              <div className="chat-composer-foot-left">
                <ApprovalModeDropdown mode={approvalMode} onChange={setApprovalMode} zh={zh} />
              </div>
              <div className="chat-composer-foot-right">
                <ContextTelemetryBadge usage={usage} zh={zh} />
              </div>
            </div>
          </div>
        </footer>
      </div>

      {webOpen && (
        <>
          <div
            className="chat-web-resizer"
            role="separator"
            aria-orientation="vertical"
            title={zh ? '拖动调整网页侧边栏宽度' : 'Drag to resize webpage sidebar'}
            onPointerDown={startResize}
          />
          <aside
            className="chat-web-drawer"
            style={{ width: webWidth }}
            aria-label={zh ? '实时网页侧边栏' : 'Live webpage sidebar'}
          >
            <div className="chat-web-bar">
              <span className="chat-web-title">
                <i className="signal" />
                <strong>{identityName}</strong>
                <span>{activeTab?.origin ?? preferredTarget?.origin}</span>
              </span>
              <div className="chat-web-actions">
                <button
                  type="button"
                  className="quiet chat-icon-btn"
                  title={zh ? '切换为全窗口浏览' : 'Expand to full window'}
                  onClick={() => {
                    const id = activeTab?.identity ?? preferredTarget?.identity
                    if (id) {
                      setWebOpen(false)
                      void window.api.identity.open(id)
                    }
                  }}
                >
                  <ExternalLink size={14} />
                </button>
                <button
                  type="button"
                  className="quiet chat-icon-btn"
                  title={zh ? '关闭网页侧边栏' : 'Close sidebar'}
                  onClick={() => setWebOpen(false)}
                >
                  <X size={15} />
                </button>
              </div>
            </div>
            <div ref={webSlotRef} className="chat-web-slot" />
          </aside>
        </>
      )}
    </div>
  )
}
