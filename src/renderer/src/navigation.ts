export const panes = ['workspace', 'activity', 'connect', 'live', 'tasks'] as const
export type Pane = (typeof panes)[number]
export const modKey = navigator.platform.includes('Mac') ? '⌘' : 'Ctrl+'
