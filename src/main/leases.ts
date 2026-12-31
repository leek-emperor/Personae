import { randomUUID } from 'node:crypto'
import type { Session } from '../shared/sessions'

interface Lease extends Session {
  owner: string
  ttl: number
  lifetime: AbortController
  generation: number
}

interface Waiter {
  grant(): void
  cancel(): void
}

// All transitions happen synchronously in Electron's main process. A waiter gets
// the lease before its promise resolves; no competing caller can steal the slot.
export class Leases {
  private active = new Map<string, Lease>()
  private waiting = new Map<string, Set<Waiter>>()
  private observers = new Map<string, AbortController>()
  private busy = new Map<string, AbortController>()
  private publish: (id: string, state: Session | null) => void

  constructor(publish: (id: string, state: Session | null) => void) {
    this.publish = publish
  }

  state(id: string): Session | null {
    const lease = this.active.get(id)
    if (!lease) return null
    const { identity, clientName, status, action, startedAt, expiresAt, reason } = lease
    return {
      identity,
      clientName,
      status,
      action: action || (this.observers.has(id) ? 'watch_page' : action),
      startedAt,
      expiresAt,
      reason,
      queue: this.waiting.get(id)?.size ?? 0
    }
  }

  list(): Session[] {
    return Array.from(this.active.keys(), (id) => this.state(id)!)
  }

  expire(): void {
    for (const [id, lease] of this.active) {
      // A pause is a control barrier, never a timeout to bypass. An in-flight
      // action owns its slot until it settles, including after cancellation.
      if (lease.status === 'running' && !this.isBusy(id) && lease.expiresAt <= Date.now()) {
        this.release(id, 'local')
      }
    }
  }

  private grant(id: string, owner: string, clientName: string, ttl: number): Lease {
    const now = Date.now()
    const lease: Lease = {
      identity: id,
      owner,
      clientName,
      status: 'running',
      action: '',
      startedAt: now,
      expiresAt: now + ttl,
      ttl,
      lifetime: new AbortController(),
      generation: 0,
      queue: 0
    }
    this.active.set(id, lease)
    this.publish(id, this.state(id))
    return lease
  }

  // A short-lived job can borrow its caller's existing lease. Otherwise use
  // a distinct owner so cleanup cannot interrupt a concurrent caller or watch.
  scope(id: string, client: string): { owner: string; finish(): void } | undefined {
    this.expire()
    if (this.active.get(id)?.owner === client) return
    const owner = 'parallel:' + randomUUID()
    return {
      owner,
      finish: () => {
        const lease = this.active.get(id)
        if (lease?.owner !== owner) return
        if (lease.status === 'running') this.release(id, owner)
        else lease.owner = 'local' // Preserve the pause barrier until the user resumes.
      }
    }
  }

  acquire(
    id: string,
    owner: string,
    clientName: string,
    ttl?: number,
    wait = 0,
    signal?: AbortSignal
  ): Lease | Promise<Lease> {
    signal?.throwIfAborted()
    this.expire()
    const current = this.active.get(id)
    if (current?.owner === owner) {
      if (current.status !== 'running') throw Error('SESSION_PAUSED')
      if (ttl !== undefined) current.ttl = ttl
      current.expiresAt = Date.now() + current.ttl
      return current
    }
    if (!current && !this.isBusy(id)) return this.grant(id, owner, clientName, ttl ?? 60000)
    if (!wait) throw Error('SESSION_BUSY')
    const line = this.waiting.get(id) ?? new Set<Waiter>()
    if (line.size >= 32) throw Error('SESSION_QUEUE_FULL')
    this.waiting.set(id, line)
    return new Promise<Lease>((resolve, reject) => {
      const remove = (): void => {
        signal?.removeEventListener('abort', waiter.cancel)
        clearTimeout(timer)
        line.delete(waiter)
        if (!line.size) this.waiting.delete(id)
      }
      const waiter: Waiter = {
        grant: () => {
          remove()
          resolve(this.grant(id, owner, clientName, ttl ?? 60000))
        },
        cancel: () => {
          remove()
          reject(Error('SESSION_CANCELLED'))
        }
      }
      const timer = setTimeout(() => {
        remove()
        reject(Error('SESSION_TIMEOUT'))
      }, wait)
      line.add(waiter)
      signal?.addEventListener('abort', waiter.cancel, { once: true })
    })
  }

