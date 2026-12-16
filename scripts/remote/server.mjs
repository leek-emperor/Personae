// Run behind a TLS proxy on the same machine. No Electron dependencies.
import { createServer as http } from 'node:http'
import { createServer as https } from 'node:https'
import { readFileSync } from 'node:fs'
import { WebSocketServer, WebSocket } from 'ws'

const files = new Map(
  ['index.html', 'controller.mjs', 'channel.mjs', 'client.mjs'].map((name) => [
    '/' + name,
    readFileSync(new URL(name, import.meta.url))
  ])
)
const { TLS_KEY, TLS_CERT } = process.env
const server =
  TLS_KEY && TLS_CERT ? https({ key: readFileSync(TLS_KEY), cert: readFileSync(TLS_CERT) }) : http()
server.on('request', (req, res) => {
  const name = req.url === '/' ? '/index.html' : req.url
  if (!files.has(name)) return res.writeHead(404).end()
  res
    .writeHead(200, {
      'Content-Type': name.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript',
      'Cache-Control': 'no-store',
      'Content-Security-Policy':
        "default-src 'none'; script-src 'self'; connect-src 'self' wss:; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      'Referrer-Policy': 'no-referrer'
    })
    .end(files.get(name))
})
const sockets = new WebSocketServer({
  server,
  path: '/relay',
  maxPayload: 256 * 1024,
  perMessageDeflate: false
})
const rooms = new Map()
// Keep connections alive through reverse proxies and drop abandoned rooms.
const alive = new WeakSet()
setInterval(() => {
  for (const ws of sockets.clients) {
    if (!alive.delete(ws)) ws.terminate()
    else if (ws.readyState === WebSocket.OPEN) ws.ping()
  }
}, 25000).unref()

sockets.on('connection', (ws, req) => {
  alive.add(ws)
  ws.on('pong', () => alive.add(ws))
  const params = new URL(req.url, 'http://localhost').searchParams
  const id = params.get('room')
  const role = params.get('role')
  if (!/^[a-f0-9]{64}$/.test(id) || !['host', 'peer'].includes(role)) return ws.terminate()
  if (role === 'host' && !rooms.has(id) && rooms.size < 100) rooms.set(id, {})
  const room = rooms.get(id)
  if (!room || room[role]) return ws.terminate()
  room[role] = ws
  const timeout = setTimeout(() => ws.terminate(), 900000)
  ws.on('error', () => ws.terminate())
  ws.on('close', () => {
    clearTimeout(timeout)
    if (rooms.get(id) === room) {
      rooms.delete(id)
      room.host?.terminate()
      room.peer?.terminate()
    }
  })
  let budget = 30,
    reset = Date.now() + 60000
  ws.on('message', (data, binary) => {
    if (Date.now() >= reset) {
      budget = 30
      reset = Date.now() + 60000
    }
    const other = role === 'host' ? room.peer : room.host
    if (
      !binary ||
      other?.readyState !== WebSocket.OPEN ||
      other.bufferedAmount > 524288 ||
      (role === 'peer' && (data.length > 2048 || --budget < 0))
    )
      return ws.terminate()
    other.send(data)
  })
})
server.listen(Number(process.env.PORT || 8787), '127.0.0.1', () =>
  console.log('Personae relay listening on', server.address())
)
