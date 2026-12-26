import { useEffect, useRef, useState } from 'react'
import { CircleDot, Plus, X } from 'lucide-react'
import type { IdentityState } from '../../preload/types'
import type { RecordingStatus, ScenarioDraft } from '../../shared/teaching'
import type { RoleBinding, Scenario, ScenarioStep } from '../../shared/scenario'
import { StepRow } from './ScenarioStepRow'
import type { Skill, SkillSummary } from '../../shared/recording'
import { Select } from './Select'
import { Button } from './components/ui/button'
import { Input } from './components/ui/input'
import './assets/recorder.css'
import './assets/teaching.css'

const changed = (): boolean => window.dispatchEvent(new Event('personae:teaching'))
function useRecording(): RecordingStatus | null | undefined {
  const [status, setStatus] = useState<RecordingStatus | null>()
  const active = !!status?.active
  useEffect(() => {
    let alive = true
    const update = (): void => {
      void window.api.teaching
        .status()
        .then((value) => {
          if (alive) setStatus(value)
        })
        .catch(() => {
          if (alive) setStatus(null)
        })
    }
    update()
    window.addEventListener('personae:teaching', update)
    const timer = active ? window.setInterval(update, 650) : undefined
    return () => {
      alive = false
      clearInterval(timer)
      window.removeEventListener('personae:teaching', update)
    }
  }, [active])
  return status
}

export function TeachingStatus({
  zh,
  onReview
}: {
  zh: boolean
  onReview: () => void
}): React.JSX.Element | null {
  const status = useRecording()
  if (!status) return null
  return (
    <button className="teaching-status" onClick={onReview}>
      <CircleDot size={16} />
      {status.active ? (zh ? '录制中' : 'Recording') : zh ? '查看录制' : 'Review'} · {status.count}
    </button>
  )
}

type Row = RoleBinding & { label: string }
type Props = {
  zh: boolean
  identities: IdentityState[]
  scenario?: Scenario
  onSave: (scenario: Scenario) => void
  onClose: () => void
}
const rows = (roles: Scenario['roles']): Row[] =>
  Object.entries(roles).map(([label, binding]) => ({ label, ...binding }))
const roleKey = (name: string): boolean =>
  /^[\p{L}\p{N}_-]{1,64}$/u.test(name) &&
  name !== 'prototype' &&
  !Object.hasOwn(Object.prototype, name)
