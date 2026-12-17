export interface Channel {
  send(message: Record<string, unknown>): Promise<void>
  close(): void
}
export function connect(
  endpoint: string,
  code: string,
  role: 'host' | 'peer',
  onMessage: (message: Record<string, unknown>) => Promise<void>,
  onEnd: () => void
): Promise<Channel>
