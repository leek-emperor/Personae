import { RecordingTab, RecordingTabs } from './RecordingTab'
import { SkillProposal } from './SkillProposal'
import { useState } from 'react'
import { isSuccessSelector, type Skill, type RecordedStep } from '../../shared/recording'
import type { Invoke, Perform, Translate } from './SkillLibrary'

export function SkillEditor({
  draft,
  setDraft,
  t,
  invoke,
  perform,
  refresh,
  setNotice
}: {
  draft: Skill
  setDraft: (value?: Skill) => void
  t: Translate
  invoke: Invoke
  perform: Perform
  refresh: () => Promise<void>
  setNotice: (text: string) => void
}): React.JSX.Element {
  const [match, setMatch] = useState<{ step: RecordedStep; message: string }>()
  const [undo, setUndo] = useState<RecordedStep[]>()
  function move(index: number, by: number): void {
    const steps = [...draft.steps]
    const [item] = steps.splice(index, 1)
    steps.splice(index + by, 0, item)
    setDraft({ ...draft, steps })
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
  return (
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
          placeholder={t('例如：搜索产品并导出结果', 'e.g. Search products and export results')}
          onChange={(e) => setDraft({ ...draft, title: e.target.value })}
        />
      </label>
      <label>
        {t('用途与成功条件', 'Purpose and success criteria')}
        <input
          value={draft.description}
          maxLength={500}
          placeholder={t('例如：下载完成后检查文件', 'e.g. Verify the downloaded file')}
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
      <RecordingTabs steps={draft.steps} t={t} />
      <SkillProposal
        key={draft.skillId}
        draft={draft}
        t={t}
        invoke={invoke}
        perform={perform}
        notify={setNotice}
        apply={(skill) => {
          setUndo(undefined)
          setMatch(undefined)
          setDraft(skill)
        }}
      />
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
              <RecordingTab step={s} t={t} />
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
          <button title={t('上移', 'Move up')} disabled={!i} onClick={() => move(i, -1)}>
            ↑
          </button>
          <button
            title={t('下移', 'Move down')}
            disabled={i === draft.steps.length - 1}
            onClick={() => move(i, 1)}
          >
            ↓
          </button>
          <button
            className="ghost"
            onClick={() => {
              setUndo(draft.steps)
              setDraft({ ...draft, steps: draft.steps.filter((_, j) => j !== i) })
            }}
          >
            {t('移除', 'Remove')}
          </button>
          {s.action !== 'manual' && (
            <details>
              <summary>
                {t('定位方式与成功条件', 'Target and success condition')}
                {s.successSelector && ' · ' + s.successSelector}
              </summary>
              <input
                aria-label="CSS"
                value={s.selector}
                onChange={(e) => edit(i, { selector: e.target.value })}
              />
              <button
                onClick={() =>
                  perform(async () => {
                    const result = await invoke<string>('record_inspect', { step: s })
                    setMatch({
                      step: s,
                      message:
                        result === 'OK'
                          ? t(
                              '已定位到唯一控件，未执行动作。',
                              'One matching control. No action performed.'
                            )
                          : t('请核对当前网页和定位方式。', 'Check page and selector. ') +
                            ' ' +
                            result
                    })
                  })
                }
              >
                {t('在当前页检查定位', 'Check on current page')}
              </button>
              {match?.step === s && <small role="status">{match.message}</small>}
              <label>
                {t(
                  '操作后应出现的元素（可选）',
                  'Element that should appear after this action (optional)'
                )}
                <input
                  value={s.successSelector ?? ''}
                  onChange={(e) => edit(i, { successSelector: e.target.value || undefined })}
                  autoComplete="off"
                  maxLength={82}
                  placeholder="#results"
                  aria-invalid={!!s.successSelector && !isSuccessSelector(s.successSelector)}
                />
              </label>
              {s.successSelector && !isSuccessSelector(s.successSelector) ? (
                <small role="alert">
                  {t(
                    '请使用 #标识、.类名或 [data-testid="done"]，仅限英文标识，不含敏感数据。',
                    'Use #id, .class or [data-testid="done"] with a public, non-sensitive identifier.'
                  )}
                </small>
              ) : (
                <small>
                  {t(
                    '例如保存后才显示的 .saved。仅检查同一页，10 秒内未出现唯一匹配就停止。',
                    'For example, .saved appears after saving. Replay stops unless exactly one new match appears in the same document within 10 seconds.'
                  )}
                </small>
              )}
            </details>
          )}
        </div>
      ))}
      {undo && (
        <button
          onClick={() => {
            setDraft({ ...draft, steps: undo })
            setUndo(undefined)
          }}
        >
          {t('撤销上次移除', 'Undo removal')}
        </button>
      )}
      <footer>
        <small>{t('自动保存到本机草稿', 'Draft saved locally')}</small>
        <button
          onClick={() => {
            if (window.confirm(t('放弃本次编辑？', 'Discard these edits?'))) setDraft(undefined)
          }}
        >
          {t('放弃', 'Discard')}
        </button>
        {draft.skillId && (
          <button onClick={() => setDraft({ ...draft, skillId: '', title: draft.title + ' (2)' })}>
            {t('另存副本', 'Duplicate')}
          </button>
        )}
        <button
          className="primary"
          disabled={
            !draft.title.trim() ||
            !draft.steps.length ||
            draft.steps.some(
              (s) =>
                s.param === '' ||
                (s.successSelector !== undefined && !isSuccessSelector(s.successSelector))
            )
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
  )
}
