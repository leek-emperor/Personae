import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { dialog, ipcMain, type WebContents } from 'electron'
import type { Scenario, ScenarioAPI } from '../shared/scenario'
import {
  controlScenario,
  runLocalScenario,
  saveScenario,
  savedScenarios,
  scenarioRuns,
  removeScenario
} from './scenario'
import { beginCapture, endCapture, framesFor, report } from './scenario-report'
import { disposeShop, prepareShop } from './scenario-demo'
import { identityManager } from './identity'
import { dispatch } from './runtime'

let demoRunning = false

async function launch(scene: Scenario, capture: boolean, demo = false): Promise<string> {
  const id = randomUUID()
  if (capture) await beginCapture(id, scene, demo)
  const task = runLocalScenario(id, scene).finally(() => {
    endCapture(id)
    if (demo) demoRunning = false
  })
  // Preflight registers a job synchronously. Surface invalid bindings and
  // malformed graphs immediately, without blocking the UI during the run.
  if (!scenarioRuns().some((run) => run.runId === id)) await task
  else void task.catch(() => console.error('[scenario] execution failed', id))
  return id
}

export function registerScenarios(dashboard: () => WebContents | undefined): void {
  const api: Omit<ScenarioAPI, 'export'> = {
    list: async () => savedScenarios(),
    save: async (s) => saveScenario(s),
    remove: async (name) => removeScenario(name),
    start: (scene, capture) => launch(scene, capture === true),
    demo: async (lang, broken) => {
      if (demoRunning) throw Error('DEMO_RUNNING')
      demoRunning = true
      try {
        const scene = await prepareShop(lang === 'zh', broken === true)
        return await launch(scene, true, true)
      } catch (err) {
        demoRunning = false
        await disposeShop()
        throw err
      }
    },
    runs: async () => scenarioRuns(),
    frames: async (id, since) => framesFor(id, since),
    control: async (id, action, role) => controlScenario(id, action, role),
    takeover: async (id, role) => {
      const run = scenarioRuns().find((r) => r.runId === id)
      if (!run || !Object.hasOwn(run.roles, role)) throw Error('UNKNOWN_ROLE')
      const { identity, target } = run.roles[role]
      if (!target) throw Error('TARGET_REQUIRED')
      identityManager.page(identity, target)
      if (!run.endedAt) {
        controlScenario(id, 'cancel', role)
        await dispatch('takeover_session', { identity }, 'local', 'Personae')
      }
      await identityManager.command('activate_tab', { identity, target })
      await identityManager.openWindow(identity)
    }
  }
  for (const [name, method] of Object.entries({ ...api, export: saveReport })) {
    ipcMain.handle('scenario:' + name, (event, ...args: unknown[]) => {
      if (event.sender !== dashboard() || event.senderFrame !== event.sender.mainFrame)
        throw Error('LOCAL_ONLY')
      return Reflect.apply(method, undefined, args)
    })
  }
}

async function saveReport(
  id: string,
  format: 'md' | 'json' | 'html' | 'webm',
  video?: Uint8Array
): Promise<boolean> {
  const run = scenarioRuns().find((r) => r.runId === id)
  if (!run?.endedAt || !['html', 'md', 'json', 'webm'].includes(format))
    throw Error('REPORT_UNAVAILABLE')
  const file = format === 'webm' ? video : report(run, format)
  if (
    !file ||
    (format === 'webm' &&
      (!(video instanceof Uint8Array) || video.length > 128 * 1024 * 1024 || !video.length))
  )
    throw Error('VIDEO_EXPORT_FAILED')
  const result = await dialog.showSaveDialog({
    defaultPath: 'Personae-' + run.startedAt + '.' + format,
    filters: [{ name: format.toUpperCase(), extensions: [format] }]
  })
  if (result.canceled || !result.filePath) return false
  await writeFile(result.filePath, file, { mode: 0o600 })
  return true
}
