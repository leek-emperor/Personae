import type { Action, TaskContext } from './contracts.mjs'

// Do not render page-controlled escape sequences or bidirectional overrides in a prompt.
function quote(value: string): string {
  return JSON.stringify(value).replace(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, '�')
}

export function describeActions(actions: Action[], context: TaskContext): string[] {
  return actions.map((action) => {
    if (action.name === 'switch_tab') {
      const tab = context.tabs?.find((item) => item.id === action.target)
      return 'switch_tab ' + quote(action.target) + ' ' + quote(tab?.url ?? '')
    }
    if (action.name === 'scroll') return 'scroll ' + action.y + ' px'
    if (action.name === 'navigate') return 'navigate ' + quote(action.url)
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

const HIGH_RISK_PATTERN =
  /(\b(?:pay|payment|checkout|purchase|buy\s*now|place\s*order|submit\s*order|transfer|withdraw|delete|remove|destroy|erase|deactivate|close\s*account|unsubscribe|revoke|authorize|grant\s*access)\b|支付|付款|结账|结算|立即购买|确认购买|提交订单|确认下单|转账|提现|删除|彻底删除|清空|注销|解绑|移除|撤销|确认授权)/i

/**
 * Identify irreversible or sensitive actions (payments, deletions, account/auth mutations)
 * that still require explicit human confirmation in `auto_safe` ("Approve for me") mode.
 */
export function isHighRiskPlan(actions: Action[], context: TaskContext): boolean {
  for (const action of actions) {
    if (action.name === 'scroll' || action.name === 'switch_tab') continue
    if (action.name === 'navigate') {
      if (/\/(?:pay|checkout|billing|delete|deactivate|logout|signout)\b/i.test(action.url)) {
        return true
      }
      continue
    }
    const el = context.elements.find((item) => item.ref === action.ref)
    if (!el) return true
    if (action.name === 'click' && HIGH_RISK_PATTERN.test(el.name)) {
      return true
    }
    if (action.name === 'fill' && HIGH_RISK_PATTERN.test(el.name)) {
      return true
    }
  }
  return false
}
