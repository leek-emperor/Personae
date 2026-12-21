import { BrowserWindow, type WebContents } from 'electron'

// One unthrottled page affects the whole BrowserWindow. Only register dedicated
// identity windows. Never register the shared dashboard or a site's popups.
type Release = () => void
const allowed = new WeakMap<BrowserWindow, Map<WebContents, Set<Release>>>()
const noop = (): void => {}

export function stopBoost(host: BrowserWindow): void {
  const pages = allowed.get(host)
  if (!pages) return
  for (const holders of pages.values()) for (const release of holders) release()
}

export function setBoostEnabled(host: BrowserWindow, enabled: boolean): void {
  if (enabled) {
    if (!allowed.has(host)) allowed.set(host, new Map())
  } else {
    stopBoost(host)
    allowed.delete(host)
  }
}

export function boost(wc: WebContents, signal: AbortSignal): Release {
  if (wc.isDestroyed() || signal.aborted) return noop
  const host = BrowserWindow.fromWebContents(wc)
  const pages = host && allowed.get(host)
  if (!pages) return noop
  let holders = pages.get(wc)
  if (!holders) {
    // Leave an existing non-default setting untouched.
    if (!wc.getBackgroundThrottling()) return noop
    wc.setBackgroundThrottling(false)
    holders = new Set()
    pages.set(wc, holders)
  }
  const release = (): void => {
    if (!holders.delete(release)) return
    clearTimeout(timer)
    signal.removeEventListener('abort', release)
    wc.off('destroyed', release)
    if (holders.size) return
    pages.delete(wc)
    if (!wc.isDestroyed()) wc.setBackgroundThrottling(true)
  }
  const timer = setTimeout(release, 90_000)
  holders.add(release)
  wc.once('destroyed', release)
  signal.addEventListener('abort', release, { once: true })
  return release
}
