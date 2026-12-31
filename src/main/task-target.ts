import type { Target } from '../shared/tasks'
import type { TabState } from '../shared/tabs'

type Identity = { id: string; isOpen: boolean; lastUsedAt?: number }

export function chooseIdentity(identities: Identity[], bound?: Target): Identity | undefined {
  if (bound) return identities.find((item) => item.id === bound.identity)
  return (
    identities.find((item) => item.isOpen) ??
    identities.reduce<Identity | undefined>(
      (latest, item) =>
        !latest || (item.lastUsedAt ?? 0) > (latest.lastUsedAt ?? 0) ? item : latest,
      undefined
    )
  )
}

export function chooseTab(
  identity: { id: string; tabs: TabState[] },
  bound?: Target
): Target | null {
  const tabs = identity.tabs.filter(
    (tab) => !tab.suspended && /^https?:\/\//i.test(tab.url) && URL.canParse(tab.url)
  )
  // A restored chat has no live tab ID. Ambiguous matches require an explicit selection.
  const candidates = bound
    ? tabs.filter(
        (tab) =>
          identity.id === bound.identity &&
          new URL(tab.url).origin === bound.origin &&
          (!bound.target || tab.tabId === bound.target)
      )
    : tabs.filter((tab) => tab.active)
  if (candidates.length !== 1) return null
  const tab = candidates[0]
  return { identity: identity.id, target: tab.tabId, origin: new URL(tab.url).origin }
}
