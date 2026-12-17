// Runs only in an isolated Chromium world. Keep all closures local to this function.
// Weak keys give a DOM node a stable number until navigation, even after list reordering.
export function inPage(name: string, a: Record<string, string>, nonce: string): unknown {
  type Entry = { ref: string; role: string; name: string; disabled: boolean; checked?: boolean }
  type Saved = { entry: Entry; node: WeakRef<HTMLElement>; destination: string | null }
  const w = window as Window & {
    personae?: {
      ids: WeakMap<Element, string>
      next: number
      history: Map<string, Map<string, Saved>>
    }
  }
  const state = (w.personae ??= {
    ids: new WeakMap<Element, string>(),
    next: 0,
    history: new Map<string, Map<string, Saved>>()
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
  if (name === 'frame' || name === 'upload') {
    const nodes = Array.from(document.querySelectorAll<HTMLElement>(a.selector))
    if (name === 'frame') {
      if (!nodes.length) throw Error('FRAME_NOT_FOUND: wait for the iframe to load')
      if (nodes.length > 1) throw Error('FRAME_NOT_UNIQUE: use a more specific iframe selector')
      if (!nodes[0].matches('iframe,frame')) throw Error('EXPECTED_FRAME')
    }
    const node = one(nodes)
    if (name === 'upload' && !node.matches('input[type=file]:enabled'))
      throw Error('EXPECTED_FILE_INPUT: select a single enabled file input')
    return node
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
    const now = new Map<string, Saved>()
    const entries = full.slice(0, 2000).map((el) => {
      const row = entry(el)
      now.set(row.ref, { entry: row, node: new WeakRef(el), destination: el.getAttribute('href') })
      return row
    })
    const prev = state.history.get(a.since)
    if (a.since && !prev) throw Error('STALE_SNAPSHOT')
    state.history.set(nonce, now)
    while (state.history.size > 5) state.history.delete(state.history.keys().next().value!)
    const header = {
      snapshotId: nonce,
      url: location.href,
      title: document.title,
      ...(name === 'observe'
        ? {
            readyState: document.readyState,
            frames: Array.from(document.querySelectorAll('iframe,frame'))
              .slice(0, 40)
              .map((el) => ({
                title: el.getAttribute('title'),
                selector: el.id
                  ? '#' + CSS.escape(el.id)
                  : el.getAttribute('name')
                    ? el.localName + '[name=' + CSS.escape(el.getAttribute('name')!) + ']'
                    : null
              }))
          }
        : {}),
      truncated: full.length > entries.length
    }
    if (prev)
      return {
        ...header,
        added: entries.filter((e) => !prev.has(e.ref)),
        removed: [...prev.keys()].filter((k) => !now.has(k)),
        changed: entries.filter(
          (e) =>
            prev.has(e.ref) &&
            (JSON.stringify(prev.get(e.ref)?.entry) !== JSON.stringify(e) ||
              prev.get(e.ref)?.destination !== now.get(e.ref)?.destination)
        )
      }
    return {
      ...header,
      elements: entries,
      text:
        name === 'observe' || String(a.compact) === 'false'
          ? (document.body?.innerText ?? '').slice(0, 6000)
          : undefined
    }
  }
  if (name === 'wait_for')
    return (
      (!a.selector || !!all(a.selector).length) &&
      (!a.text || (document.body?.innerText ?? '').includes(a.text)) &&
      (!a.url || location.href.includes(a.url))
    )
  if (name === 'scroll') {
    window.scrollBy(Number(a.x || 0), Number(a.y ?? 600))
    return { x: scrollX, y: scrollY }
  }
  const resolve = (ref: string, snapshotId: string): HTMLElement => {
    if (!/^@?e\d+$/.test(ref)) return one(all(ref))
    const key = ref.startsWith('@') ? ref : '@' + ref
    const saved = state.history.get(snapshotId)?.get(key)
    const node = saved?.node.deref()
    if (
      !node ||
      !node.isConnected ||
      !visible(node) ||
      saved?.destination !== node.getAttribute('href') ||
      JSON.stringify(saved.entry) !== JSON.stringify(entry(node))
    )
      throw Error('STALE_SNAPSHOT: observe this frame again before acting')
    return node
  }
  const read = (request: Record<string, string>): string => {
    const element = request.ref ? resolve(request.ref, request.snapshotId) : document.body
    return (element?.innerText ?? element?.textContent ?? '').slice(0, 50000)
  }
  if (name === 'get_text') return read(a)
  if (name === 'read_many') {
    const values: string[] = []
    try {
      if (!Array.isArray(a.refs)) throw Error('INVALID_READS')
      for (const ref of a.refs) values.push(read(ref))
      return { values }
    } catch (error) {
      return { values, error: String(error) }
    }
  }
  let el: HTMLElement
  if (a.ref) el = resolve(a.ref, a.snapshotId)
  else if (a.selector) el = one(all(a.selector))
  else {
    const label = name === 'fill' ? a.label : a.text
    if (!label) throw Error('MISSING_LOCATOR')
    el = one(all(selector).filter((e) => entry(e).name === label.trim()))
  }
  if (el.matches(':disabled,[aria-disabled=true]')) throw Error('DISABLED_ELEMENT')
  el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
  const r = el.getBoundingClientRect()
  const point = { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  if (name === 'hover') return point
  if (name === 'select' && !(el instanceof HTMLSelectElement)) throw Error('EXPECTED_SELECT')
  if (name === 'click' || name === 'download_file') {
    const hit = document.elementFromPoint(point.x, point.y)
    if (!hit || !el.contains(hit))
      throw Error('ELEMENT_OBSCURED: dismiss the overlay or scroll before clicking')
  }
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
