// Runs only in an isolated Chromium world. Keep all closures local to this function.
// Weak keys give a DOM node a stable number until navigation, even after list reordering.
export function inPage(name: string, a: Record<string, string>, nonce: string): unknown {
  type Read = { when: string; ref: string; as: string }
  type Watch = {
    start(reads: Read[]): void
    confirm(reads: Read[]): Promise<unknown>
    dispose(): void
  }
  type Entry = { ref: string; role: string; name: string; disabled: boolean; checked?: boolean }
  type Saved = { entry: Entry; node: WeakRef<HTMLElement>; destination: string }
  const w = window as Window & {
    personae?: {
      watches: Map<string, Watch>
      ids: WeakMap<Element, string>
      next: number
      review?: { stamp: string; id: string }
      history: Map<string, Map<string, Saved>>
    }
  }
  const state: NonNullable<typeof w.personae> = (w.personae ??= {
    watches: new Map<string, Watch>(),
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
  // Virtualized lists may recycle the same button with an identical label.
  // Keep the row key local to the snapshot, never return it to the client.
  const destination = (el: HTMLElement): string => {
    const row = el.closest('[data-row-key],[data-id],[data-key]')
    return JSON.stringify([
      el.getAttribute('href'),
      row?.getAttribute('data-row-key'),
      row?.getAttribute('data-id'),
      row?.getAttribute('data-key')
    ])
  }
  if (['snapshot', 'observe', 'frame_snapshot'].includes(name)) {
    const full = all(selector)
    const now = new Map<string, Saved>()
    const entries = full.slice(0, 2000).map((el) => {
      const row = entry(el)
      now.set(row.ref, { entry: row, node: new WeakRef(el), destination: destination(el) })
      return row
    })
    const prev = state.history.get(a.since)
    if (a.since && !prev) throw Error('STALE_SNAPSHOT')
    state.history.set(nonce, now)
    while (state.history.size > 5) state.history.delete(state.history.keys().next().value!)
    const text =
      name === 'observe' || String(a.compact) === 'false'
        ? (document.body?.innerText ?? '')
        : undefined
    // Input values are absent from innerText. Detect edits locally, including
    // programmatic changes that do not fire input events. Only an opaque ID
    // leaves the isolated world. Keep no copies of field contents.
    if (name === 'observe') {
      let x = 0,
        y = 0
      const sample = (s: string): void => {
        for (let i = 0; i < s.length; i++) {
          x = Math.imul(x ^ s.charCodeAt(i), 16777619)
          y = Math.imul(y + s.charCodeAt(i), 31)
        }
      }
      sample(text ?? '')
      for (const el of document.querySelectorAll('input,textarea,select')) {
        if (el instanceof HTMLInputElement)
          sample(JSON.stringify([el.name, el.type, el.value, el.checked]))
        if (el instanceof HTMLTextAreaElement) sample(JSON.stringify([el.name, el.value]))
        if (el instanceof HTMLSelectElement)
          sample(JSON.stringify([el.name, Array.from(el.selectedOptions, (o) => o.value)]))
      }
      const stamp = x + '/' + y
      if (state.review?.stamp !== stamp) state.review = { stamp, id: nonce }
    }
    const header = {
      snapshotId: nonce,
      url: location.href,
      title: document.title,
      ...(name === 'observe'
        ? {
            reviewId: state.review?.id,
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
      text: text?.slice(0, 6000)
    }
  }
  if (name === 'watch_dispose') return state.watches.get(a.id)?.dispose()
  const startWatch = (): void => {
    if (!a.watch) return
    const { id, reads } = a.watch as unknown as { id: string; reads: Read[] }
    const watch = state.watches.get(id)
    if (!watch) throw Error('DOCUMENT_CHANGED: watch expired')
    watch.start(reads)
  }
  if (name === 'watch_start') return startWatch()
  if (name === 'prepare_press') {
    if ((a.frame && !document.hasFocus()) || document.activeElement?.matches('iframe,frame'))
      throw Error('FRAME_NOT_FOCUSED: click or fill the field before sending a key')
    return startWatch()
  }
  if (name === 'watch_confirm') {
    const watch = state.watches.get(a.id)
    if (!watch) throw Error('DOCUMENT_CHANGED: watch expired')
    return watch.confirm(a.reads as unknown as Read[])
  }
  if (name === 'watch_arm' || name === 'watch_wait') {
    const branches = Object.entries(
      (a.expect ?? {}) as unknown as Record<string, { selector: string }>
    )
    const outcome = (): string | undefined => {
      if (name === 'watch_wait') {
        if (a.url && !location.href.includes(a.url)) return
        if (a.selector && !all(a.selector).length) return
        if (a.text && !(document.body?.innerText ?? '').includes(a.text)) return
        return 'matched'
      }
      let found: string | undefined
      for (const [key, { selector }] of branches) {
        const nodes = all(selector)
        if (!nodes.length) continue
        if (nodes.length > 1 || found !== undefined) throw Error('AMBIGUOUS_EXPECT')
        found = key
      }
      return found
    }
    const initial = outcome()
    if (initial !== undefined) {
      if (name === 'watch_arm') throw Error('EXPECT_ALREADY_MATCHED')
      return { matched: true }
    }

    // Arm before the action. Take the condition and all requested reads in one
    // renderer turn so replacement rows cannot slip in between CDP round trips.
    let project: Read[] | undefined
    let settled = false
    let resolve: (value: unknown) => void
    const result = new Promise<unknown>((ok) => {
      resolve = ok
    })
    const probe = (): void => {
      if (!project || settled) return
      try {
        const key = outcome()
        if (key === undefined) return
        const data: Record<string, string> = Object.create(null)
        let remaining = 50000
        for (const read of project) {
          if (read.when !== key) continue
          const matched = all(read.ref)
          if (!matched.length) return
          const el = one(matched)
          const text = el.innerText ?? el.textContent ?? ''
          remaining -= text.length
          if (remaining < 0) throw Error('PROJECTION_TOO_LARGE')
          data[read.as] = text
        }
        resolve(name === 'watch_wait' ? { matched: true } : { outcome: key, data })
      } catch (error) {
        // Confirmation may arrive later. Store errors without an unhandled rejection.
        resolve(error)
      }
      settled = true
      disconnect()
    }
    const observer = new MutationObserver(probe)
    // Changes to stylesheets and history.pushState may not mutate the DOM.
    const fallback = setInterval(probe, 250)
    const expiry = setTimeout(() => dispose(), Number(a.timeoutMs) + 1000)
    function disconnect(): void {
      observer.disconnect()
      clearInterval(fallback)
      window.removeEventListener('popstate', probe)
      window.removeEventListener('hashchange', probe)
    }
    function dispose(): void {
      disconnect()
      window.removeEventListener('pagehide', dispose)
      clearTimeout(expiry)
      state.watches.delete(a.id)
      resolve(null)
    }
    const watch: Watch = {
      // DOM actions start this watch in the same turn as the mutation. Keep
      // its first result until the main process claims it, even for a short toast.
      start(reads) {
        if (project || outcome() !== undefined) throw Error('EXPECT_ALREADY_MATCHED')
        project = reads
      },
      async confirm(reads) {
        if (!project) project = reads
        probe()
        const value = await result
        dispose()
        if (value instanceof Error) throw value
        return value
      },
      dispose
    }
    state.watches.set(a.id, watch)
    observer.observe(document, {
      subtree: true,
      attributes: true,
      characterData: true,
      childList: true
    })
    window.addEventListener('pagehide', dispose)
    window.addEventListener('popstate', probe)
    window.addEventListener('hashchange', probe)
    return name === 'watch_wait' ? watch.confirm([]) : true
  }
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
      saved?.destination !== destination(node) ||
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
    startWatch()
    el.click()
  } else if (name === 'fill' || name === 'select') {
    if (el.matches('input[type=password],input[type=file],[autocomplete=one-time-code]'))
      throw Error('USER_INPUT_REQUIRED')
    el.focus()
    startWatch()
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