const initial = (zh: boolean): Row => ({ identity: '', label: zh ? '角色1' : 'role1' })
export function ScenarioEditor({
  zh,
  scenario,
  identities,
  onSave,
  onClose
}: Props): React.JSX.Element {
  const t = (cn: string, en: string): string => (zh ? cn : en)
  const dialog = useRef<HTMLDialogElement>(null)
  const status = useRecording()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [name, setName] = useState(scenario?.name ?? '')
  const [roles, setRoles] = useState<Row[]>(() => (scenario ? rows(scenario.roles) : [initial(zh)]))
  const [steps, setSteps] = useState<ScenarioStep[]>(scenario?.steps ?? [])
  const [drafts, setDrafts] = useState<Skill[]>([])
  const [library, setLibrary] = useState<SkillSummary[]>([])
  const [group, setGroup] = useState('')
  const [json, setJson] = useState<string>()
  const [editing, setEditing] = useState(scenario?.name)
  const [dirty, setDirty] = useState(false)
  const available = identities.filter((i) => !group || i.group === group)
  const groups = [...new Set(identities.flatMap((i) => (i.group ? [i.group] : [])))]
  const assigned = new Set(roles.map((r) => r.identity))
  const validRoles =
    roles.length > 0 &&
    roles.every((r) => roleKey(r.label)) &&
    new Set(roles.map((r) => r.label)).size === roles.length
  const bound =
    roles.length === assigned.size &&
    roles.every((r) => identities.some((i) => i.id === r.identity))
  const ready =
    bound &&
    validRoles &&
    roles.every((r) =>
      identities.some((i) => i.id === r.identity && i.isOpen && /^https?:/.test(i.currentUrl ?? ''))
    )
  const graph = (): Scenario => ({
    name: name.trim(),
    roles: Object.fromEntries(roles.map(({ label, ...binding }) => [label, binding])),
    steps
  })
  const bundle = (): ScenarioDraft => ({ scenario: graph(), skills: drafts })
  const review = ({ scenario: next, skills }: ScenarioDraft): void => {
    setName(next.name)
    setRoles(next.steps.length ? rows(next.roles) : [initial(zh)])
    setSteps(next.steps)
    setEditing(undefined)
    setDrafts(skills)
    setDirty(true)
    setJson(undefined)
    if (!next.steps.length)
      setNotice(
        t(
          '没有录到可回放的操作。请录制网页中的按钮和表单。',
          'No replayable actions. Record buttons or forms on a web page.'
        )
      )
  }
  const act = async (fn: () => Promise<void>): Promise<void> => {
    setNotice('')
    setBusy(true)
    try {
      await fn()
    } catch (error) {
      const message = String(error)
      setNotice(
        message.includes('SCENARIO_NAME_TAKEN')
          ? t('名称已存在，请换一个名称保存。', 'Name taken. Choose a new name.')
          : message.includes('RECORDER_BUSY')
            ? t(
                '身份已有录制，请先处理单独录制的草稿。',
                'Review the existing recording for this identity first.'
              )
            : message
      )
    } finally {
      setBusy(false)
    }
  }
  const close = (): void => {
    if (busy) return
    if (dirty && !status && !window.confirm(t('放弃未保存的编辑？', 'Discard unsaved changes?')))
      return
    onClose()
  }
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    void window.api.teaching
      .library()
      .then(setLibrary)
      .catch((e) => setNotice(String(e)))
    return () => node.close()
  }, [])

  function changeRole(index: number, next: Row): void {
    const previous = roles[index]
    if (previous.label !== next.label && steps.length) {
      if (!roleKey(next.label) || roles.some((r, i) => i !== index && r.label === next.label)) {
        setNotice(
          t(
            '请使用唯一的角色名，可用中文、字母、数字、短横线和下划线。',
            'Use unique role names with letters, digits, hyphens or underscores.'
          )
        )
        return
      }
      setSteps(steps.map((s) => (s.role === previous.label ? { ...s, role: next.label } : s)))
    }
    setDirty(true)
    setRoles(roles.map((r, i) => (i === index ? next : r)))
  }
  function changeStep(i: number, next: ScenarioStep): void {
    setSteps(steps.map((s, index) => (index === i ? next : s)))
    setDirty(true)
  }
  function addStep(read: boolean): void {
    let index = steps.length + 1
    while (steps.some((s) => s.id === 'step' + index)) index++
    const previous = steps.at(-1)
    setSteps([
      ...steps,
      {
        id: 'step' + index,
        role: roles[0].label,
        dependsOn: previous ? [previous.id] : [],
        ...(read
          ? { commands: [{ name: 'get_text', args: { ref: '' }, as: 'value' }] }
          : { skillId: '' })
      }
    ])
    setDirty(true)
  }
  function move(index: number, by: number): void {
    const list = steps.slice()
    const [item] = list.splice(index, 1)
    list.splice(index + by, 0, item)
    setSteps(list)
    setDirty(true)
  }
  const title = status
    ? t('跨身份录制', 'Record across roles')
    : editing
      ? t('编辑场景', 'Edit scenario')
      : t('创建场景', 'Create scenario')
  const exportReady = !!name.trim() && validRoles && steps.length > 0 && !busy && json === undefined
  return (
    <dialog
      className="rec scenario-editor"
      ref={dialog}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <header>
        <strong>{title}</strong>
        <Button size="sm" variant="ghost" onClick={close} disabled={busy}>
          {status?.active ? t('收起', 'Minimize') : t('关闭', 'Close')}
        </Button>
      </header>
      <fieldset disabled={busy}>
        {status === undefined ? (
          <p>{t('正在读取…', 'Loading…')}</p>
        ) : status ? (
          <>
            <h3 className="rec-live">
              {status.active ? '● ' : ''}
              {status.name} · {status.count} / 100
            </h3>
            <p>
              {status.active
                ? t(
                    '按实际业务顺序切换身份，在网页上执行操作。完成后返回这里检查。',
                    'Switch roles and perform your workflow on their pages. Return here when done.'
                  )
                : t('录制已停止。', 'Recording stopped. ') + status.reason}
            </p>
            {Object.entries(status.roles).map(([role, id]) => (
              <div className="rec-step" key={role}>
                <div>
                  <b>{role}</b>
                  <small>{identities.find((i) => i.id === id)?.name}</small>
                </div>
                <Button
                  variant="outline"
                  onClick={() =>
                    act(async () => {
                      await window.api.identity.open(id)
                      onClose()
                    })
                  }
                >
                  {t('前往操作', 'Open page')}
                </Button>
              </div>
            ))}
            <footer>
              <Button
                variant="ghost"
                onClick={() =>
                  act(async () => {
                    if (
                      !window.confirm(
                        t('放弃所有角色的录制？', 'Discard the recording for all roles?')
                      )
                    )
                      return
                    await window.api.teaching.discard()
                    changed()
                    onClose()
                  })
                }
              >
                {t('放弃录制', 'Discard')}
              </Button>
              <Button
                onClick={() =>
                  act(async () => {
                    review(await window.api.teaching.stop())
                    changed()
                  })
                }
              >
                {status.active ? t('停止并检查', 'Stop & review') : t('检查步骤', 'Review steps')}
              </Button>
            </footer>
          </>
        ) : (
          <>
            <div className="rec-tools">
              <label className="teach-name">
                {t('场景名称', 'Scenario name')}
                <Input
                  maxLength={100}
                  value={name}
                  placeholder={t('例如，作者投稿与审核', 'e.g. Submit and review an article')}
                  onChange={(e) => {
                    setName(e.target.value)
                    setDirty(true)
                  }}
                />
              </label>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  act(async () => {
                    if (
                      dirty &&
                      !window.confirm(
                        t(
                          '用导入的内容替换当前草稿？',
                          'Replace this draft with the imported file?'
                        )
                      )
                    )
                      return
                    const draft = await window.api.teaching.import()
                    if (draft) {
                      review(draft)
                      setNotice(
                        t(
                          '已移除身份绑定。请检查所有站点、步骤并重新选择身份。',
                          'Bindings cleared. Review every domain and step, then bind local identities.'
                        )
                      )
                    }
                  })
                }
              >
                {t('导入场景', 'Import')}
              </Button>
            </div>
            <section>
              <div className="teach-line">
                <b>{t('角色与身份', 'Role bindings')}</b>
                {groups.length > 0 && (
                  <Select
                    label={t('筛选身份分组', 'Filter identities')}
                    value={group}
                    onChange={setGroup}
                    options={[
                      { value: '', label: t('全部分组', 'All groups') },
                      ...groups.map((value) => ({ value, label: value }))
                    ]}
                  />
                )}
              </div>
              {roles.map((row, i) => (
                <div className="teach-row" key={i}>
                  <Input
                    aria-label={t('角色名称', 'Role name')}
                    placeholder={t('角色名称', 'Role name')}
                    value={row.label}
                    maxLength={64}
                    onChange={(e) => changeRole(i, { ...row, label: e.target.value })}
                  />
                  <Select
                    value={row.identity}
                    label={t('选择身份', 'Select identity')}
                    options={[
                      { value: '', label: t('选择身份', 'Select identity') },
                      ...identities
                        .filter(
                          (item) =>
                            item.id === row.identity ||
                            (available.includes(item) && !assigned.has(item.id))
                        )
                        .map((item) => ({
                          value: item.id,
                          label: item.name + (item.isOpen ? '' : t(' · 未打开', ' · closed'))
                        }))
                    ]}
                    onChange={(identity) => changeRole(i, { label: row.label, identity })}
                  />
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t('移除角色', 'Remove role')}
                    disabled={roles.length === 1 || steps.some((s) => s.role === row.label)}
                    onClick={() => {
                      setRoles(roles.filter((_, j) => j !== i))
                      setDirty(true)
                    }}
                  >
                    <X />
                  </Button>
                </div>
              ))}
              <div className="rec-tools">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={roles.length >= 16}
                  onClick={() => {
                    setRoles([
                      ...roles,
                      { identity: '', label: t('角色', 'role') + (roles.length + 1) }
                    ])
                    setDirty(true)
                  }}
                >
                  <Plus />
                  {t('添加角色', 'Add role')}
                </Button>
                {!steps.length && (
                  <Button
                    size="sm"
                    disabled={!name.trim() || !ready}
                    onClick={() =>
                      act(async () => {
                        await window.api.teaching.start(
                          name,
                          Object.fromEntries(roles.map((r) => [r.label, r.identity]))
                        )
                        changed()
                        onClose()
                      })
                    }
                  >
                    <CircleDot />
                    {t('开始跨身份录制', 'Start recording')}
                  </Button>
                )}
              </div>
              {!steps.length && (
                <small>
                  {t(
                    '先在工作台打开各身份的起始网页，再填写名称并绑定角色。只录制所选身份的网页操作，最多 15 分钟、100 步。输入值会替换成参数。',
                    'Open the starting pages in Workspace. Name your scenario and bind the roles. Only the selected identities are recorded, for up to 15 minutes or 100 actions. Values become parameters.'
                  )}
                </small>
              )}
              {!validRoles && (
                <p className="rec-notice">
                  {t(
                    '角色名必须唯一，仅限文字、数字、短横线和下划线。',
                    'Use unique names with letters, numbers, hyphens or underscores.'
                  )}
                </p>
              )}
            </section>
            <div className="rec-tools">
              <h3>
                {t('执行步骤', 'Steps')} · {steps.length}
              </h3>
              <Button
                disabled={!validRoles || !steps.length}
                size="sm"
                variant="ghost"
                onClick={() => {
                  if (json === undefined) setJson(JSON.stringify(steps, null, 2))
                  else setJson(undefined)
                }}
              >
                {json === undefined
                  ? t('编辑 JSON', 'Edit JSON')
                  : t('放弃 JSON 修改', 'Discard JSON changes')}
              </Button>
            </div>
            {json !== undefined ? (
              <>
                <textarea
                  rows={14}
                  aria-label="Steps JSON"
                  value={json}
                  spellCheck={false}
                  onChange={(e) => {
                    setJson(e.target.value)
                    setDirty(true)
                  }}
                />
                <Button
                  size="sm"
                  onClick={() =>
                    act(async () => {
                      const draft = { ...graph(), steps: JSON.parse(json) }
                      await window.api.teaching.validate(draft)
                      setSteps(draft.steps)
                      setJson(undefined)
                    })
                  }
                >
                  {t('校验并应用', 'Validate & apply')}
                </Button>
              </>
            ) : (
              <>
                {steps.length > 0 && (
                  <p>
                    {t(
                      '步骤按依赖执行。用 ${input.name} 表示运行时参数，或用 ${step1.value} 引用直接前置步骤的读取结果。',
                      'Steps run in dependency order. Use ${input.name} for a runtime input or ${step1.value} for a direct dependency’s output.'
                    )}
                  </p>
                )}
                {steps.map((step, i) => (
                  <StepRow
                    key={step.id}
                    {...{ step, i, steps, roles, library, drafts, t }}
                    change={(next) => changeStep(i, next)}
                    move={(by) => move(i, by)}
                    remove={() => {
                      setSteps(
                        steps
                          .filter((_, j) => i !== j)
                          .map((s) => ({
                            ...s,
                            dependsOn: s.dependsOn?.filter((id) => id !== step.id)
                          }))
                      )
                      setDirty(true)
                    }}
                  />
                ))}
                <div className="teach-actions">
                  <Button
                    disabled={!validRoles || steps.length >= 100}
                    variant="outline"
                    size="sm"
                    onClick={() => addStep(false)}
                  >
                    <Plus />
                    {t('调用技能', 'Run skill')}
                  </Button>
                  <Button
                    disabled={!validRoles || steps.length >= 100}
                    variant="outline"
                    size="sm"
                    onClick={() => addStep(true)}
                  >
                    <Plus />
                    {t('读取页面数据', 'Read page data')}
                  </Button>
                </div>
              </>
            )}
            <p>
              {t(
                '保存前核对每个角色、域名和操作。导出会移除身份绑定，但保留技能和定位信息。不要包含隐私数据。',
                'Review all roles, domains and actions. Exports remove identity bindings but include skills and selectors. Exclude private information.'
              )}
            </p>
            <footer>
              <Button
                variant="outline"
                disabled={!exportReady}
                onClick={() =>
                  act(async () => {
                    if (await window.api.teaching.export(bundle()))
                      setNotice(t('已导出场景和技能。', 'Scenario and skills exported.'))
                  })
                }
              >
                {t('导出 JSON', 'Export JSON')}
              </Button>
              <Button
                disabled={!exportReady || !bound}
                onClick={() =>
                  act(async () => {
                    const saved = await window.api.teaching.save(bundle(), editing)
                    onSave(saved)
                    onClose()
                  })
                }
              >
                {drafts.length
                  ? t('保存场景和技能', 'Save scenario & skills')
                  : editing && editing !== name.trim()
                    ? t('另存为新场景', 'Save as new scenario')
                    : t('保存场景', 'Save scenario')}
              </Button>
            </footer>
          </>
        )}
      </fieldset>
      {notice && (
        <p className="rec-notice" role="alert">
          {notice}
        </p>
      )}
    </dialog>
  )
}
