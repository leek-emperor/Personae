// Coalesce bursts of command, lease and navigation changes. The renderer pulls a
// fresh snapshot after invalidation, so late subscribers never need event replay.
type Topic = 'dashboard' | 'identity'
const pending = new Set<Topic>()
let timer: NodeJS.Timeout | undefined
let deliver: (topic: Topic) => void = () => {}
export function bindUpdates(sink: typeof deliver): void {
  deliver = sink
}
function invalidate(topic: Topic): void {
  pending.add(topic)
  timer ??= setTimeout(() => {
    timer = undefined
    const changes = [...pending]
    pending.clear()
    for (const kind of changes) deliver(kind)
  }, 40)
}
export function dashboardChanged(): void {
  invalidate('dashboard')
}
export function identityChanged(): void {
  invalidate('identity')
}
