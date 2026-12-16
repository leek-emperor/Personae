export type Message = { role: 'user' | 'assistant'; content: string }
export type ChatStatus = {
  identity: string
  phase: 'thinking' | 'approval' | 'tool' | 'answer'
  text: string
}
