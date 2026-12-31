import * as React from 'react'
import { ChevronRight } from 'lucide-react'
import { cn } from '../../lib/utils'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './collapsible'

export type AgentStepsProps = React.ComponentProps<typeof Collapsible>

function AgentSteps({
  defaultOpen = false,
  className,
  ...props
}: AgentStepsProps): React.JSX.Element {
  return (
    <Collapsible
      data-slot="agent-steps"
      defaultOpen={defaultOpen}
      className={cn('group/steps w-full', className)}
      {...props}
    />
  )
}

export type AgentStepsTriggerProps = React.ComponentProps<typeof CollapsibleTrigger> & {
  icon?: React.ReactNode
  badge?: React.ReactNode
  swapIconOnHover?: boolean
}

function AgentStepsTrigger({
  children,
  icon,
  badge,
  swapIconOnHover = true,
  className,
  ...props
}: AgentStepsTriggerProps): React.JSX.Element {
  return (
    <CollapsibleTrigger
      className={cn(
        'group/trigger inline-flex max-w-full items-center gap-2 rounded-lg border border-border/70 bg-secondary/55 px-2.5 py-1.5 text-left text-[12.5px] leading-snug text-muted-foreground transition-all duration-150 hover:border-border hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none data-[state=open]:border-border data-[state=open]:bg-secondary/85 data-[state=open]:text-foreground',
        className
      )}
      {...props}
    >
      {icon && (
        <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
          <span
            className={cn(
              'inline-flex items-center justify-center transition-all duration-150',
              swapIconOnHover && 'group-hover/trigger:scale-75 group-hover/trigger:opacity-0'
            )}
          >
            {icon}
          </span>
          {swapIconOnHover && (
            <ChevronRight className="absolute size-3.5 scale-75 opacity-0 transition-all duration-150 group-hover/trigger:scale-100 group-hover/trigger:opacity-100 group-data-[state=open]/trigger:rotate-90" />
          )}
        </span>
      )}
      <span className="min-w-0 truncate font-medium">{children}</span>
      {badge && (
        <span className="shrink-0 font-mono text-[11px] text-muted-foreground/85">{badge}</span>
      )}
      <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/75 transition-transform duration-200 ease-out group-data-[state=open]/trigger:rotate-90" />
    </CollapsibleTrigger>
  )
}

export type AgentStepsContentProps = React.ComponentProps<typeof CollapsibleContent>

function AgentStepsContent({
  children,
  className,
  ...props
}: AgentStepsContentProps): React.JSX.Element {
  return (
    <CollapsibleContent className={cn('w-full', className)} {...props}>
      <div className="mt-2 rounded-xl border border-border/75 bg-secondary/35 px-3 py-2.5">
        <div className="flex flex-col">{children}</div>
      </div>
    </CollapsibleContent>
  )
}

export type AgentStepStatus = 'active' | 'done' | 'warn' | 'rejected'

export type AgentStepItemProps = React.ComponentProps<'div'> & {
  icon: React.ReactNode
  label: React.ReactNode
  meta?: React.ReactNode
  detail?: React.ReactNode
  status?: AgentStepStatus
  isLast?: boolean
}

function AgentStepItem({
  icon,
  label,
  meta,
  detail,
  status = 'done',
  isLast = false,
  className,
  children,
  ...props
}: AgentStepItemProps): React.JSX.Element {
  const toneClass =
    status === 'active'
      ? 'border-primary/40 bg-primary/12 text-primary'
      : status === 'warn' || status === 'rejected'
        ? 'border-amber-500/35 bg-amber-500/12 text-amber-600 dark:text-amber-300'
        : 'border-border bg-background text-muted-foreground'

  return (
    <div
      data-slot="agent-step-item"
      data-status={status}
      className={cn(
        'grid grid-cols-[20px_minmax(0,1fr)] gap-x-2.5 text-[12.5px] animate-in fade-in slide-in-from-top-1 duration-200',
        className
      )}
      {...props}
    >
      <div className="flex flex-col items-center">
        <span
          className={cn(
            'relative z-10 inline-flex size-5 shrink-0 items-center justify-center rounded-full border transition-colors [&_svg]:size-3',
            toneClass
          )}
        >
          {icon}
        </span>
        {!isLast && <span className="my-0.5 w-px flex-1 bg-border/80" aria-hidden />}
      </div>

      <div className={cn('min-w-0', !isLast ? 'pb-2.5' : 'pb-0.5')}>
        <div className="flex min-h-5 items-center justify-between gap-2">
          <span
            className={cn(
              'min-w-0 truncate leading-5',
              status === 'active' ? 'font-medium text-foreground' : 'text-secondary-foreground'
            )}
          >
            {label}
          </span>
          {meta && (
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground/80">{meta}</span>
          )}
        </div>
        {detail && (
          <div className="mt-1 text-[11.5px] leading-relaxed text-muted-foreground">{detail}</div>
        )}
        {children && <div className="mt-1.5">{children}</div>}
      </div>
    </div>
  )
}

function TextShimmer({
  children,
  className
}: {
  children: React.ReactNode
  className?: string
}): React.JSX.Element {
  return (
    <span
      className={cn(
        'inline-block bg-[linear-gradient(110deg,var(--dim)_35%,var(--fg)_50%,var(--dim)_65%)] bg-[length:220%_100%] bg-clip-text text-transparent animate-shimmer',
        className
      )}
    >
      {children}
    </span>
  )
}

export { AgentSteps, AgentStepsTrigger, AgentStepsContent, AgentStepItem, TextShimmer }
