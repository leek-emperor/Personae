type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } }
type Message = { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
type Delta = {
  content?: string
  tool_calls?: Array<{ index: number; id?: string; function?: Partial<ToolCall['function']> }>
}

// Accept ordinary JSON as well as SSE. Network chunks may split a UTF-8 character,
// a tool's JSON argument string or the delimiter between two events.
export async function completion(
  response: Response,
  partial: (text: string) => void
): Promise<Message> {
  if (!response.ok) throw Error('MODEL_HTTP_' + response.status)
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    const json = (await response.json()) as { choices?: Array<{ message?: Message }> }
    const message = json.choices?.[0]?.message
    if (!message) throw Error('INVALID_MODEL_RESPONSE')
    return message
  }
  if (!response.body) throw Error('EMPTY_RESPONSE')
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  const calls = new Map<number, ToolCall>()
  let content = '',
    pending = '',
    last = 0,
    finished = false,
    bytes = 0
  try {
    while (true) {
      const chunk = await reader.read()
      pending += chunk.done ? '\n' : chunk.value
      bytes += chunk.value?.length ?? 0
      if (bytes > 4000000) throw Error('MODEL_RESPONSE_LIMIT')
      const lines = pending.split('\n')
      pending = lines.pop()!
      for (const line of lines) {
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (!data) continue
        if (data === '[DONE]') {
          finished = true
          break
        }
        const event = JSON.parse(data)
        if (event.error) throw Error('MODEL_STREAM_ERROR')
        const choice = event.choices?.[0]
        if (!choice) continue
        const delta: Delta = choice.delta ?? {}
        if (delta.content) {
          content += delta.content
          if (Date.now() - last >= 40) {
            partial(content)
            last = Date.now()
          }
        }
        for (const item of delta.tool_calls ?? []) {
          if (!Number.isInteger(item.index) || item.index < 0 || item.index >= 8)
            throw Error('INVALID_TOOL_INDEX')
          const call: ToolCall = calls.get(item.index) ?? {
            id: '',
            type: 'function',
            function: { name: '', arguments: '' }
          }
          if (item.id) call.id = item.id
          call.function.name += item.function?.name ?? ''
          call.function.arguments += item.function?.arguments ?? ''
          calls.set(item.index, call)
        }
        if (choice.finish_reason === 'length') throw Error('MODEL_RESPONSE_LIMIT')
        if (choice.finish_reason) finished = true
      }
      if (finished || chunk.done) break
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  if (!finished) throw Error('INCOMPLETE_RESPONSE')
  return { role: 'assistant', content, tool_calls: calls.size ? [...calls.values()] : undefined }
}
