import { RecordingTab, RecordingTabs } from './RecordingTab'
import { SkillEditor } from './SkillEditor'
import { SkillLibrary } from './SkillLibrary'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { RecordedStep, ReplayResult, Skill, SkillSummary } from '../../shared/recording'
import './assets/recorder.css'

interface Status {
  active: boolean
  count: number
  draft: boolean
  grouped?: boolean
  reason?: string
  preview?: RecordedStep[]
  progress?: { step: number; total: number; stopped: boolean }
}

export default function Recorder({
  identity,
  identityName,
  lang
}: {
  identity: string
  identityName?: string
  lang: 'zh' | 'en'
}): React.JSX.Element {
  const t = (zh: string, en: string): string => (lang === 'zh' ? zh : en)
  const [status, setStatus] = useState<Status>({ active: false, count: 0, draft: false })
  const [library, setLibrary] = useState<SkillSummary[]>([])
  const draftKey = 'personae.recording.' + identity
  const [draft, updateDraft] = useState<Skill | undefined>(() => {
    try {
      return JSON.parse(localStorage.getItem(draftKey) || 'null') ?? undefined
    } catch {
      return undefined
    }
  })
  const setDraft = (value?: Skill): void => {
    updateDraft(value)
    try {
      if (value)
        localStorage.setItem(
          draftKey,
          JSON.stringify({
            title: value.title,
            description: value.description,
            skillId: value.skillId,
            startUrl: value.startUrl,
            steps: value.steps
          })
        )
      else localStorage.removeItem(draftKey)
    } catch {
      setNotice(
        t('本机草稿空间不足，请及时保存。', 'Draft storage unavailable. Save your changes.')
      )
    }
  }
  const [values, setValues] = useState<Record<string, string>>({})
  const [selected, setSelected] = useState<Skill>()
  const [result, setResult] = useState<ReplayResult>()
  const [playing, setPlaying] = useState(false)
  const [from, setFrom] = useState(1)
  const params = [
    ...new Set(selected?.steps.slice(from - 1).flatMap((s) => (s.param ? [s.param] : [])) ?? [])
  ]
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [visible, setVisible] = useState(false)
  const modal = useRef<HTMLDialogElement>(null)
  const invoke = useCallback(
    <T,>(name: string, args: Record<string, unknown> = {}): Promise<T> =>
      window.api.command<T>(name, { identity, lang, ...args }),
    [identity, lang]
  )
  const sync = useCallback(async (): Promise<void> => {
    const info = await invoke<Status>('record_status')
    setStatus(info)
  }, [invoke])
  useEffect(() => {
    const poll = (): void => {
      void sync().catch((e) => setNotice(String(e)))
    }
    poll()
    if (!status.active && !playing) return
    const timer = setInterval(poll, playing ? 350 : 900)
    return () => clearInterval(timer)
  }, [sync, status.active, playing])
  const perform = async (fn: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setNotice('')
    try {
      await fn()
    } catch (e) {
      const msg = String(e)
      setNotice(
        /OPEN_WEBSITE_FIRST|NOT_OPEN|not open|未打开|WINDOW_CLOSED|IDENTITY_CLOSED/i.test(msg)
          ? t(
              '请先打开此身份的网页，然后重试。',
              'Open this identity on a website first, then retry.'
            )
          : msg.includes('INVALID_SUCCESS_SELECTOR')
            ? t(
                '成功条件无效，请使用 #results 或 .saved 等公开的标识。',
                'Invalid success condition. Use a public marker such as #results or .saved.'
              )
            : msg.includes('INVALID_PARAMETER')
              ? t(
                  '参数名请以字母、中文或下划线开头，最多 40 个字符。',
                  'Use letters, numbers, underscores or hyphens. Begin with a letter or underscore. Max 40 characters.'
                )
              : msg
      )
    } finally {
      setBusy(false)
    }
  }
  const refresh = async (): Promise<void> => setLibrary(await invoke<SkillSummary[]>('list_skills'))
  const open = (): void => {
    modal.current?.showModal()
    setVisible(true)
    void perform(async () => {
      await sync()
      await refresh()
    })
  }
  const actions = {
    click: t('点击', 'Click'),
    enter: t('按回车', 'Enter'),
    fill: t('填写', 'Fill'),
    select: t('选择', 'Select'),
    manual: t('交给用户', 'User action')
  }
  const run = async (): Promise<void> => {
    setPlaying(true)
    setResult(undefined)
    try {
      const output = await invoke<ReplayResult>('run_skill', {
        skillId: selected?.skillId,
        params: values,
        from
      })
      setResult(output)
      if (output.failedAt) setFrom(output.failedAt)
      if (output.ok) {
        setValues({})
        setFrom(1)
      }
    } finally {
      setPlaying(false)
    }
  }
  const editing = !!draft
  const multiTab = selected?.steps.some((step) => (step.tab ?? 1) > 1)
  useEffect(() => {
    if (visible) modal.current?.scrollTo(0, 0)
  }, [visible, selected, editing, status.draft])
  return (
    <>
      <button className={'rec-trigger' + (status.active ? ' rec-live' : '')} onClick={open}>
        {status.active
          ? '● ' + t('录制中', 'Recording') + ' · ' + status.count
          : status.draft || draft
            ? t('查看录制', 'Review recording')
            : t('录制与技能', 'Skills')}
      </button>
      {createPortal(
        <dialog
          className="rec"
          ref={modal}
          onCancel={(e) => {
            if (playing) e.preventDefault()
          }}
          onClose={() => {
            setVisible(false)
            setValues({})
          }}
          aria-label={t('录制与技能', 'Skill recorder')}
        >
          {visible && (
            <>
              <header>
                <div>
                  <small>{identityName || identity}</small>
                  <strong>
                    {draft
                      ? t('检查并保存', 'Review & save')
                      : selected
                        ? t('回放技能', 'Run skill')
                        : status.draft
                          ? t('录制操作', 'Record actions')
                          : t('录制与技能', 'Skill recorder')}
                  </strong>
                </div>
                <button disabled={playing} className="ghost" onClick={() => modal.current?.close()}>
                  {status.active ? t('收起', 'Minimize') : t('关闭', 'Close')}
                </button>
              </header>
              {busy && playing && (
                <section role="status">
                  <div className="rec-tools">
                    <b>
                      {status.progress?.step
                        ? t('正在执行', 'Running') +
                          ' ' +
                          status.progress.step +
                          ' / ' +
                          status.progress.total
                        : t('等待本地确认', 'Waiting for confirmation')}
                    </b>
                    <button
                      onClick={() => void invoke('record_halt').catch((e) => setNotice(String(e)))}
                    >
                      {t('停止回放', 'Stop replay')}
                    </button>
                  </div>
                  <progress value={status.progress?.step || 0} max={status.progress?.total || 1} />
                </section>
              )}
              <fieldset disabled={busy}>
                {draft ? (
                  <SkillEditor
                    draft={draft}
                    setDraft={setDraft}
                    t={t}
                    invoke={invoke}
                    perform={perform}
                    refresh={refresh}
                    setNotice={setNotice}
                  />
                ) : selected ? (
                  <>
                    <h3>{selected.title}</h3>
                    <p>{selected.description}</p>
                    <code>{selected.startUrl}</code>
                    <RecordingTabs steps={selected.steps} t={t} />
                    <details className="rec-plan">
                      <summary>
                        {t('查看执行步骤', 'Preview actions')} · {selected.steps.length}
                      </summary>
                      {selected.steps.map((step, i) => (
                        <p key={i} className={i + 1 === from ? 'rec-current' : ''}>
                          <RecordingTab step={step} t={t} />
                          {i + 1}. {actions[step.action]}{' '}
                          {step.param || step.label || step.selector} · {step.origin}
                          {step.successSelector && (
                            <small>
                              {t('等待出现 ', 'Wait for ')}
                              <code>{step.successSelector}</code>
                            </small>
                          )}
                        </p>
                      ))}
                    </details>
                    <p>
                      {t(
                        '确认正在使用正确的账号。请勿输入密码、验证码或其他机密信息。选择下拉项时填写选项的 value。',
                        'Check the account first. Never enter credentials or codes. For dropdowns use the option value.'
                      )}
                    </p>
                    {params.map((name) => (
                      <label key={name}>
                        {name}
                        <input
                          autoComplete="off"
                          value={values[name] ?? ''}
                          onChange={(e) => setValues({ ...values, [name]: e.target.value })}
                        />
                      </label>
                    ))}
                    <label>
                      {t('从第几步开始', 'Start at step')}
                      <input
                        type="number"
                        value={from}
                        min={1}
                        max={selected.steps.length}
                        onChange={(e) => {
                          setFrom(Number(e.target.value))
                          setResult(undefined)
                        }}
                      />
                    </label>
                    <p>
                      {multiTab && selected.steps[from - 1] && (
                        <RecordingTab step={selected.steps[from - 1]} t={t} />
                      )}
                      {from === 1
                        ? t('将从技能起始页执行。', 'Starts at the recorded URL.')
                        : multiTab
                          ? t(
                              '跨标签页续播需要保留上次回放的标签页。请先核对已完成的操作，避免重复提交。',
                              'Keep the tabs from the last run open to resume. Verify previous actions to avoid duplicate submissions.'
                            )
                          : t(
                              '请保留上次回放的页面，核对已完成的操作，避免重复提交。',
                              'Keep the previous replay tab open and check completed actions before resuming.'
                            )}
                    </p>
                    {result && (
                      <p role="status">
                        {result.ok
                          ? t('已执行，请核对页面结果。', 'Actions dispatched. Verify the result.')
                          : result.failedAt
                            ? t(
                                '暂停于第 ' +
                                  result.failedAt +
                                  ' 步。请检查页面，处理后重试或跳至下一步。',
                                'Stopped at step ' +
                                  result.failedAt +
                                  '. Check the page, then retry or advance.'
                              ) +
                              ' ' +
                              explain(result.reason || '', t)
                            : t('已取消', 'Cancelled')}
                      </p>
                    )}
                    {result?.failedAt && (
                      <button
                        onClick={() =>
                          void perform(async () => {
                            await window.api.identity.open(identity)
                          })
                        }
                      >
                        {t('前往处理', 'Open page')}
                      </button>
                    )}
                    <footer>
                      <button
                        onClick={() => {
                          setSelected(undefined)
                          setValues({})
                          setResult(undefined)
                        }}
                      >
                        {t('返回', 'Back')}
                      </button>
                      {result?.failedAt && result.failedAt < selected.steps.length && (
                        <button
                          onClick={() => {
                            setFrom(result.failedAt! + 1)
                            setResult(undefined)
                          }}
                        >
                          {t('此步已手动完成', 'Completed manually')}
                        </button>
                      )}
                      <button
                        className="primary"
                        disabled={
                          !Number.isInteger(from) ||
                          from < 1 ||
                          from > selected.steps.length ||
                          params.some((k) => !values[k])
                        }
                        onClick={() => perform(run)}
                      >
                        {t('检查并执行', 'Review & run')}
                      </button>
                    </footer>
                  </>
                ) : status.grouped ? (
                  <p>
                    {t(
                      '这是跨身份录制，请返回场景工作台停止并检查所有角色的步骤。',
                      'Recording across roles. Return to the scenario workspace to stop and review actions for all roles.'
                    )}
                  </p>
                ) : status.draft ? (
                  <>
                    <h3 className="rec-live" aria-live="polite">
                      {status.active ? '● ' : ''}
                      {t('已记录 ' + status.count + ' 步', status.count + ' steps captured')}
                    </h3>
                    <p>
                      {status.active
                        ? t(
                            '在此身份内打开或切换标签页即可继续录制。完成后点击下方「停止并检查」。最多 15 分钟、100 步。',
                            'Open or switch tabs within this identity. Choose Stop & review below when done. Limit 15 minutes or 100 steps.'
                          )
                        : t('录制已停止。', 'Recording stopped.') + ' ' + status.reason}
                    </p>
                    <progress value={status.count} max={100} />
                    {status.preview?.map((step, i) => (
                      <div className="rec-step" key={i}>
                        <RecordingTab step={step} t={t} />
                        {status.count - (status.preview?.length ?? 0) + i + 1} ·{' '}
                        {actions[step.action]} {step.param || step.label}{' '}
                        <small>{step.origin}</small>
                      </div>
                    ))}
                    <footer>
                      <button
                        onClick={() =>
                          perform(async () => {
                            if (!window.confirm(t('丢弃本次录制？', 'Discard this recording?')))
                              return
                            await invoke('record_cancel')
                            await sync()
                          })
                        }
                      >
                        {t('取消录制', 'Discard')}
                      </button>
                      <button
                        className="primary"
                        onClick={() =>
                          perform(async () => {
                            setDraft(await invoke<Skill>('record_stop'))
                            await sync()
                          })
                        }
                      >
                        {status.active
                          ? t('停止并检查', 'Stop & review')
                          : t('检查步骤', 'Review steps')}
                      </button>
                    </footer>
                  </>
                ) : (
                  <SkillLibrary
                    library={library}
                    invoke={invoke}
                    t={t}
                    notify={setNotice}
                    perform={perform}
                    refresh={refresh}
                    review={setDraft}
                    start={() =>
                      void perform(async () => {
                        await invoke('record_start')
                        await sync()
                        await window.api.identity.open(identity)
                      })
                    }
                    play={(skill) => {
                      setSelected(skill)
                      setResult(undefined)
                      setFrom(1)
                      setValues({})
                    }}
                  />
                )}
              </fieldset>
              {((busy && !playing) || notice) && (
                <p className="rec-notice" role="status">
                  {busy ? t('处理中…', 'Working…') : notice}
                </p>
              )}
            </>
          )}
        </dialog>,
        document.body
      )}
    </>
  )
}

