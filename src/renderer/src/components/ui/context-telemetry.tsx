import * as React from 'react'
import { Check, ChevronDown, Layers, ShieldAlert, ShieldCheck, Zap } from 'lucide-react'
import { DropdownMenu as DropdownPrimitive, HoverCard as HoverCardPrimitive } from 'radix-ui'
import type { ApprovalMode, UsageMetrics } from '../../../../shared/tasks'
import { cn } from '../../lib/utils'

function formatCompactTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n < 1000) return String(Math.round(n))
  if (n < 10_000) return `${(n / 1000).toFixed(1)}k`
  return `${Math.round(n / 1000)}k`
}

function formatExactTokens(n: number): string {
  return Math.max(0, Math.round(n || 0)).toLocaleString('en-US')
}

export function ContextTelemetryBadge({
  usage,
  zh,
  className
}: {
  usage: UsageMetrics
  zh: boolean
  className?: string
}): React.JSX.Element {
  const maxCtx = Math.max(1, usage.maxContextTokens || 200_000)
  const usedCtx = Math.max(0, usage.contextTokens || 0)
  const rawPct = (usedCtx / maxCtx) * 100
  const clampedPct = Math.min(100, Math.max(0, rawPct))
  const pctLabel =
    usedCtx === 0 ? '0%' : rawPct < 1 ? `${rawPct.toFixed(1)}%` : `${rawPct.toFixed(1)}%`

  const hasRequests = usage.promptTokens > 0
  const cacheRate = hasRequests
    ? Math.min(100, Math.max(0, (usage.cacheHitTokens / usage.promptTokens) * 100))
    : null
  const cacheLabel = cacheRate === null ? '--' : `${Math.round(cacheRate)}%`

  // SVG Donut Progress Ring (r=6, circumference ≈ 37.7)
  const radius = 6
  const circumference = 2 * Math.PI * radius
  const dashOffset = circumference - (clampedPct / 100) * circumference
  const ringStroke =
    clampedPct >= 85 ? 'var(--bad)' : clampedPct >= 65 ? 'var(--warn)' : 'var(--acc)'

  return (
    <HoverCardPrimitive.Root openDelay={100} closeDelay={120}>
      <HoverCardPrimitive.Trigger asChild>
        <button
          type="button"
          data-slot="button"
          aria-label={zh ? '上下文占用与缓存命中详情' : 'Context window & prompt cache details'}
          className={cn(
            'inline-flex h-7 items-center gap-2 rounded-lg border border-border/75 bg-secondary/50 px-2.5 text-[11.5px] text-muted-foreground transition-colors hover:border-border hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none',
            className
          )}
        >
          <span className="inline-flex items-center gap-1.5" title="Context window">
            <svg
              width="15"
              height="15"
              viewBox="0 0 16 16"
              className="-rotate-90 shrink-0"
              aria-hidden
            >
              <circle
                cx="8"
                cy="8"
                r={radius}
                fill="none"
                stroke="var(--line-strong)"
                strokeWidth="2.1"
                opacity="0.55"
              />
              <circle
                cx="8"
                cy="8"
                r={radius}
                fill="none"
                stroke={ringStroke}
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeDasharray={circumference}
                strokeDashoffset={dashOffset}
                className="transition-[stroke-dashoffset,stroke] duration-300 ease-out"
              />
            </svg>
            <span className="font-mono font-medium text-foreground">{pctLabel}</span>
          </span>

          <span className="h-3 w-px bg-border/80" aria-hidden />

          <span className="inline-flex items-center gap-1">
            <Zap
              className={cn(
                'size-3 shrink-0',
                cacheRate !== null && cacheRate >= 50 ? 'text-[var(--ok)]' : 'text-muted-foreground'
              )}
            />
            <span className="chat-telemetry-label">{zh ? '缓存' : 'Cache'}</span>
            <span
              className={cn(
                'font-mono font-medium',
                cacheRate !== null && cacheRate >= 50 ? 'text-[var(--ok)]' : 'text-foreground'
              )}
            >
              {cacheLabel}
            </span>
          </span>

          <span className="chat-telemetry-tok-sep h-3 w-px bg-border/80" aria-hidden />

          <span className="chat-telemetry-tok font-mono text-muted-foreground">
            {formatCompactTokens(usage.totalTokens)} tok
          </span>
        </button>
      </HoverCardPrimitive.Trigger>

      <HoverCardPrimitive.Portal>
        <HoverCardPrimitive.Content
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          className="z-50 w-80 rounded-xl border border-border bg-popover p-3.5 text-popover-foreground shadow-lg outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
        >
          <div className="space-y-3 text-xs">
            {/* Section 1: 200k Context Window */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-foreground">
                  {zh ? '上下文窗口 (Context)' : 'Context Window'}
                </span>
                <span className="font-mono text-[11px] text-muted-foreground">
                  {formatCompactTokens(usedCtx)} / {formatCompactTokens(maxCtx)} ({pctLabel})
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${Math.max(usedCtx > 0 ? 2 : 0, clampedPct)}%`,
                    background: ringStroke
                  }}
                />
              </div>
              <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span>
                  {zh ? '超出 200k 自动执行缓存安全压缩' : 'Auto cache-safe compaction > 200k'}
                </span>
                {usage.compactions > 0 && (
                  <span className="inline-flex shrink-0 items-center gap-1 font-medium text-[var(--ok)]">
                    <Layers className="size-3" />
                    {zh ? `已压缩 ${usage.compactions} 次` : `Compacted ×${usage.compactions}`}
                  </span>
                )}
              </div>
            </div>

            <div className="h-px bg-border/80" />

            {/* Section 2: Prompt Cache Hit Rate */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-foreground">
                  {zh ? 'Prompt Cache 命中率' : 'Prompt Cache Hit Rate'}
                </span>
                <span
                  className={cn(
                    'font-mono text-xs font-semibold',
                    cacheRate !== null && cacheRate >= 50 ? 'text-[var(--ok)]' : 'text-foreground'
                  )}
                >
                  {cacheRate === null ? '--' : `${cacheRate.toFixed(1)}%`}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
                <div
                  className="h-full rounded-full bg-[var(--ok)] transition-all duration-300"
                  style={{ width: `${cacheRate ?? 0}%` }}
                />
              </div>
              <div className="flex items-center justify-between font-mono text-[11px] text-muted-foreground">
                <span>
                  {zh ? '命中' : 'Hit'}: {formatExactTokens(usage.cacheHitTokens)}
                </span>
                <span>
                  {zh ? '未命中' : 'Miss'}: {formatExactTokens(usage.cacheMissTokens)}
                </span>
              </div>
            </div>

            <div className="h-px bg-border/80" />

            {/* Section 3: Token Breakdown */}
            <div className="space-y-1">
              <div className="mb-1 font-semibold text-foreground">
                {zh ? '会话累计 Token 消耗' : 'Cumulative Token Usage'}
              </div>
              <div className="flex items-center justify-between text-[11.5px]">
                <span className="text-muted-foreground">
                  {zh ? '输入 (Prompt)' : 'Prompt tokens'}
                </span>
                <span className="font-mono text-foreground">
                  {formatExactTokens(usage.promptTokens)}
                </span>
              </div>
              <div className="flex items-center justify-between text-[11.5px]">
                <span className="text-muted-foreground">
                  {zh ? '输出 (Completion)' : 'Completion tokens'}
                </span>
                <span className="font-mono text-foreground">
                  {formatExactTokens(usage.completionTokens)}
                </span>
              </div>
              <div className="flex items-center justify-between pt-0.5 text-[11.5px] font-medium">
                <span className="text-foreground">
                  {zh ? `总计 (${usage.requests} 次请求)` : `Total (${usage.requests} reqs)`}
                </span>
                <span className="font-mono text-foreground">
                  {formatExactTokens(usage.totalTokens)}
                </span>
              </div>
            </div>
          </div>
        </HoverCardPrimitive.Content>
      </HoverCardPrimitive.Portal>
    </HoverCardPrimitive.Root>
  )
}

export function ApprovalModeDropdown({
  mode,
  onChange,
  zh,
  className
}: {
  mode: ApprovalMode
  onChange: (mode: ApprovalMode) => void
  zh: boolean
  className?: string
}): React.JSX.Element {
  const options: Array<{
    value: ApprovalMode
    label: string
    desc: string
    icon: React.ReactNode
    tone: string
  }> = [
    {
      value: 'ask',
      label: zh ? '请求批准' : 'Ask for approval',
      desc: zh
        ? '每次网页跳转、填表与点击前均需手动确认'
        : 'Confirm before every navigation, fill or click',
      icon: <ShieldAlert className="size-3.5 text-[var(--warn)]" />,
      tone: 'text-muted-foreground'
    },
    {
      value: 'auto_safe',
      label: zh ? '替我批准' : 'Approve for me',
      desc: zh
        ? '自动放行浏览、跳转与搜索，仅在高风险操作前确认'
        : 'Auto-approve browsing & search; ask on risky actions',
      icon: <ShieldCheck className="size-3.5 text-primary" />,
      tone: 'text-foreground'
    },
    {
      value: 'always',
      label: zh ? '始终允许' : 'Always allow',
      desc: zh
        ? '自动允许全部网页操作连续执行，无需逐步确认'
        : 'Auto-approve all page actions continuously',
      icon: <Zap className="size-3.5 text-[var(--ok)]" />,
      tone: 'text-foreground'
    }
  ]

  const activeOption = options.find((item) => item.value === mode) ?? options[0]

  return (
    <DropdownPrimitive.Root>
      <DropdownPrimitive.Trigger asChild>
        <button
          type="button"
          data-slot="button"
          aria-label={zh ? '网页操作权限模式' : 'Page action permission mode'}
          className={cn(
            'inline-flex h-7 items-center gap-1.5 rounded-lg border border-border/75 bg-secondary/50 px-2.5 text-[11.5px] font-medium transition-colors hover:border-border hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none',
            activeOption.tone,
            className
          )}
        >
          {activeOption.icon}
          <span>{activeOption.label}</span>
          <ChevronDown className="size-3 opacity-70" />
        </button>
      </DropdownPrimitive.Trigger>

      <DropdownPrimitive.Portal>
        <DropdownPrimitive.Content
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          className="z-50 w-72 rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-lg outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
        >
          {options.map((opt) => {
            const selected = opt.value === mode
            return (
              <DropdownPrimitive.Item
                key={opt.value}
                onSelect={() => onChange(opt.value)}
                className={cn(
                  'flex cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 text-left outline-none transition-colors focus:bg-secondary',
                  selected && 'bg-secondary/70'
                )}
              >
                <span className="mt-0.5 shrink-0">{opt.icon}</span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2 text-[12.5px] font-medium text-foreground">
                    <span>{opt.label}</span>
                    {selected && <Check className="size-3.5 text-primary" />}
                  </span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">
                    {opt.desc}
                  </span>
                </span>
              </DropdownPrimitive.Item>
            )
          })}
        </DropdownPrimitive.Content>
      </DropdownPrimitive.Portal>
    </DropdownPrimitive.Root>
  )
}
