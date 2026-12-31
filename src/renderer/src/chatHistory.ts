import type { ChatHistory, ChatSession, Target } from '../../shared/tasks'

export function snapshotHistory(
  sessions: ChatSession[],
  activeId: string,
  runningId: string,
  goal: string
): ChatHistory {
  const saved = sessions.map((item) => ({
    ...item,
    // Electron reuses webContents IDs across launches. Require a fresh binding.
    target: item.target && {
      identity: item.target.identity,
      origin: item.target.origin,
      target: ''
    },
    draft: item.draft || (item.id === runningId ? goal : '')
  }))
  return { sessions: saved, activeId }
}

export function resolveTarget<T extends Target>(
  bound: Target | undefined,
  tabs: T[],
  fallback: T | undefined
): T | undefined {
  return bound
    ? tabs.find((tab) => tab.identity === bound.identity && tab.target === bound.target)
    : fallback
}
