import { session } from 'electron'
import { setTimeout as delay } from 'node:timers/promises'
import { identityManager } from './identity'
import { forgetSession } from './sessions'
import type { Scenario, ScenarioStep } from '../shared/scenario'
import shop from './shop.html?raw'

const origin = 'https://store.personae.invalid'
const members = ['seller', 'buyer', 'support'] as const
const transitions = [
  ['seller', 'publish'],
  ['buyer', 'buy'],
  ['seller', 'ship'],
  ['buyer', 'request'],
  ['support', 'approve'],
  ['buyer', 'verify']
] as const
const demos = new Map<string, Electron.Session>()

// A storefront served exclusively inside three in-memory partitions. No listener,
// external accounts, payment provider or shared user browsing session.
export async function disposeShop(): Promise<void> {
  for (const [id, ses] of demos) {
    if (identityManager.hasIdentity(id)) {
      await identityManager.remove(id)
      forgetSession(id)
    }
    ses.protocol.unhandle('https')
    demos.delete(id)
  }
}

export async function prepareShop(zh: boolean, broken: boolean): Promise<Scenario> {
  await disposeShop()
  const labels = zh ? ['商家', '买家', '客服'] : ['Seller', 'Buyer', 'Support']
  const titles = zh
    ? ['发布商品', '创建订单', '发货', '申请退款', '核对订单并退款', '核实退款到账']
    : [
        'Publish listing',
        'Place order',
        'Ship order',
        'Request refund',
        'Match order and refund',
        'Verify refund received'
      ]
  const order = 'PS-' + Math.floor(10000 + Math.random() * 90000)
  let stage = 0
  const roles: Scenario['roles'] = {}
  const ids = members.map((role, i) => {
    const identity = identityManager.addDemo('Demo · ' + labels[i], origin + '/')
    const ses = session.fromPartition(identityManager.partitionOf(identity))
    demos.set(identity, ses)
    ses.webRequest.onBeforeRequest((details, reply) =>
      reply({ cancel: !details.url.startsWith(origin + '/') })
    )
    ses.protocol.handle('https', async (req) => {
      const url = new URL(req.url)
      if (url.origin !== origin) return new Response(null, { status: 403 })
      if (url.pathname === '/')
        return new Response(
          shop.replace('__CONFIG__', JSON.stringify({ role, zh, title: labels[i], titles })),
          {
            headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
          }
        )
      if (req.method !== 'POST') return new Response(null, { status: 404 })
      const expected = transitions[stage]
      if (
        !expected ||
        expected[0] !== role ||
        '/' + expected[1] !== url.pathname ||
        (role === 'support' && url.searchParams.get('order') !== order)
      )
        return new Response(null, { status: 409 })
      const current = stage++
      await delay(640)
      return Response.json({ order: current > 0 ? order : '', failed: broken && current === 5 })
    })
    return identity
  })
  for (const [i, id] of ids.entries()) {
    const state = await identityManager.openWindow(id)
    const target = state.tabs[0]?.tabId
    if (!target || identityManager.page(id, target).getURL() !== origin + '/')
      throw Error('DEMO_LOAD_FAILED')
    const page = identityManager.page(id, target)
    for (
      let retry = 0;
      retry < 80 && (page.isLoadingMainFrame() || page.getTitle() !== 'Orbit Supply');
      retry++
    )
      await delay(25)
    if (page.isLoadingMainFrame() || page.getTitle() !== 'Orbit Supply')
      throw Error('DEMO_NOT_READY')
    roles[members[i]] = { identity: id, target }
  }
  const steps = transitions.map(([role, id], i): ScenarioStep => {
    const commands: NonNullable<ScenarioStep['commands']> = []
    if (id === 'approve')
      commands.push({
        name: 'fill',
        args: { ref: '#order', text: '${buy.number}' },
        expect: { matched: { selector: '#ready' } }
      })
    commands.push({
      name: 'click',
      args: { ref: '#' + id },
      expect: { [id]: { selector: '#done-' + id } }
    })
    if (id === 'buy') commands.push({ name: 'get_text', args: { ref: '#number' }, as: 'number' })
    if (id === 'verify')
      commands.push({ name: 'wait_for', args: { selector: '#credited', timeoutMs: 1500 } })
    const dependsOn = i ? [String(transitions[i - 1][1])] : []
    if (id === 'approve') dependsOn.push('buy')
    return { role, id, title: titles[i], ...(i ? { dependsOn } : {}), commands }
  })
  return {
    name: zh
      ? broken
        ? '退款未到账 · 故障演示'
        : '商店退款 · 演示'
      : broken
        ? 'Missing refund · Demo'
        : 'Shop refund · Demo',
    roles,
    steps
  }
}