  private next(id: string): void {
    if (this.active.has(id) || this.isBusy(id)) return
    const first = this.waiting.get(id)?.values().next().value
    if (first) first.grant()
    else this.publish(id, null)
  }

  cancelQueue(id: string): void {
    this.waiting.get(id)?.forEach((waiter) => waiter.cancel())
  }

  release(id: string, owner: string): boolean {
    const current = this.active.get(id)
    if (!current) return false
    if (owner !== 'local') {
      if (current.owner !== owner) throw Error('NOT_SESSION_OWNER')
      if (current.status !== 'running') {
        // The owner has exited, but only the user may lift a pause or takeover.
        current.owner = 'local'
        return true
      }
    }
    this.busy.get(id)?.abort(Error('SESSION_INTERRUPTED'))
    this.observers.get(id)?.abort(Error('SESSION_INTERRUPTED'))
    current.lifetime.abort()
    this.active.delete(id)
    this.next(id)
    return true
  }

  control(id: string, status: Session['status'], reason?: string): Session | null {
    let current = this.active.get(id)
    if (!current) {
      if (status === 'running') return null
      current = this.grant(id, 'local', 'Personae', 60000)
    }
    if (status === 'running' && current.owner === 'local' && !this.busy.has(id)) {
      this.release(id, 'local')
      return null
    }
    this.busy.get(id)?.abort(Error('SESSION_INTERRUPTED'))
    this.observers.get(id)?.abort(Error('SESSION_INTERRUPTED'))
    current.status = status
    current.reason = reason
    current.lifetime.abort()
    current.lifetime = new AbortController()
    current.generation++
    current.expiresAt = status === 'running' ? Date.now() + current.ttl : 0
    const state = this.state(id)
    this.publish(id, state)
    return state
  }

  async localRun(
    id: string,
    action: string,
    execute: (guard: () => void, signal: AbortSignal) => Promise<unknown>
  ): Promise<unknown> {
    if (this.isBusy(id)) throw Error('ACTION_IN_PROGRESS')
    const current = this.active.get(id)
    if (current && current.status === 'running') throw Error('SESSION_BUSY')
    const lease = current ?? this.grant(id, 'local', 'Personae', 60000)
    try {
      return await this.run(lease, action, execute, true)
    } finally {
      if (!current && this.active.get(id) === lease && lease.status === 'running')
        this.release(id, 'local')
    }
  }

  isBusy(id: string): boolean {
    return this.busy.has(id) || this.observers.has(id)
  }

  ownerSignal(id: string, owner: string): AbortSignal {
    this.expire()
    const lease = this.active.get(id)
    if (!lease || lease.owner !== owner) throw Error('NOT_SESSION_OWNER')
    this.assertCurrent(lease)
    return lease.lifetime.signal
  }

  assertCurrent(lease: Lease): void {
    if (this.active.get(lease.identity) !== lease || lease.status !== 'running')
      throw Error('SESSION_INTERRUPTED')
  }

  async run(
    lease: Lease,
    action: string,
    execute: (guard: () => void, signal: AbortSignal) => Promise<unknown>,
    local = false
  ): Promise<unknown> {
    const { identity: id, generation } = lease
    // A single passive observer may overlap the owner's writer. Both stop
    // immediately when the lease is revoked, paused or handed to a person.
    const observe = action === 'watch_page' && !local
    const lane = observe ? this.observers : this.busy
    if (lane.has(id)) throw Error(observe ? 'WATCH_BUSY' : 'ACTION_IN_PROGRESS')
    const guard = (): void => {
      if (
        this.active.get(id) !== lease ||
        lease.generation !== generation ||
        (!local && lease.status !== 'running')
      )
        throw Error('SESSION_INTERRUPTED')
    }
    guard()
    const controller = new AbortController()
    lane.set(id, controller)
    if (!observe) lease.action = action
    try {
      this.publish(id, this.state(id))
      const result = await execute(guard, controller.signal)
      guard()
      return result
    } finally {
      lane.delete(id)
      if (!observe) lease.action = ''
      if (this.active.get(id) === lease) {
        if (lease.status === 'running') lease.expiresAt = Date.now() + lease.ttl
        this.publish(id, this.state(id))
      } else this.next(id)
    }
  }
}
