import { useState } from 'react'
import type { Skill, SkillSummary } from '../../shared/recording'

export type Translate = (zh: string, en: string) => string
export type Invoke = <T>(name: string, args?: Record<string, unknown>) => Promise<T>
export type Perform = (fn: () => Promise<void>) => Promise<void>

export function SkillLibrary({
  t,
  library,
  invoke,
  perform,
  refresh,
  notify,
  review,
  play,
  start
}: {
  t: Translate
  library: SkillSummary[]
  invoke: Invoke
  perform: Perform
  refresh: () => Promise<void>
  notify: (text: string) => void
  review: (skill: Skill) => void
  play: (skill: Skill) => void
  start: () => void
}): React.JSX.Element {
  const [query, setQuery] = useState('')
  const visible = library.filter((s) =>
    [s.title, s.description, ...s.params]
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase())
  )
  const exportFile = (id: string, format: string): void => {
    void perform(async () => {
      const out = await invoke<{ saved: boolean }>('record_export', { skillId: id, format })
      if (out.saved) notify(t('导出成功', 'Export complete'))
    })
  }
  return (
    <>
      <section className="rec-tour">
        <h3>{t('示范一次，下次直接回放', 'Show it once, replay it later')}</h3>
        <ol>
          {[
            t('打开起始页', 'Open your page'),
            t('跨标签页操作', 'Work across tabs'),
            t('检查步骤并保存', 'Review and save')
          ].map((label, index) => (
            <li key={label}>
              <span>{index + 1}</span>
              {label}
            </li>
          ))}
        </ol>
        <p>
          {t(
            '可在当前身份内切换标签页。只记录网页主文档的点击与表单操作，输入值不会保存。',
            'Switch tabs within this identity. Only main-document clicks and form actions are captured. Input values are not saved.'
          )}
        </p>
        <button className="primary" onClick={start}>
          {t('开始录制', 'Start recording')}
        </button>
      </section>
      <div className="rec-tools">
        <h3>
          {t('技能库', 'Library')} · {library.length}
        </h3>
        <button
          className="ghost"
          onClick={() =>
            perform(async () => {
              const imported = await invoke<Skill | null>('record_import')
              if (imported) {
                review(imported)
                notify(
                  t(
                    '请核对来源、域名和每个步骤后再保存。',
                    'Verify the source, domains and actions before saving.'
                  )
                )
              }
            })
          }
        >
          {t('导入 JSON', 'Import JSON')}
        </button>
      </div>
      {!!library.length && (
        <input
          type="search"
          aria-label={t('搜索技能', 'Search skills')}
          placeholder={t('搜索名称、说明或参数', 'Search names, descriptions and parameters')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      {!visible.length && (
        <p className="rec-empty">
          {!library.length
            ? t(
                '录制后，所有身份都可以复用这里的技能。',
                'Your saved skills will be available to every identity.'
              )
            : t('没有匹配的技能', 'No matching skills')}
        </p>
      )}
      {visible.map((skill) => {
        const skillId = skill.skillId
        return (
          <div className="rec-step" key={skillId}>
            <div>
              <b>{skill.title}</b>
              <small>
                {skill.count} {t('步', 'steps')} · {skill.params.length} {t('个参数', 'parameters')}
              </small>
              {skill.description && <small>{skill.description}</small>}
            </div>
            <button
              onClick={() =>
                perform(async () => play(await invoke<Skill>('get_skill', { skillId })))
              }
            >
              {t('回放', 'Run')}
            </button>
            <button
              className="ghost"
              onClick={() =>
                perform(async () => review(await invoke<Skill>('get_skill', { skillId })))
              }
            >
              {t('编辑', 'Edit')}
            </button>
            <details className="rec-share">
              <summary>{t('分享与管理', 'Share & manage')}</summary>
              <div>
                <button onClick={() => exportFile(skillId, 'markdown')}>
                  {t('导出 SKILL.md', 'Export SKILL.md')}
                </button>
                <button onClick={() => exportFile(skillId, 'json')}>
                  {t('导出 JSON', 'Export JSON')}
                </button>
                <button
                  className="danger"
                  onClick={() =>
                    perform(async () => {
                      if (
                        !window.confirm(
                          t('从所有身份的技能库中删除？', 'Remove for all identities?') +
                            ' ' +
                            skill.title
                        )
                      )
                        return
                      await invoke('record_delete', { skillId })
                      await refresh()
                    })
                  }
                >
                  {t('删除', 'Delete')}
                </button>
              </div>
            </details>
          </div>
        )
      })}
    </>
  )
}
