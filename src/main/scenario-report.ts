import { setTimeout as delay } from 'node:timers/promises'
import type { WebContents } from 'electron'
import type { Scenario, ScenarioRun, ScenarioItem, ScenarioFrame } from '../shared/scenario'
import { identityManager } from './identity'

type Tape = { frames: ScenarioFrame[]; bytes: number; active: boolean }
const tapes = new Map<string, Tape>()
const pointing = new WeakMap<WebContents, { x: number; y: number; action: string }>()
const limit = 24 * 1024 * 1024

export function notePointer(page: WebContents, x: number, y: number, action: string): void {
  pointing.set(page, { x, y, action })
}

export function framesFor(id: string, since = 0): ScenarioFrame[] {
  return tapes.get(id)?.frames.filter((f) => f.at > since) ?? []
}

// Only an explicit local choice can arm capture. Never expose images in
// agent receipts. Keep at most four recordings and never write them on exit.
export async function beginCapture(id: string, scene: Scenario, preview = false): Promise<void> {
  if (tapes.size >= 4) {
    const idle = [...tapes].find(([, t]) => !t.active)
    if (!idle) throw Error('CAPTURE_BUSY')
    tapes.delete(idle[0])
  }
  const tape: Tape = { frames: [], bytes: 0, active: true }
  tapes.set(id, tape)
  if (preview)
    await Promise.all(
      Object.entries(scene.roles).map(async ([role, binding]) => {
        await grab(tape, identityManager.page(binding.identity, binding.target), role, '')
      })
    )
}

export function endCapture(id: string): void {
  const tape = tapes.get(id)
  if (tape) {
    tape.active = false
    setTimeout(() => {
      if (tapes.get(id) === tape) tapes.delete(id)
    }, 15 * 60_000).unref()
  }
  for (const [key, timer] of timers)
    if (key.startsWith(id + '/')) {
      clearInterval(timer)
      timers.delete(key)
    }
}

const timers = new Map<string, NodeJS.Timeout>()
const busy = new WeakSet<WebContents>()

async function grab(
  tape: Tape,
  wc: WebContents,
  role: string,
  step: string,
  action?: string,
  final = false
): Promise<void> {
  if (!tape.active || wc.isDestroyed() || (!final && busy.has(wc))) return
  busy.add(wc)
  try {
    const image = await Promise.race([
      wc.capturePage(undefined, { stayHidden: true, stayAwake: true }),
      delay(1000, null, { ref: false })
    ])
    if (!tape.active || !image || image.isEmpty() || wc.isDestroyed()) return
    const { width, height } = image.getSize()
    const scale = Math.min(1, 1024 / Math.max(width, height))
    const resized =
      scale === 1 ? image : image.resize({ width: Math.max(1, Math.round(width * scale)) })
    const data = 'data:image/jpeg;base64,' + resized.toJPEG(75).toString('base64')
    if (data.length > limit) return
    const pointer = pointing.get(wc)
    pointing.delete(wc)
    const last = tape.frames.at(-1)
    if (!final && !pointer && last?.role === role && last.step === step && last.image === data)
      return
    tape.frames.push({
      at: Math.max(Date.now(), (last?.at ?? 0) + 1),
      role,
      step,
      image: data,
      action,
      ...(pointer ? { x: pointer.x / width, y: pointer.y / height, action: pointer.action } : {})
    })
    tape.bytes += data.length
    while (tape.frames.length > 400 || tape.bytes > limit)
      tape.bytes -= tape.frames.shift()!.image.length
  } catch {
    // Capturing evidence is best effort, never retry a browser action for a missed frame.
  } finally {
    busy.delete(wc)
  }
}

export async function captureStep(run: ScenarioRun, item: ScenarioItem): Promise<void> {
  const tape = tapes.get(run.runId)
  if (!tape?.active) return
  const key = run.runId + '/' + item.id
  clearInterval(timers.get(key))
  timers.delete(key)
  try {
    const binding = run.roles[item.role]
    if (!binding.target || item.state === 'cancelled' || item.state === 'skipped') return
    const wc = identityManager.page(binding.identity, binding.target)
    const active = item.state === 'running'
    if (active) pointing.delete(wc)
    const take = (final = false): Promise<void> =>
      grab(tape, wc, item.role, item.id, item.action, final)
    if (!active) await delay(90) // Let Chromium paint the DOM change that satisfied the assertion.
    await take(!active)
    if (active && tape.active && item.state === 'running')
      timers.set(
        key,
        setInterval(() => void take(), 220)
      )
  } catch {
    /* Target closed or detached. */
  }
}

function escape(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}
export function report(run: ScenarioRun, format: 'html' | 'md' | 'json'): string {
  // No runtime inputs, command arguments, cookies, URLs or extracted page data.
  const { runId, name, state, startedAt, endedAt, steps } = run
  const summary = {
    runId,
    name,
    state,
    startedAt,
    endedAt,
    steps: steps.map(({ id, title, role, state, reason, checks, outcome, startedAt, endedAt }) => ({
      id,
      title,
      role,
      state,
      reason,
      checks,
      outcome,
      startedAt,
      endedAt
    }))
  }
  if (format === 'json') return JSON.stringify(summary, null, 2)
  const passed = steps.filter((s) => s.state === 'done' && s.outcome !== 'unverified').length
  const subtitle = [
    state,
    passed + '/' + steps.length,
    new Date(startedAt).toISOString(),
    endedAt ? ((endedAt - startedAt) / 1000).toFixed(2) + ' s' : ''
  ].join(' · ')
  const lines = steps.map((s) => [
    s.role,
    s.title || s.id,
    s.state,
    s.checks?.join(', ') || '',
    s.reason || s.outcome || ''
  ])
  if (format === 'md') {
    const plain = (value: string): string =>
      escape(value.replace(/[\r\n]/g, ' ')).replace(/[\\|`*_[\]!]/g, '\\$&')
    return [
      '# ' + plain(name),
      '',
      subtitle,
      '',
      '| Role | Step | State | Expected | Result |',
      '|---|---|---|---|---|',
      ...lines.map((row) => '| ' + row.map(plain).join(' | ') + ' |'),
      ''
    ].join('\n')
  }
  const latest = new Map(framesFor(runId).map((f) => [f.step, f.image]))
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none';img-src data:;style-src 'unsafe-inline'"><title>${escape(name)}</title>
  <style>body{font:16px/1.6 system-ui;max-width:840px;margin:6vh auto;padding:0 24px;color:#223035;overflow-wrap:anywhere}section{padding:20px 0;border-top:1px solid #ddd}b{color:#166450}b.failed{color:#ba392b}img{width:100%;margin-top:12px;border-radius:8px}</style>
  <strong>Personae / ${escape(runId)}</strong><h1>${escape(name)}</h1><p>${escape(subtitle)}</p>
  ${lines
    .map(([role, title, state, expected, result], i) => {
      const image = latest.get(steps[i].id)
      return `<section>${i + 1}. ${escape(role)} · ${escape(title)} ${expected ? ' · ' + escape(expected) : ''} <b class="${escape(state)}">${escape(state)}</b> ${escape(result)}${image ? '<img alt="Step capture" src="' + image + '">' : ''}</section>`
    })
    .join('')}`
}
