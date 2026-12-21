import type { RecordedStep } from '../../shared/recording'
import type { Translate } from './SkillLibrary'

export function RecordingTab({
  step,
  t
}: {
  step: RecordedStep
  t: Translate
}): React.JSX.Element | null {
  if (!step.tab) return null
  const label = t('标签页 ', 'Tab ')
  const target = step.popup ? t('弹窗 ', 'Popup ') : label
  return (
    <span className="rec-tab">
      {step.openedBy ? label + step.openedBy + ' → ' : ''}
      {target}
      {step.tab}
    </span>
  )
}

export function RecordingTabs({
  steps,
  t
}: {
  steps: RecordedStep[]
  t: Translate
}): React.JSX.Element | null {
  const tabs = new Map<number, RecordedStep>()
  for (const step of steps) {
    if (step.tab && step.tab !== 1 && !tabs.has(step.tab)) tabs.set(step.tab, step)
  }
  if (!tabs.size) return null
  return (
    <div className="rec-tabs">
      <p>
        {t(
          '标签页 1 是起始页。编号跟随录制顺序，与当前排列无关。请保留打开新页的步骤。',
          'Tab 1 is the starting page. Numbers follow the recording, not current tab positions. Keep actions that open new tabs.'
        )}
      </p>
      {[...tabs].map(([tab, step]) => (
        <div key={tab}>
          <RecordingTab step={step} t={t} />
          <code>{step.tabUrl || step.origin}</code>
        </div>
      ))}
    </div>
  )
}
