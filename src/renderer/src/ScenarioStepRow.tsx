import { ArrowUp, ArrowDown, X } from 'lucide-react'
import type { ScenarioStep } from '../../shared/scenario'
import type { Skill, SkillSummary } from '../../shared/recording'
import { Select } from './Select'
import { Button } from './components/ui/button'
import { Input } from './components/ui/input'
const variable = (source: string, key: string): string => '${' + source + '.' + key + '}'

type StepProps = {
  step: ScenarioStep
  i: number
  steps: ScenarioStep[]
  roles: { label: string }[]
  library: SkillSummary[]
  drafts: Skill[]
  t: (zh: string, en: string) => string
  change: (step: ScenarioStep) => void
  move: (by: number) => void
  remove: () => void
}

export function StepRow({
  step,
  i,
  steps,
  roles,
  library,
  drafts,
  t,
  change,
  move,
  remove
}: StepProps): React.JSX.Element {
  const pending = drafts.find((skill) => skill.skillId === step.skillId)
  const summary = library.find((skill) => skill.skillId === step.skillId)
  const deps = step.dependsOn ?? []
  const read =
    step.commands?.length === 1 && step.commands[0].name === 'get_text'
      ? step.commands[0]
      : undefined
  const options = steps.filter((s) => s.id !== step.id)
  const title =
    step.title ||
    pending?.title ||
    summary?.title ||
    (read
      ? t('读取页面数据', 'Read page data')
      : step.commands
        ? t('执行计划', 'Plan')
        : t('选择技能', 'Choose skill'))
  return (
    <details
      className="teach-step"
      open={(!step.skillId && !step.commands) || !!(read && !read.args?.ref)}
    >
      <summary>
        <span>{step.id}</span> · {step.role} · {title}
        {step.from && (
          <small>
            {step.from} – {step.to}
          </small>
        )}
      </summary>
      <div className="teach-line">
        <Select
          value={step.role}
          label={t('执行角色', 'Role')}
          options={roles.map(({ label }) => ({ value: label, label }))}
          onChange={(role) => change({ ...step, role })}
        />
        <Input
          value={step.title ?? ''}
          placeholder={t('步骤说明（可选）', 'Step label (optional)')}
          maxLength={160}
          onChange={(e) => change({ ...step, title: e.target.value })}
        />
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={i === 0}
          aria-label={t('上移显示位置', 'Show earlier in list')}
          onClick={() => move(-1)}
        >
          <ArrowUp />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={i === steps.length - 1}
          aria-label={t('下移显示位置', 'Show later in list')}
          onClick={() => move(1)}
        >
          <ArrowDown />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('删除步骤', 'Delete step')}
          onClick={remove}
        >
          <X />
        </Button>
      </div>
      {pending ? (
        <div className="rec-plan">
          <code>{pending.startUrl}</code>
          {pending.steps.slice((step.from ?? 1) - 1, step.to).map((action, index) => (
            <p key={index}>
              {(step.from ?? 1) + index}. {action.action} · {action.origin} ·{' '}
              {action.label || action.selector} {action.param}
              {action.successSelector && <small>→ {action.successSelector}</small>}
            </p>
          ))}
        </div>
      ) : read ? (
        <div className="teach-line">
          <label>
            {t('读取元素 CSS', 'Read CSS selector')}
            <Input
              placeholder="#order-number"
              value={String(read.args?.ref ?? '')}
              onChange={(e) =>
                change({
                  ...step,
                  commands: [{ ...read, args: { ...read.args, ref: e.target.value } }]
                })
              }
            />
          </label>
          <label>
            {t('输出名称', 'Output name')}
            <Input
              value={read.as ?? ''}
              onChange={(e) => change({ ...step, commands: [{ ...read, as: e.target.value }] })}
            />
          </label>
        </div>
      ) : step.commands ? (
        <pre>{JSON.stringify(step.commands, null, 2)}</pre>
      ) : (
        <>
          <Select
            value={step.skillId ?? ''}
            label={t('选择技能', 'Choose skill')}
            options={[
              { value: '', label: t('选择技能', 'Choose skill') },
              ...library.map((s) => ({ label: s.title, value: s.skillId }))
            ]}
            onChange={(skillId) => {
              const selected = library.find((s) => s.skillId === skillId)
              change({
                id: step.id,
                role: step.role,
                title: step.title,
                dependsOn: deps,
                skillId,
                params: Object.fromEntries(
                  (selected?.params ?? []).map((key) => [key, variable('input', key)])
                )
              })
            }}
          />
          {!library.length && (
            <small>{t('可先在工作台录制技能。', 'Record a skill in Workspace first.')}</small>
          )}
        </>
      )}
      {options.length > 0 && (
        <div className="teach-deps">
          <small>{t('等待前置步骤', 'Wait for')}</small>
          {options.map((s) => (
            <button
              key={s.id}
              aria-pressed={deps.includes(s.id)}
              onClick={() =>
                change({
                  ...step,
                  dependsOn: deps.includes(s.id) ? deps.filter((d) => d !== s.id) : [...deps, s.id]
                })
              }
            >
              {s.id} · {s.role}
            </button>
          ))}
        </div>
      )}
      {Object.entries(step.params ?? {}).map(([key, value]) => (
        <label className="teach-line" key={key}>
          <span>{key}</span>
          <Input
            value={value}
            placeholder="${input.name}"
            onChange={(e) => change({ ...step, params: { ...step.params, [key]: e.target.value } })}
          />
          <Select
            label={t('绑定来源', 'Bind value')}
            value=""
            options={[
              { value: '', label: t('选择变量', 'Choose variable') },
              { value: variable('input', key), label: t('运行时填写', 'Ask at runtime') },
              ...options.flatMap(
                (s) =>
                  s.commands?.flatMap((c) =>
                    c.name === 'get_text' && c.as
                      ? [{ value: variable(s.id, c.as), label: s.id + '.' + c.as }]
                      : []
                  ) ?? []
              )
            ]}
            onChange={(next) => {
              if (!next) return
              const source = next.slice(2).split('.')[0]
              change({
                ...step,
                params: { ...step.params, [key]: next },
                dependsOn: source === 'input' || deps.includes(source) ? deps : [...deps, source]
              })
            }}
          />
        </label>
      ))}
    </details>
  )
}
