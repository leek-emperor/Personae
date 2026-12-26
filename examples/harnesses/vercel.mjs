import { createMCPClient } from '@ai-sdk/mcp'
import { StdioMCPTransport } from '@ai-sdk/mcp/mcp-stdio'
import { server } from './stdio.mjs'

const client = await createMCPClient({ transport: new StdioMCPTransport(server) })
try {
  const { doctor } = await client.tools()
  // Pass tools: { doctor } to generateText while the client is open.
  const result = await doctor.execute({}, { toolCallId: 'probe-1', messages: [] })
  if (result.isError) throw Error('Personae doctor failed')
  console.log(result.content)
} finally {
  await client.close()
}
