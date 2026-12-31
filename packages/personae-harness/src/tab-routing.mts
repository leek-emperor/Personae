import type { Tab } from '../../personae-mcp/client.mjs'
import type { Action, TabInfo } from './contracts.mjs'

export const MAX_TABS = 10

// Keep complete URLs local for matching and approval rechecks.
export function tabInventory(tabs: Tab[]): TabInfo[] {
  return tabs.flatMap((tab) => {
    if (!/^https?:\/\//i.test(tab.url) || !URL.canParse(tab.url)) return []
    const url = new URL(tab.url)
    return [
      {
        id: tab.tabId,
        title: tab.title
          .replace(/https?:\/\/[^\s]+/gi, (value) => value.split(/[?#]/)[0])
          .slice(0, 80),
        url: (url.origin + url.pathname).slice(0, 180),
        active: tab.active,
        suspended: tab.suspended
      }
    ]
  })
}

type Destination = Extract<Action, { name: 'switch_tab' | 'navigate' }>
type Route = { kind: 'switch'; tab: Tab } | { kind: 'open' | 'navigate'; url: URL }

export function routeTab(action: Destination, tabs: Tab[], current: string, origin: string): Route {
  if (action.name === 'switch_tab') {
    const tab = tabs.find((item) => item.tabId === action.target)
    if (!tab || !/^https?:\/\//i.test(tab.url) || !URL.canParse(tab.url))
      throw Error('TARGET_NOT_FOUND')
    if (tab.tabId === current) throw Error('INVALID_DECISION')
    return { kind: 'switch', tab }
  }
  const url = new URL(action.url)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw Error('INVALID_DECISION')
  const exact = tabs.filter((tab) => tab.url === url.href)
  if (!exact.some((tab) => tab.tabId === current) && exact.length) {
    if (exact.length > 1) throw Error('AMBIGUOUS_TAB')
    return { kind: 'switch', tab: exact[0] }
  }
  if (url.origin === origin) return { kind: 'navigate', url }
  if (tabs.length >= MAX_TABS) throw Error('TAB_LIMIT')
  return { kind: 'open', url }
}
