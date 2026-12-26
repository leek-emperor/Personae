import { ipcRenderer } from 'electron'
import type { ScenarioAPI, ScenarioFrame } from '../shared/scenario'

const invoke = <T>(method: string, ...args: unknown[]): Promise<T> =>
  ipcRenderer.invoke('scenario:' + method, ...args)

async function movie(frames: ScenarioFrame[]): Promise<Uint8Array> {
  if (!frames.length) throw Error('NO_RECORDING')
  const canvas = document.createElement('canvas')
  canvas.width = 1280
  canvas.height = 800
  const ctx = canvas.getContext('2d')!
  const stream = canvas.captureStream(12)
  const recorder = new MediaRecorder(stream, {
    mimeType: 'video/webm;codecs=vp8',
    videoBitsPerSecond: 2500000
  })
  const chunks: Blob[] = []
  recorder.ondataavailable = (e) => chunks.push(e.data)
  const finished = new Promise<void>((resolve, reject) => {
    recorder.onstop = () => resolve()
    recorder.onerror = () => reject(Error('VIDEO_EXPORT_FAILED'))
  })
  try {
    recorder.start()
    for (const [i, f] of frames.entries()) {
      const image = new Image()
      image.src = f.image
      await image.decode()
      const scale = Math.min(canvas.width / image.width, 740 / image.height)
      const w = image.width * scale,
        h = image.height * scale
      ctx.fillStyle = '#182321'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.fillStyle = 'white'
      ctx.font = '22px system-ui'
      ctx.fillText(
        ['Personae', f.role, f.step, f.action].filter(Boolean).join('   /   '),
        24,
        38,
        1232
      )
      ctx.drawImage(image, (1280 - w) / 2, 60 + (740 - h) / 2, w, h)
      await new Promise((r) =>
        setTimeout(r, Math.min(1200, Math.max(100, (frames[i + 1]?.at ?? f.at + 800) - f.at)))
      )
    }
    recorder.stop()
    await finished
    return new Uint8Array(await new Blob(chunks).arrayBuffer())
  } finally {
    stream.getTracks().forEach((t) => t.stop())
  }
}

export const scenario: ScenarioAPI = {
  list: () => invoke('list'),
  save: (s) => invoke('save', s),
  remove: (name) => invoke('remove', name),
  start: (s, capture) => invoke('start', s, capture),
  demo: (lang, broken) => invoke('demo', lang, broken),
  runs: () => invoke('runs'),
  control: (id, action, role) => invoke('control', id, action, role),
  takeover: (id, role) => invoke('takeover', id, role),
  frames: (id, since) => invoke('frames', id, since),
  export: async (id, format) =>
    invoke(
      'export',
      id,
      format,
      format === 'webm' ? await movie(await scenario.frames(id)) : undefined
    )
}
