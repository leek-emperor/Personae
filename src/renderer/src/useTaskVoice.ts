import { useCallback, useEffect, useRef, useState } from 'react'
import {
  connectLive,
  type LiveHost,
  type LiveProvider,
  type LiveSession
} from '../../../packages/personae-harness/src/live/index.mjs'

type Proposal = { goal: string; respond: (allow: boolean) => void }
type Voice = {
  state: 'off' | 'connecting' | 'listening' | 'failed'
  proposal?: Proposal
  connect: (provider: LiveProvider) => Promise<void>
  stop: () => void
}

export function useTaskVoice(host: Omit<LiveHost, 'confirm'>): Voice {
  const [state, setState] = useState<Voice['state']>('off')
  const [proposal, setProposal] = useState<Proposal>()
  const current = useRef<{ session?: LiveSession } | null>(null)

  const stop = useCallback(() => {
    const pending = current.current
    current.current = null
    pending?.session?.close()
    setState('off')
  }, [])

  useEffect(() => {
    window.addEventListener('pagehide', stop)
    return () => {
      window.removeEventListener('pagehide', stop)
      stop()
    }
  }, [stop])

  const confirm: LiveHost['confirm'] = (goal, signal) =>
    new Promise((resolve) => {
      const respond = (allow: boolean): void => {
        signal.removeEventListener('abort', abort)
        setProposal(undefined)
        resolve(allow && !signal.aborted)
      }
      const abort = (): void => respond(false)
      signal.addEventListener('abort', abort, { once: true })
      setProposal({ goal, respond })
    })

  async function connect(provider: LiveProvider): Promise<void> {
    if (current.current) return
    const pending: { session?: LiveSession } = {}
    current.current = pending
    setState('connecting')
    let stream: MediaStream | undefined
    let acknowledged = false
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      // Permission may arrive after navigation or after the user clicked Stop.
      if (current.current !== pending) return
      const session = connectLive({
        provider,
        host: { ...host, confirm },
        microphone: stream.getAudioTracks()[0],
        speaker: new Audio(),
        async exchange(offer, signal) {
          signal.throwIfAborted()
          const id = crypto.randomUUID()
          const cancel = (): void => {
            void window.api.task.cancelExchange(id).catch(() => {})
          }
          signal.addEventListener('abort', cancel, { once: true })
          try {
            return await window.api.task.exchange(provider, offer, id)
          } finally {
            signal.removeEventListener('abort', cancel)
          }
        }
      })
      pending.session = session
      await session.ready
      if (current.current !== pending) return
      setState('listening')
      acknowledged = await session.closed
    } catch {
      pending.session?.close()
    } finally {
      stream?.getTracks().forEach((track) => track.stop())
      if (current.current === pending) {
        current.current = null
        setState(acknowledged ? 'off' : 'failed')
      }
    }
  }

  return { state, proposal, connect, stop }
}
