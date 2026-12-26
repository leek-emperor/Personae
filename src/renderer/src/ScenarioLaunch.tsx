import { useState } from 'react'
import { ArrowRight, Headset, Play, ShoppingBag, Store, TriangleAlert } from 'lucide-react'
import type { IdentityState } from '../../preload/types'
import type { Scenario } from '../../shared/scenario'
import { Select } from './Select'
import { Button } from './components/ui/button'
import { Checkbox } from './components/ui/checkbox'
import { Input } from './components/ui/input'

interface LaunchProps {
  zh: boolean
  pending: boolean
  launch: (request: () => Promise<string>) => void
}

export function Demo({ zh, pending, launch }: LaunchProps): React.JSX.Element {
  const roles = [
    [
      Store,
      zh ? '商家' : 'Seller',
      zh ? '上架商品，收到订单后发货' : 'List a product and ship the order'
    ],
    [
      ShoppingBag,
      zh ? '买家' : 'Buyer',
      zh ? '下单、申请退款并核对结果' : 'Order, ask for a refund and verify it'
    ],
    [
      Headset,
      zh ? '客服' : 'Support',
      zh ? '核对订单号，处理退款' : 'Check the order ID and approve the refund'
    ]
  ] as const
  const run = (broken: boolean): void =>
    launch(() => window.api.scenario.demo(zh ? 'zh' : 'en', broken))
  return (
    <article className="lv-demo">
      <p className="lv-kicker">{zh ? '本地演示' : 'Local demo'}</p>
      <h2>{zh ? '跟一笔订单，走完退款流程' : 'Follow an order through a refund'}</h2>
      <p className="dim">
        {zh
          ? '无需登录，三个演示身份会在本地商店里协作，不会发生真实交易。'
          : 'Three demo identities share a local store. No sign-in or real transactions.'}
      </p>
      <ol className="lv-route">
        {roles.map(([Icon, name, description], i) => (
          <li key={name}>
            <Icon size={25} strokeWidth={1.6} />
            <strong>{name}</strong>
            <p>{description}</p>
            {i < 2 && <ArrowRight aria-hidden size={18} />}
          </li>
        ))}
      </ol>
      <div className="row">
        <Button onClick={() => run(false)} disabled={pending}>
          <Play />
          {pending ? (zh ? '正在启动…' : 'Starting…') : zh ? '运行演示' : 'Run demo'}
        </Button>
        <Button variant="outline" onClick={() => run(true)} disabled={pending}>
          <TriangleAlert />
          {zh ? '模拟故障' : 'Simulate a failure'}
        </Button>
      </div>
      <p className="lv-caption">
        {zh
          ? '演示会录下页面供回看。模拟故障可查看验收失败时保留的现场。'
          : 'Pages are recorded for replay. Simulate a failure to inspect what went wrong.'}
      </p>
    </article>
  )
}

function requiredInputs(scenario: Scenario): string[] {
  const names = new Set<string>()
  for (const step of scenario.steps) {
    const fields = [
      ...Object.values(step.params ?? {}),
      ...(step.commands ?? []).flatMap((c) => [c.args?.text, c.args?.value])
    ]
    for (const field of fields) {
      if (typeof field !== 'string') continue
      for (const match of field.matchAll(/\$\{input\.([^}]+)\}/g)) names.add(match[1])
    }
  }
  return Array.from(names)
}

