import type { RecordedStep } from '../shared/recording'

/**
 * Self-contained for executeJavaScriptInIsolatedWorld. Do not import helpers
 * here. During capture, no form values or arbitrary page text leave the page.
 */
export function recordingPage(
  request:
    | { start: string }
    | { stop: true }
    | {
        step: RecordedStep
        value: string
        inspect?: boolean
        nativeClick?: boolean
        watchId?: string
      }
): string {
  const world = window as Window & {
    capture?: AbortController
    personae?: { watches: Map<string, { start(reads: []): void }> }
  }
  const sensitive = (el: Element): boolean => {
    const keys = ['type', 'id', 'name', 'autocomplete', 'aria-label', 'placeholder', 'inputmode']
    return /password|secret|hidden|file|auth|token|verification|one.time|otp|pin\b|cvv|cvc|cc-|credit|card|account|captcha|code|密码|验证码|口令|卡号|密钥/i.test(
      keys.map((key) => el.getAttribute(key)).join(' ')
    )
  }
  const safeLabel = (el: Element): string => {
    const text = el.textContent?.trim() ?? ''
    return /^(next|previous|search|save|cancel|submit|download|export|send|delete|edit|confirm|log in|sign in|publish|continue|open|下一步|上一步|搜索|保存|取消|提交|下载|导出|发送|删除|编辑|确认|登录|发布|继续|打开)$/i.test(
      text
    )
      ? text
      : ''
  }
  if ('step' in request) {
    const { step, value } = request
    if (location.origin !== step.origin) return 'WRONG_ORIGIN'
    const matches = document.querySelectorAll(step.selector)
    if (!matches.length) return 'WAIT'
    const el = matches[0]
    if (matches.length !== 1 || !(el instanceof HTMLElement)) return 'AMBIGUOUS_TARGET'
    if (
      !el.checkVisibility({ visibilityProperty: true }) ||
      !el.getClientRects().length ||
      el.matches(':disabled,[aria-disabled="true"]')
    )
      return 'WAIT'
    if (step.label && safeLabel(el) !== step.label) return 'TARGET_CHANGED'
    if (sensitive(el)) return 'MANUAL_STEP'
    if (request.inspect) return 'OK'
    el.scrollIntoView({ block: 'center', behavior: 'instant' })
    if (step.action === 'click') {
      const rect = el.getBoundingClientRect()
      const x = Math.floor(rect.x + rect.width / 2),
        y = Math.floor(rect.y + rect.height / 2)
      if (!el.contains(document.elementFromPoint(x, y))) return 'WAIT'
      if (request.nativeClick) return 'POINT:' + JSON.stringify([x, y])
    }
    if (request.watchId) {
      const watch = world.personae?.watches.get(request.watchId)
      if (!watch) return 'RESULT_UNVERIFIED'
      watch.start([])
    }
    el.focus()
    if (step.action === 'click') el.click()
    else if (step.action === 'enter') {
      if (!(el instanceof HTMLInputElement) || !el.form) return 'MANUAL_STEP'
      el.form.requestSubmit()
    } else {
      if (step.action === 'select') {
        if (!(el instanceof HTMLSelectElement)) return 'TARGET_CHANGED'
        if (!Array.from(el.options).some((option) => option.value === value))
          return 'OPTION_MISSING'
        el.value = value
      } else if (
        step.action === 'fill' &&
        (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)
      ) {
        el.value = value
        if (el.value !== value) return 'INVALID_VALUE'
      } else return 'TARGET_CHANGED'
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
    }
    return 'OK'
  }

  world.capture?.abort()
  if ('stop' in request) return 'STOPPED'
  const capture = new AbortController()
  world.capture = capture
  const selector = (el: Element): string => {
    const parts: string[] = []
    for (let node: Element | null = el; node; node = node.parentElement) {
      const tag = node.localName
      for (const attr of ['data-testid', 'id', 'name']) {
        const value = node.getAttribute(attr)
        if (!value || !/^[a-zA-Z][a-zA-Z0-9_-]{0,35}$/.test(value) || /\d{4}/.test(value)) continue
        const key = tag + '[' + attr + '="' + value + '"]'
        if (document.querySelectorAll(key).length === 1) return [key, ...parts].join(' > ')
      }
      const siblings = node.parentElement?.children
      const pos = siblings ? Array.from(siblings).indexOf(node) + 1 : 1
      parts.unshift(tag + ':nth-child(' + pos + ')')
    }
    return parts.join(' > ')
  }
  const listen = (event: Event): void => {
    if (!event.isTrusted || !(event.target instanceof Element)) return
    let el = event.target as Element
    let action: RecordedStep['action']
    if (event.type === 'click') {
      const control = el.closest(
        'button,a[href],[role=button],[role=tab],[role=menuitem],[role=link],input[type=button],input[type=submit],input[type=checkbox],input[type=radio]'
      )
      if (!control) return
      el = control
      action = 'click'
    } else if (event.type === 'keydown') {
      if (
        !(event instanceof KeyboardEvent) ||
        event.key !== 'Enter' ||
        event.isComposing ||
        !(el instanceof HTMLInputElement)
      )
        return
      // Form submit often generates a click. Capture only the click when possible.
      if (el.form?.querySelector('button:not([type]), button[type=submit], input[type=submit]'))
        return
      action = 'enter'
    } else if (event.type === 'change') {
      if (!(el instanceof HTMLSelectElement)) return
      action = 'select'
    } else {
      if (!el.matches('input:not([type=checkbox]):not([type=radio]),textarea,[contenteditable]'))
        return
      action = 'fill'
    }
    const manual = sensitive(el) || el.matches('[contenteditable],select[multiple]')
    const step: RecordedStep = {
      origin: location.origin,
      action: manual ? 'manual' : action,
      selector: manual ? '' : selector(el),
      label: !manual && action === 'click' ? safeLabel(el) : ''
    }
    console.info(request.start + JSON.stringify(step))
  }
  for (const type of ['click', 'input', 'change', 'keydown']) {
    window.addEventListener(type, listen, { capture: true, signal: capture.signal })
  }
  return 'READY'
}
