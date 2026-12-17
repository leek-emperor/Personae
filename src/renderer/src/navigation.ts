export type Pane = 'workspace' | 'activity' | 'connect'
export const panes: Pane[] = ['workspace', 'activity', 'connect']
export const modKey = navigator.platform.includes('Mac') ? '⌘' : 'Ctrl+'
