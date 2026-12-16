// Runs only in an isolated Chromium world. Keep all closures local to this function.
// Weak keys give a DOM node a stable number until navigation, even after list reordering.
export function inPage(name: string, a: Record<string, string>, nonce: string): unknown {
  type Entry = { ref: string; role: string; name: string; disabled: boolean; checked?: boolean }
  const w = window as Window & {
    personae?: {
      ids: WeakMap<Element, string>
      next: number
      history: Map<string, Map<string, Entry>>
    }
  }
  const state = (w.personae ??= {
    ids: new WeakMap<Element, string>(),
    next: 0,
    history: new Map<string, Map<string, Entry>>()
  })
  const selector =
    'a[href],button,input:not([type=hidden]),textarea,select,summary,[contenteditable=true],[role],[tabindex]'
  const visible = (e: HTMLElement): boolean =>
    e.getClientRects().length > 0 &&
    getComputedStyle(e).visibility === 'visible' &&
    !e.closest('[inert],[aria-hidden="true"]')
  const all = (q: string): HTMLElement[] =>
    Array.from(document.querySelectorAll<HTMLElement>(q)).filter(visible)
  const one = (els: HTMLElement[]): HTMLElement => {
    if (els.length !== 1) throw Error(els.length ? 'AMBIGUOUS_ELEMENT' : 'ELEMENT_NOT_FOUND')
    return els[0]
  }
  const entry = (el: HTMLElement): Entry => {
    let ref = state.ids.get(el)
    if (!ref) {
      ref = '@e' + ++state.next
      state.ids.set(el, ref)
    }
    const input = el as HTMLInputElement
    const label =
      el.getAttribute('aria-label') ||
      el
        .getAttribute('aria-labelledby')
        ?.split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent)
        .join(' ') ||
      input.labels?.[0]?.innerText ||
      input.placeholder ||
      el.innerText ||
      el.title ||
      el.getAttribute('name') ||
      (['submit', 'button'].includes(input.type) ? input.value : '')
    return {
      ref,
      role: el.getAttribute('role') || (el.tagName === 'INPUT' ? input.type : el.localName),
      name: (label || '').trim().replace(/\s+/g, ' ').slice(0, 180),
      disabled: el.matches(':disabled,[aria-disabled=true]'),
      checked: ['radio', 'checkbox'].includes(input.type) ? input.checked : undefined
    }
  }
  if (['snapshot', 'observe', 'frame_snapshot'].includes(name)) {
    const full = all(selector)
    const entries = full.slice(0, 2000).map(entry)
    const now = new Map(entries.map((e) => [e.ref, e]))
    const prev = state.history.get(a.since)
    if (a.since && !prev) throw Error('STALE_SNAPSHOT')
    state.history.set(nonce, now)
    while (state.history.size > 5) state.history.delete(state.history.keys().next().value!)
    const header = {
      snapshotId: nonce,
      url: location.href,
      title: document.title,
      truncated: full.length > entries.length
    }
    if (prev)
      return {
        ...header,
        added: entries.filter((e) => !prev.has(e.ref)),
        removed: [...prev.keys()].filter((k) => !now.has(k)),
        changed: entries.filter(
          (e) => prev.has(e.ref) && JSON.stringify(prev.get(e.ref)) !== JSON.stringify(e)
        )
      }
    return {
      ...header,
      elements: entries,
      text:
        name === 'observe' || String(a.compact) === 'false'
          ? document.body.innerText.slice(0, 6000)
          : undefined
    }
  }
  if (name === 'wait_for')
    return (
      (!a.selector || !!all(a.selector).length) &&
      (!a.text || document.body.innerText.includes(a.text)) &&
      (!a.url || location.href.includes(a.url))
    )
  if (name === 'scroll') {
    window.scrollBy(Number(a.x || 0), Number(a.y ?? 600))
    return { x: scrollX, y: scrollY }
  }
  if (name === 'get_text' && !a.ref) return document.body.innerText.slice(0, 50000)
  let el: HTMLElement
  if (/^@?e\d+$/.test(a.ref)) {
    const key = a.ref.startsWith('@') ? a.ref : '@' + a.ref
    const old = state.history.get(a.snapshotId)?.get(key)
    const match = all(selector).find((e) => state.ids.get(e) === key)
    if (!match || !old || JSON.stringify(entry(match)) !== JSON.stringify(old))
      throw Error('STALE_SNAPSHOT')
    el = match
  } else if (a.selector || a.ref) el = one(all(a.selector || a.ref))
  else {
    const label = name === 'fill' ? a.label : a.text
    if (!label) throw Error('MISSING_LOCATOR')
    el = one(all(selector).filter((e) => entry(e).name === label))
  }
  if (name === 'get_text') return el.innerText.slice(0, 50000)
  if (el.matches(':disabled,[aria-disabled=true]')) throw Error('DISABLED_ELEMENT')
  el.scrollIntoView({ block: 'center', behavior: 'instant' })
  const r = el.getBoundingClientRect()
  const point = { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  if (name === 'hover' || name === 'frame')
    return { ...point, left: r.left + el.clientLeft, top: r.top + el.clientTop }
  if (name === 'click' || name === 'download_file') el.click()
  else if (name === 'fill' || name === 'select') {
    if (el.matches('input[type=password],input[type=file],[autocomplete=one-time-code]'))
      throw Error('USER_INPUT_REQUIRED')
    el.focus()
    const value = name === 'select' ? a.value : a.text
    if (typeof value !== 'string') throw Error('MISSING_VALUE')
    if (el.isContentEditable) el.textContent = value
    else {
      if (
        !(
          el instanceof HTMLInputElement ||
          el instanceof HTMLTextAreaElement ||
          el instanceof HTMLSelectElement
        ) ||
        el.matches('[readonly]')
      )
        throw Error('NOT_EDITABLE')
      if (el instanceof HTMLSelectElement && !Array.from(el.options).some((o) => o.value === value))
        throw Error('OPTION_NOT_FOUND')
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value)
    }
    for (const type of ['input', 'change']) el.dispatchEvent(new Event(type, { bubbles: true }))
  } else throw Error('UNKNOWN_COMMAND')
  return point
}
