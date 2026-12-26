export const panes = ['workspace', 'activity', 'connect', 'live'] as const
export type Pane = (typeof panes)[number]
export const modKey = navigator.platform.includes('Mac') ? '⌘' : 'Ctrl+'
