import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { RecordedStep, ReplayResult, Skill, SkillSummary } from '../../shared/recording'
import './assets/recorder.css'

interface Status {
  active: boolean
  count: number
  draft: boolean
  reason?: string
}

export default function Recorder({
  identity,
  lang
}: {
  identity: string
  lang: 'zh' | 'en'
}): React.JSX.Element {
  const t = (zh: string, en: string): string => (lang === 'zh' ? zh : en)
  const [status, setStatus] = useState<Status>({ active: false, count: 0, draft: false })
  const [library, setLibrary] = useState<SkillSummary[]>([])
  const [draft, setDraft] = useState<Skill>()
  const [values, setValues] = useState<Record<string, string>>({})
  const [selected, setSelected] = useState<SkillSummary>()
  const [result, setResult] = useState<ReplayResult>()
  const [from, setFrom] = useState(1)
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
    if (!status.active) return
    const timer = setInterval(poll, 1200)
    return () => clearInterval(timer)
  }, [sync, status.active])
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
  const edit = (i: number, changes: Partial<RecordedStep>): void => {
    if (draft)
      setDraft({ ...draft, steps: draft.steps.map((s, j) => (i === j ? { ...s, ...changes } : s)) })
  }
  const actions = {
    click: t('点击', 'Click'),
    enter: t('按回车', 'Enter'),
    fill: t('填写', 'Fill'),
    select: t('选择', 'Select'),
    manual: t('交给用户', 'User action')
  }
  const run = async (): Promise<void> => {
    const output = await invoke<ReplayResult>('run_skill', {
      skillId: selected?.skillId,
      params: values,
      from
    })
    setResult(output)
    if (output.failedAt) setFrom(output.failedAt)
    if (output.ok) setValues({})
  }
  return (
    <>
      <button className={'rec-trigger' + (status.active ? ' rec-live' : '')} onClick={open}>
        {status.active
          ? '● ' + t('录制中', 'Recording') + ' · ' + status.count
          : status.draft
            ? t('查看录制', 'Review recording')
            : t('录制与技能', 'Skills')}
      </button>
      {createPortal(
        <dialog
          className="rec"
          ref={modal}
          onClose={() => {
            setVisible(false)
            setValues({})
          }}
          aria-label={t('录制与技能', 'Skill recorder')}
        >
          {visible && (
            <>
              <header>
                <strong>
                  {draft
                    ? t('检查并保存', 'Review & save')
                    : selected
                      ? t('回放技能', 'Run skill')
                      : status.draft
                        ? t('录制操作', 'Record actions')
                        : t('录制与技能', 'Skill recorder')}
                </strong>
                <button className="ghost" onClick={() => modal.current?.close()}>
                  {status.active ? t('收起', 'Minimize') : t('关闭', 'Close')}
                </button>
              </header>
              <fieldset disabled={busy}>
                {draft ? (
                  <>
                    <p>
                      {t(
                        '为技能命名。输入值已替换为参数，回放时再填写。保存后，其他身份和已连接的 Agent 可以使用这份技能。',
                        'Name this skill. Enter values at run time. Saved skills are shared across identities and connected agents.'
                      )}
                    </p>
                    <label>
                      {t('技能名称', 'Name')}
                      <input
                        value={draft.title}
                        maxLength={80}
                        placeholder={t(
                          '例如：搜索产品并导出结果',
                          'e.g. Search products and export results'
                        )}
                        onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                      />
                    </label>
                    <label>
                      {t('用途与成功条件', 'Purpose and success criteria')}
                      <input
                        value={draft.description}
                        maxLength={500}
                        placeholder={t(
                          '例如：下载完成后检查文件',
                          'e.g. Verify the downloaded file'
                        )}
                        onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                      />
                    </label>
                    <p>
                      {t(
                        '起始页已移除查询参数和动态路径，请核对。',
                        'Check the start page. Query strings and dynamic paths are removed.'
                      )}{' '}
                      <code>{draft.startUrl}</code>
                    </p>
                    {!draft.steps.length && (
                      <p>
                        {t(
                          '没有可回放的步骤。请重新录制主页面中的按钮或表单。',
                          'No supported actions found. Record buttons or forms on the main page.'
                        )}
                      </p>
                    )}
                    {draft.steps.map((s, i) => (
                      <div className="rec-step" key={i}>
                        <div>
                          <b>
                            {i + 1} · {actions[s.action]} {s.label}
                          </b>
                          <small>{s.origin}</small>
                        </div>
                        {s.param !== undefined && (
                          <label>
                            {t('参数名', 'Parameter')}
                            <input
                              maxLength={40}
                              value={s.param}
                              onChange={(e) => edit(i, { param: e.target.value })}
                            />
                          </label>
                        )}
                        <button
                          className="ghost"
                          onClick={() =>
                            setDraft({ ...draft, steps: draft.steps.filter((_, j) => j !== i) })
                          }
                        >
                          {t('移除', 'Remove')}
                        </button>
                        {s.selector && (
                          <details>
                            <summary>{t('定位方式', 'CSS selector')}</summary>
                            <input
                              aria-label="CSS"
                              value={s.selector}
                              onChange={(e) => edit(i, { selector: e.target.value })}
                            />
                          </details>
                        )}
                      </div>
                    ))}
                    <footer>
                      <button
                        onClick={() => {
                          if (window.confirm(t('放弃本次编辑？', 'Discard these edits?')))
                            setDraft(undefined)
                        }}
                      >
                        {t('放弃', 'Discard')}
                      </button>
                      {draft.skillId && (
                        <button
                          onClick={() =>
                            setDraft({ ...draft, skillId: '', title: draft.title + ' (2)' })
                          }
                        >
                          {t('另存副本', 'Duplicate')}
                        </button>
                      )}
                      <button
                        className="primary"
                        disabled={
                          !draft.title.trim() ||
                          !draft.steps.length ||
                          draft.steps.some((s) => s.param === '')
                        }
                        onClick={() =>
                          perform(async () => {
                            await invoke('record_save', { skill: draft })
                            setDraft(undefined)
                            await refresh()
                            setNotice(t('已保存至技能库。', 'Saved to the library.'))
                          })
                        }
                      >
                        {t('保存技能', 'Save skill')}
                      </button>
                    </footer>
                  </>
                ) : selected ? (
                  <>
                    <h3>{selected.title}</h3>
                    <p>{selected.description}</p>
                    <p>
                      {t(
                        '确认正在使用正确的账号。请勿输入密码、验证码或其他机密信息。选择下拉项时填写选项的 value。',
                        'Check the account first. Never enter credentials or codes. For dropdowns use the option value.'
                      )}
                    </p>
                    {selected.params.map((name) => (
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
                        max={selected.count}
                        onChange={(e) => {
                          setFrom(Number(e.target.value))
                          setResult(undefined)
                        }}
                      />
                    </label>
                    <p>
                      {from === 1
                        ? t('将从技能起始页执行。', 'Starts at the recorded URL.')
                        : t(
                            '将从当前页面继续，请先核对已完成的操作，避免重复提交。',
                            'Continues from the current page. Verify previous actions to avoid duplicate submissions.'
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
                              result.reason
                            : t('已取消', 'Cancelled')}
                      </p>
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
                      {result?.failedAt && result.failedAt < selected.count && (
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
                          from > selected.count ||
                          selected.params.some((k) => !values[k])
                        }
                        onClick={() => perform(run)}
                      >
                        {t('检查并执行', 'Review & run')}
                      </button>
                    </footer>
                  </>
                ) : status.draft ? (
                  <>
                    <h3 className="rec-live">
                      {status.active ? '● ' : ''}
                      {t('已记录 ' + status.count + ' 步', status.count + ' steps captured')}
                    </h3>
                    <p>
                      {status.active
                        ? t(
                            '切换到刚才的标签页，像平常一样操作。完成后回到这里停止录制，最长 15 分钟、100 步。',
                            'Work in the original tab. Come back here to stop. Limit 15 minutes or 100 steps.'
                          )
                        : t('录制已停止。', 'Recording stopped.') + ' ' + status.reason}
                    </p>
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
                  <>
                    <section>
                      <h3>{t('示范一次，下次直接回放', 'Show it once, run it again')}</h3>
                      <p>
                        {t(
                          '先打开此身份的起始网页。开始录制后，在同一标签页点击按钮、填写表单，最后回来命名保存。',
                          'Open the starting page for this identity. Record clicks and forms in the same tab, then return here to name and save.'
                        )}
                      </p>
                      <p>
                        {t(
                          '不记录输入值。仅支持主页面，不含弹窗、iframe、拖拽。',
                          'Input values are never recorded. Main page only. Popups, iframes and dragging are excluded.'
                        )}
                      </p>
                      <button
                        className="primary"
                        onClick={() =>
                          perform(async () => {
                            await invoke('record_start')
                            await sync()
                          })
                        }
                      >
                        {t('开始录制', 'Start recording')}
                      </button>
                    </section>
                    <h3>
                      {t('本地技能库', 'Local library')} · {library.length}
                    </h3>
                    {library.map((skill) => (
                      <div className="rec-step" key={skill.skillId}>
                        <div>
                          <b>{skill.title}</b>
                          <small>
                            {skill.count} {t('步', 'steps')} · {skill.description}
                          </small>
                        </div>
                        <button
                          onClick={() => {
                            setSelected(skill)
                            setValues({})
                            setFrom(1)
                            setResult(undefined)
                            setNotice('')
                          }}
                        >
                          {t('回放', 'Run')}
                        </button>
                        <button
                          onClick={() =>
                            perform(async () =>
                              setDraft(await invoke<Skill>('get_skill', { skillId: skill.skillId }))
                            )
                          }
                        >
                          {t('编辑', 'Edit')}
                        </button>
                        <button
                          onClick={() =>
                            perform(async () => {
                              const output = await invoke<{ saved: boolean }>('record_export', {
                                skillId: skill.skillId
                              })
                              if (output.saved) setNotice(t('已导出 SKILL.md', 'Exported SKILL.md'))
                            })
                          }
                        >
                          {t('导出', 'Export')}
                        </button>
                        <button
                          className="danger"
                          onClick={() =>
                            perform(async () => {
                              if (
                                !window.confirm(
                                  t('删除技能？', 'Delete this skill?') + ' ' + skill.title
                                )
                              )
                                return
                              await invoke('record_delete', { skillId: skill.skillId })
                              await refresh()
                            })
                          }
                        >
                          {t('删除', 'Delete')}
                        </button>
                      </div>
                    ))}
                  </>
                )}
              </fieldset>
              {(busy || notice) && (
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
