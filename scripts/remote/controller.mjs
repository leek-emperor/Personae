import { pair } from './client.mjs'

const node = (id) => document.getElementById(id)
// A URL fragment is not sent to the relay. Clear it before any interaction.
if (location.hash) {
  const key = new URLSearchParams(location.hash.slice(1)).get('pair')
  history.replaceState(null, '', location.pathname)
  if (key && /^[a-f0-9]{32}$/.test(key)) node('code').value = key
}
const zh = navigator.language.startsWith('zh')
const t = (cn, en) => (zh ? cn : en)
const actions = document.querySelectorAll('[data-action]')
let peer
if (zh) {
  document.documentElement.lang = 'zh'
  node('description').textContent = '输入电脑上的配对码。每次读取页面或点击都需在电脑上确认。'
  node('code').placeholder = '一次性配对码'
  node('text').placeholder = '输入按钮文字'
  node('pair').textContent = '配对设备'
  node('stop').textContent = '断开'
  const labels = {
    snapshot: '页面结构',
    get_url: '当前网址',
    get_text: '页面文字',
    request_takeover: '请求人工接管',
    click: '点击',
    release_session: '释放控制权'
  }
  actions.forEach((button) => {
    button.textContent = labels[button.dataset.action]
  })
}

function notify(message) {
  if (message.event === 'closed') {
    peer = undefined
    node('link').hidden = false
    node('connected').hidden = true
    node('text').value = node('activity').textContent = node('result').textContent = ''
    node('status').textContent = t(
      '已断开。请在电脑上重新配对。',
      'Disconnected. Pair again on your desktop.'
    )
  } else if (message.event === 'approval') {
    node('status').textContent = t('等待电脑端确认…', 'Waiting for desktop approval…')
  } else if (message.event === 'session') {
    node('activity').textContent = [message.status, message.action].filter(Boolean).join(' · ')
    if (message.status === 'waiting_user') navigator.vibrate?.(150)
  }
}

node('code').onkeydown = (event) => {
  if (event.key === 'Enter') node('pair').click()
}
node('pair').onclick = async () => {
  node('pair').disabled = true
  node('status').textContent = t('连接中…', 'Connecting…')
  try {
    const code = node('code').value.trim()
    node('code').value = ''
    peer = await pair('wss://' + location.host + '/relay', code, notify)
    node('link').hidden = true
    node('connected').hidden = false
    node('status').textContent =
      t('已连接，断开时间 ', 'Paired until ') + new Date(peer.expiresAt).toLocaleTimeString()
  } catch {
    node('status').textContent = t(
      '连接失败。请检查配对码和中继地址。',
      'Check the code and relay address.'
    )
  } finally {
    node('pair').disabled = false
  }
}

node('stop').onclick = () => peer?.close()
actions.forEach((button) => {
  button.onclick = async () => {
    const name = button.dataset.action
    const text = name === 'click' ? node('text').value.trim() : undefined
    if (name === 'click' && !text) return node('text').focus()
    actions.forEach((el) => {
      el.disabled = true
    })
    node('status').textContent = t('请求中…', 'Requesting…')
    node('result').textContent = ''
    try {
      const response = await peer.call(name, text)
      const elements = response.result?.elements
      node('result').textContent = Array.isArray(elements)
        ? elements
            .map((e) => [e.role, e.name, e.disabled ? '×' : ''].filter(Boolean).join('  '))
            .join('\n')
        : typeof response.result === 'string'
          ? response.result
          : JSON.stringify(response.result, null, 2)
      node('status').textContent = response.truncated
        ? t('结果已截断', 'Truncated')
        : t('完成', 'Done')
    } catch (error) {
      if (peer) node('status').textContent = error.message
    } finally {
      actions.forEach((el) => {
        el.disabled = false
      })
    }
  }
})
window.addEventListener('pagehide', () => peer?.close())
