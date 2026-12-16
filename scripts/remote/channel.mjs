// Shared by Electron, a browser and Node 22+. The relay sees only a room digest
// and authenticated ciphertext. A link always has a new random pairing key.
const encode = (text) => new TextEncoder().encode(text)
const decode = (bytes) => new TextDecoder().decode(bytes)

export async function connect(endpoint, code, role, onMessage, onEnd) {
  const url = new URL(endpoint)
  if (url.protocol !== 'wss:' || url.username || url.password || url.search || url.hash)
    throw new Error('Expected a wss:// relay URL without credentials or query')
  if (!/^[a-f0-9]{32}$/.test(code)) throw new Error('Invalid pairing code')
  const raw = Uint8Array.from(code.match(/../g), (pair) => Number.parseInt(pair, 16))
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
  const room = new Uint8Array(await crypto.subtle.digest('SHA-256', raw))
  url.searchParams.set('room', Array.from(room, (n) => n.toString(16).padStart(2, '0')).join(''))
  url.searchParams.set('role', role)
  const socket = new WebSocket(url)
  socket.binaryType = 'arraybuffer'
  const origin = role === 'host' ? 'peer' : 'host'
  const cipher = (iv, sender) => ({ name: 'AES-GCM', iv, additionalData: encode(sender) })
  let closed = false
  function close() {
    if (closed) return
    closed = true
    clearTimeout(timer)
    socket.close()
    onEnd()
  }
  const timer = setTimeout(close, 15000)
  socket.onopen = () => clearTimeout(timer)
  socket.onerror = close
  socket.onclose = close
  // Serialize deliveries to preserve order even across asynchronous Web Crypto calls.
  let pending = 0
  let chain = Promise.resolve()
  socket.onmessage = ({ data }) => {
    if (
      ++pending > (role === 'host' ? 3 : 64) ||
      !(data instanceof ArrayBuffer) ||
      data.byteLength > 256 * 1024
    )
      return close()
    chain = chain
      .then(async () => {
        if (closed) return
        const bytes = new Uint8Array(data)
        const text = await crypto.subtle.decrypt(
          cipher(bytes.slice(0, 12), origin),
          key,
          bytes.slice(12)
        )
        await onMessage(JSON.parse(decode(text)))
        pending--
      })
      .catch(close)
  }
  async function send(message) {
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const data = await crypto.subtle.encrypt(cipher(iv, role), key, encode(JSON.stringify(message)))
    if (closed) return
    const payload = new Uint8Array(iv.length + data.byteLength)
    payload.set(iv)
    payload.set(new Uint8Array(data), iv.length)
    socket.send(payload)
  }
  if (role === 'peer')
    socket.addEventListener('open', () => send({ hello: true }).catch(close), { once: true })
  if (role === 'host') {
    // Only display the code once the relay can accept a second socket.
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true })
      socket.addEventListener('close', () => reject(new Error('Relay connection failed')), {
        once: true
      })
    })
  }
  return { send, close }
}
