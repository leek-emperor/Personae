import { dashboardChanged } from './events'
import { app, type WebContents } from 'electron'
import { identityManager } from './identity'
import type { Account } from '../shared/sessions'

// Hints, never authorization decisions. Only inspect visible UI or published
// account metadata in an isolated world. Do not read cookie or input values.
const inspectPage = `(() => {
  const host = location.hostname
  const visible = selector => Array.from(document.querySelectorAll(selector))
    .find(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
  const signedIn = (name, avatar) => ({
    status: 'signed_in',
    name: name?.trim().slice(0, 80),
    avatar: avatar?.currentSrc || avatar?.src
  })
  const signedOut = {status:'signed_out'}
  if (host === 'github.com') {
    const name = document.querySelector('meta[name="user-login"]')?.content
    if (name) return signedIn(name, visible('button[data-login] img.avatar, img.avatar-user[alt="@'+CSS.escape(name)+'"]'))
    if (visible('a[href^="/login"]')) return signedOut
  }
  if(host==='baijiahao.baidu.com'||host==='mbd.baidu.com'){
    const name=visible('.author-info-wrap .domain a, .home-content .item-wrapper:first-child .item-content')
    if(name?.innerText.trim() && visible('.author-info-wrap .author-avatar img, .home-content img.user-avatar, .cheetah-public img[alt="头像"]'))return signedIn(name.innerText)
    if(location.pathname.startsWith('/builder/theme/bjh/login') && visible('form, input[type=password]'))return signedOut
  }
  if (host === 'www.baidu.com') {
    const name = visible('.s-top-username, #s-top-username')
    if (name) return signedIn(name.innerText, visible('.s-top-img-wrapper img'))
    if (visible('#s-top-loginbtn')) return signedOut
  }
  if (host === 'www.google.com' || host === 'mail.google.com') {
    const profile = visible('a[href*="accounts.google.com/SignOutOptions"]')
    if (profile) return signedIn(profile.getAttribute('aria-label'),profile.querySelector('img'))
    if (visible('a[href*="accounts.google.com/ServiceLogin"]')) return signedOut
  }
  if (visible('form input[type=password][autocomplete=current-password]')) return signedOut
  if (visible('a[href="/logout"], button[name="logout"]')) return signedIn()
  return {status:'unknown'}
})()`

const cache = new Map<string, Map<string, Account>>()
const watching = new WeakMap<WebContents, NodeJS.Timeout>()
let expired: (id: string) => void

function address(wc: WebContents): URL {
  const url = new URL(wc.getURL())
  if (!['http:', 'https:'].includes(url.protocol)) throw Error('NOT_A_WEBSITE')
  return url
}

function store(id: string, account: Account, manual = false): Account {
  const sites = cache.get(id) ?? new Map<string, Account>()
  const previous = sites.get(account.host)
  if (previous && account.status === 'unknown' && !manual) return account
  if (!manual && previous?.status === 'signed_in' && account.status === 'signed_out') expired(id)
  sites.delete(account.host)
  sites.set(account.host, account)
  if (sites.size > 64) sites.delete(sites.keys().next().value!)
  cache.set(id, sites)
  dashboardChanged()
  return account
}

export function markAccount(id: string, args: Record<string, unknown>): Account {
  const { host } = address(identityManager.page(id))
  const { status, name } = args
  if (status !== 'signed_in' && status !== 'signed_out') throw Error('INVALID_ACCOUNT_STATUS')
  return store(
    id,
    {
      host,
      status,
      name: typeof name === 'string' ? name.trim().slice(0, 80) : undefined,
      checkedAt: Date.now()
    },
    true
  )
}

export async function checkAccount(id: string, wc: WebContents): Promise<Account> {
  const url = address(wc)
  const result = await wc.executeJavaScriptInIsolatedWorld(1030, [{ code: inspectPage }])
  if (
    wc.isDestroyed() ||
    wc.getURL() !== url.href ||
    identityManager.identityOfWebContents(wc.id) !== id
  )
    throw Error('PAGE_CHANGED')
  const account: Account = {
    host: url.host,
    status: result.status,
    name: result.name,
    checkedAt: Date.now()
  }
  // Never pass arbitrary website URLs to the privileged dashboard.
  if (result.avatar && URL.canParse(result.avatar)) {
    const avatar = new URL(result.avatar)
    if (
      avatar.protocol === 'https:' &&
      ['avatars.githubusercontent.com', 'lh3.googleusercontent.com', 'himg.bdimg.com'].includes(
        avatar.host
      ) &&
      !avatar.username &&
      !avatar.password
    ) {
      account.avatar = avatar.origin + avatar.pathname
    }
  }
  return store(id, account)
}

export function accountList(): Record<string, Account[]> {
  return Object.fromEntries(
    Array.from(cache, ([id, sites]) => [id, Array.from(sites.values()).reverse()])
  )
}

export function forgetAccounts(id: string): void {
  if (cache.delete(id)) dashboardChanged()
}

export function watchAccounts(notify: (id: string) => void): void {
  expired = notify
  app.on('web-contents-created', (_, wc) => {
    const schedule = (): void => {
      if (wc.isDestroyed()) return
      const id = identityManager.identityOfWebContents(wc.id)
      if (!id) return
      clearTimeout(watching.get(wc))
      watching.set(
        wc,
        setTimeout(() => {
          if (!wc.isDestroyed())
            void checkAccount(id, wc).catch(() => {
              /* navigated or closed */
            })
        }, 1200)
      )
    }
    wc.on('did-finish-load', schedule)
    wc.on('did-navigate-in-page', (_event, _url, main) => {
      if (main) schedule()
    })
    wc.once('destroyed', () => clearTimeout(watching.get(wc)))
  })
}
