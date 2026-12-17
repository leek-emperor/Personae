import { connect } from './channel.mjs'

// Works in a secure browser context or Node.js 22+. One outstanding call per peer.
export function pair(endpoint, code, notify = () => {}) {
  return new Promise((resolve, reject) => {
    let channel
    let pending
    let sequence = 0
    let disconnected = false
    const timer = setTimeout(() => channel?.close(), 20000)

    function onEnd() {
      clearTimeout(timer)
      disconnected = true
      const error = new Error('Disconnected. Generate a new pairing code on the desktop.')
      reject(error)
      pending?.reject(error)
      notify({ event: 'closed' })
    }
    async function receive(reply) {
      if (reply.ready) {
        clearTimeout(timer)
        resolve({ call, close: channel.close, expiresAt: reply.expiresAt })
      } else if (reply.event === 'session') notify(reply)
      else if (pending && reply.seq === sequence) {
        if (reply.pending) return notify({ event: 'approval' })
        if (reply.error) pending.reject(new Error(reply.error))
        else pending.resolve(reply)
        pending = undefined
      }
    }
    function call(name, text) {
      return new Promise((done, fail) => {
        if (disconnected || pending) return fail(new Error(disconnected ? 'DISCONNECTED' : 'BUSY'))
        pending = { resolve: done, reject: fail }
        channel.send({ seq: ++sequence, name, text }).catch(channel.close)
      })
    }
    connect(endpoint, code, 'peer', receive, onEnd).then(
      (conn) => {
        channel = conn
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}
