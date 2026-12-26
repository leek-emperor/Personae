import { MCPClient } from '@mastra/mcp'
import { server } from './stdio.mjs'

const client = new MCPClient({ servers: { personae: server } })
try {
  const { personae_doctor } = await client.listTools()
  if (!personae_doctor) throw Error('Personae MCP tool missing')
  // Use tools: { personae_doctor } in a Mastra Agent while the client is open.
  const result = await personae_doctor.execute({})
  if (result?.isError) throw Error('Personae doctor failed')
  console.log(result)
} finally {
  await client.disconnect()
}
