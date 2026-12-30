/** Local MiniCPM-o Demo transport. No capture, playback, tool calls or task authority. */
export interface MiniCPMOptions {
  /** Explicit loopback origin, e.g. 'wss://localhost:8443'. */
  origin: string
  video?: boolean
  onResult(chunk: { text: string; audioBase64: string; endOfTurn: boolean }): void
}

export interface MiniCPMSession {
  ready: Promise<void>
  closed: Promise<boolean>
  /** One second of mono PCM at 16 kHz, plus an optional base64 JPEG (no data URL). */
  send(samples: Float32Array, jpeg?: string): void
  close(): void
}

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(binary)
}

export function connectMiniCPM(options: MiniCPMOptions): MiniCPMSession {
  const { origin, video, onResult } = options
  const url = new URL(origin)
  if (
    !['ws:', 'wss:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.href !== url.origin + '/'
  )
    throw Error('INVALID_LOCAL_ORIGIN')
  url.pathname = '/ws/duplex/' + (video ? 'omni_' : 'audio_duplex_') + crypto.randomUUID()
  const socket = new WebSocket(url)
  let state: 'queue' | 'preparing' | 'active' | 'closing' | 'closed' = 'queue'
  let start!: () => void
  let reject!: (error: Error) => void
  let finish!: (ack: boolean) => void
  const ready = new Promise<void>((resolve, fail) => {
    start = resolve
    reject = fail
  })
  const closed = new Promise<boolean>((resolve) => {
    finish = resolve
  })
  let timer = setTimeout(() => release(false), 60000)

  function release(ack: boolean): void {
    if (state === 'closed') return
    state = 'closed'
    clearTimeout(timer)
    socket.close()
    reject(Error('MINICPM_CONNECTION_FAILED'))
    finish(ack)
  }
  socket.onclose = socket.onerror = () => release(false)
  socket.onmessage = ({ data }) => {
    try {
      const event = JSON.parse(data)
      if (event.type === 'stopped') return release(true)
      if (event.type === 'error' || event.type === 'timeout') return release(false)
      if (state === 'queue' && event.type === 'queue_done') {
        state = 'preparing'
        socket.send(
          JSON.stringify({
            type: 'prepare',
            prefix_system_prompt: 'Discuss the task. You cannot control the browser.',
            config: { generate_audio: true, sample_rate: 16000, chunk_ms: 1000 }
          })
        )
      } else if (state === 'preparing' && event.type === 'prepared') {
        state = 'active'
        clearTimeout(timer)
        start()
      } else if (state === 'active' && event.type === 'result' && event.is_listen === false) {
        onResult({
          text: typeof event.text === 'string' ? event.text : '',
          audioBase64: typeof event.audio_data === 'string' ? event.audio_data : '',
          endOfTurn: event.end_of_turn === true
        })
      }
    } catch {
      release(false)
    }
  }

  return {
    ready,
    closed,
    send(samples, jpeg) {
      if (state !== 'active' || socket.readyState !== WebSocket.OPEN)
        throw Error('MINICPM_NOT_READY')
      if (
        !(samples instanceof Float32Array) ||
        samples.length !== 16000 ||
        (jpeg !== undefined && (!video || jpeg.length > 2_000_000 || !jpeg.startsWith('/9j/')))
      )
        throw Error('INVALID_MEDIA_CHUNK')
      if (socket.bufferedAmount > 2_000_000) throw Error('MINICPM_BACKPRESSURE')
      const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)
      const audio = toBase64(bytes)
      if (jpeg) socket.send(JSON.stringify({ type: 'video_frame', frame: jpeg }))
      socket.send(JSON.stringify({ type: 'audio_chunk', audio }))
    },
    close() {
      if (state === 'closing' || state === 'closed') return
      state = 'closing'
      clearTimeout(timer)
      if (socket.readyState !== WebSocket.OPEN) return release(false)
      timer = setTimeout(() => release(false), 3000)
      socket.send(JSON.stringify({ type: 'stop' }))
    }
  }
}