function explain(reason: string, t: (zh: string, en: string) => string): string {
  switch (reason) {
    case 'MANUAL_STEP':
      return t('请在网页中手动操作。', 'Complete this step on the page.')
    case 'TAB_CHANGED':
      return t(
        '执行中切换了标签页。请核对已完成的操作。',
        'The active tab changed. Check completed actions.'
      )
    case 'TAB_MISSING':
      return t(
        '找不到上次回放的标签页。请先核对已完成的操作，确认安全后再从头开始。',
        'A tab from the last run is missing. Review previous actions before restarting.'
      )
    case 'POPUP_MISSING':
      return t(
        '未检测到新页面，请检查上一步或弹窗拦截设置。',
        'No new tab appeared. Check the preceding action and popup settings.'
      )
    case 'TAB_AMBIGUOUS':
      return t(
        '多个标签页匹配，请核对并保留正确的页面。',
        'Several tabs match. Check which page to keep.'
      )
    case 'WRONG_ORIGIN':
      return t('请核对网站域名。', 'Check the website origin.')
    case 'RESULT_ALREADY_VISIBLE':
      return t(
        '操作前已显示成功标记，本步未执行。请检查条件。',
        'The marker was already visible. This action was skipped. Check the condition.'
      )
    case 'RESULT_UNVERIFIED':
      return t(
        '未能确认成功条件。操作可能已生效，请先核对页面，避免重复提交。',
        'The result could not be verified. Check whether the action succeeded before retrying.'
      )
    case 'DIALOG_INTERRUPTED':
      return t(
        '网页出现对话框，请先处理并核对已完成的操作。',
        'Handle the page dialog and check completed actions.'
      )
    case 'VERIFY_PAGE':
      return t(
        '请先检查操作是否生效，避免重复提交。',
        'Verify the previous action before retrying.'
      )
    case 'STOPPED':
      return t('已停止。', 'Replay stopped.')
    case 'TARGET_CHANGED':
    case 'TARGET_MISSING':
    case 'AMBIGUOUS_TARGET':
      return t(
        '无法唯一定位原控件，请检查页面或修改定位方式。',
        'Check the original control or edit its selector.'
      )
    default:
      return reason
  }
}
