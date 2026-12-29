import type { Action, TaskContext } from './contracts.mjs'

// Do not render page-controlled escape sequences or bidirectional overrides in a prompt.
function quote(value: string): string {
  return JSON.stringify(value).replace(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, '�')
}

export function describeActions(actions: Action[], context: TaskContext): string[] {
  return actions.map((action) => {
    if (action.name === 'scroll') return 'scroll ' + action.y + ' px'
    const el = context.elements.find((e) => e.ref === action.ref)!
    return [
      action.name,
      el.ref,
      quote(el.role),
      quote(el.name),
      ...(action.name === 'fill' ? ['→', quote(action.text)] : [])
    ].join(' ')
  })
}
