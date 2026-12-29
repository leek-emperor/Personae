import { delegations, type LiveHost } from './delegation.mjs'

export type { LiveHost }
export type LiveProvider = 'openai' | 'gemini'

export interface LiveOptions {
  provider: LiveProvider
  host: LiveHost
  /** Dedicated user-approved tracks. This session takes ownership and stops both on close. */
  microphone: MediaStreamTrack
  video?: MediaStreamTrack
  speaker: HTMLAudioElement
  exchange(offer: string, signal: AbortSignal): Promise<string>
}

export interface LiveSession {
  ready: Promise<void>
  /** False means that the connection was released without a final provider acknowledgement. */
  closed: Promise<boolean>
  pause(): Promise<void>
  cancel(): Promise<void>
  close(): void
}

/** Browser only. No automatic capture, reconnection, credentials or hosting server. */
export function connectLive(options: LiveOptions): LiveSession {
  const { provider, host, microphone, video, speaker } = options
  const openai = provider === 'openai'
  if (
    (!openai && provider !== 'gemini') ||
    microphone.kind !== 'audio' ||
    microphone.readyState !== 'live' ||
    (video && (video.kind !== 'video' || video.readyState !== 'live'))
  )
    throw Error('INVALID_LIVE_OPTIONS')

  const peer = new RTCPeerConnection()
  const channel = peer.createDataChannel(openai ? 'oai-events' : 'events')
  const setup = new AbortController()
  let started = false
  let closing = false
  let released = false
  let start!: () => void
  let reject!: (error: Error) => void
  let resolve!: (acknowledged: boolean) => void
  const ready = new Promise<void>((ok, fail) => {
    start = ok
    reject = fail
  })
  const closed = new Promise<boolean>((ok) => {
    resolve = ok
  })
  let timeout = setTimeout(() => release(false), 30000)

  const router = delegations(provider, host, (packet) => {
    if (!closing && !send(packet)) release(false)
  })

  function send(packet: Record<string, unknown>): boolean {
    if (channel.readyState !== 'open') return false
    try {
      channel.send(JSON.stringify(packet))
      return true
    } catch {
      return false
    }
  }

  function stop(): void {
    closing = true
    clearTimeout(timeout)
    setup.abort()
    microphone.stop()
    video?.stop()
    speaker.srcObject = null
    router.close()
  }

  function release(acknowledged: boolean): void {
    if (released) return
    released = true
    clearTimeout(timeout)
    try {
      if (!closing) stop()
    } finally {
      peer.close()
      if (!started) reject(Error('LIVE_CONNECTION_FAILED'))
      resolve(acknowledged)
    }
  }

  function close(): void {
    if (closing) return
    try {
      stop()
    } finally {
      const packet = openai ? { type: 'session.close' } : { event_type: 'interaction.complete' }
      if (started && send(packet)) timeout = setTimeout(() => release(false), 15000)
      else release(false)
    }
  }

  peer.ontrack = ({ track }) => {
    if (closing || track.kind !== 'audio') return
    speaker.srcObject = new MediaStream([track])
    void speaker.play().catch(close)
  }
  peer.onconnectionstatechange = () => {
    if (['failed', 'closed', 'disconnected'].includes(peer.connectionState)) release(false)
  }
  channel.onclose = channel.onerror = () => release(false)
  channel.onmessage = ({ data }) => {
    try {
      const event = JSON.parse(data)
      const type = openai ? event.type : event.event_type
      if (
        openai
          ? type === 'session.closed'
          : type === 'interaction.completed' || type === 'interaction.cancelled'
      )
        return release(true)
      if (type === 'error' || type === 'interaction.requires_reconnection') return release(false)
      if (!openai && type === 'interaction.status_update') {
        if (event.status === 'failed') return release(false)
        if (!closing && (event.status === 'completed' || event.status === 'cancelled')) {
          stop()
          timeout = setTimeout(() => release(false), 3000)
        }
        return
      }
      if (closing) return
      if (type === (openai ? 'session.started' : 'interaction.connected')) {
        started = true
        clearTimeout(timeout)
        start()
      } else if (started) router.receive(event)
    } catch {
      release(false)
    }
  }

  async function negotiate(): Promise<void> {
    microphone.addEventListener('ended', close, { signal: setup.signal })
    video?.addEventListener('ended', close, { signal: setup.signal })
    peer.addTrack(microphone)
    if (video) peer.addTransceiver(video, { direction: 'sendonly' })
    await peer.setLocalDescription(await peer.createOffer())
    if (peer.iceGatheringState !== 'complete') {
      setup.signal.throwIfAborted()
      await new Promise<void>((ok) => {
        peer.onicegatheringstatechange = () => {
          if (peer.iceGatheringState === 'complete') ok()
        }
        setup.signal.addEventListener('abort', () => ok(), { once: true })
      })
    }
    setup.signal.throwIfAborted()
    const answer = await options.exchange(peer.localDescription!.sdp, setup.signal)
    setup.signal.throwIfAborted()
    await peer.setRemoteDescription({ type: 'answer', sdp: answer })
  }

  void negotiate().catch(() => release(false))
  return { ready, closed, pause: router.pause, cancel: router.cancel, close }
}