export function ScenarioLaunch({
  scenario,
  identities,
  zh,
  pending,
  launch,
  execute
}: LaunchProps & {
  scenario: Scenario
  identities: IdentityState[]
  execute: (task: () => Promise<void>) => Promise<void>
}): React.JSX.Element {
  const [capture, setCapture] = useState(false)
  const [targets, setTargets] = useState<Record<string, string>>({})
  const inputs = requiredInputs(scenario)
  const roles = Object.entries(scenario.roles).map(([role, binding]) => {
    const profile = identities.find((i) => i.id === binding.identity)
    const tabs = profile?.tabs ?? []
    const target =
      (Object.hasOwn(targets, role) ? targets[role] : binding.target) ??
      tabs.find((t) => t.active)?.tabId
    return { role, target, profile, tabs, available: tabs.some((t) => t.tabId === target) }
  })
  const missing = roles.some((r) => !r.available)
  return (
    <form
      className="lv-preview"
      onSubmit={(event) => {
        event.preventDefault()
        if (pending || missing) return
        const form = new FormData(event.currentTarget)
        const values = Object.fromEntries(inputs.map((key) => [key, String(form.get(key) ?? '')]))
        const pinned = Object.fromEntries(
          roles.map(({ role, target }) => [role, { ...scenario.roles[role], target }])
        )
        launch(() =>
          window.api.scenario.start({ ...scenario, roles: pinned, inputs: values }, capture)
        )
      }}
    >
      <h2>{zh ? '核对角色与步骤' : 'Review roles and steps'}</h2>
      <ul className="lv-bindings">
        {roles.map(({ role, target, profile, tabs, available }) => (
          <li key={role}>
            <strong>{role}</strong>
            <ArrowRight size={14} />
            <span className={!profile ? 'bad' : ''}>
              {profile?.name ?? (zh ? '身份已删除' : 'Missing identity')}
            </span>
            {profile &&
              (profile.isOpen ? (
                <Select
                  label={role + (zh ? ' · 目标标签页' : ' · Target tab')}
                  value={available && target ? target : ''}
                  options={[
                    ...(!available
                      ? [
                          {
                            value: '',
                            label: zh ? '原标签页已关闭，请重新选择' : 'Tab closed. Choose a tab.'
                          }
                        ]
                      : []),
                    ...tabs.map((t) => ({
                      value: t.tabId,
                      label: t.tabId + ' · ' + (t.title || t.url)
                    }))
                  ]}
                  onChange={(tabId) => setTargets({ ...targets, [role]: tabId })}
                />
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={pending}
                  onClick={() =>
                    void execute(async () => {
                      await window.api.identity.open(profile.id)
                    })
                  }
                >
                  {zh ? '打开身份' : 'Open identity'}
                </Button>
              ))}
          </li>
        ))}
      </ul>
      <ol className="lv-plan">
        {scenario.steps.map((step) => (
          <li key={step.id}>
            <strong>{step.role}</strong> · {step.title || step.id}
            <small>
              {step.skillId
                ? (zh ? '技能 ' : 'Skill ') + step.skillId
                : step.commands
                    ?.map((c) =>
                      [c.name, c.args?.ref ?? c.args?.selector].filter(Boolean).join(' ')
                    )
                    .join(' → ')}
            </small>
            {!!step.dependsOn?.length && (
              <small>
                {zh ? '等待 ' : 'After '}
                {step.dependsOn.join(', ')}
              </small>
            )}
          </li>
        ))}
      </ol>
      {inputs.length > 0 && (
        <>
          <p className="lv-caption">
            {zh
              ? '参数只用于本次运行。请勿填写密码或验证码。'
              : 'Inputs are for this run only. Never enter passwords or verification codes.'}
          </p>
          <div className="lv-inputs">
            {inputs.map((key) => (
              <label key={key}>
                {key}
                <Input name={key} required autoComplete="off" />
              </label>
            ))}
          </div>
        </>
      )}
      <label className="lv-consent">
        <Checkbox checked={capture} onCheckedChange={(v) => setCapture(v === true)} />
        <span>
          {zh ? '开启实时分屏和录像' : 'Enable live previews and replay'}
          <small>
            {zh
              ? '页面截图保留在本机，可能包含敏感信息。关闭后仍可查看步骤进度。'
              : 'Local captures may include sensitive data. Step progress works without images.'}
          </small>
        </span>
      </label>
      <Button type="submit" disabled={missing || pending}>
        <Play />
        {zh ? '确认并运行' : 'Confirm and run'}
      </Button>
    </form>
  )
}
