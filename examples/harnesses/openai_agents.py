"""Use the local MCP transport. No model request is needed for this probe."""
import asyncio

from agents import Agent
from agents.mcp import MCPServerStdio, create_static_tool_filter
from stdio_config import server


async def main():
    async with MCPServerStdio(
        name="personae",
        params=server,
        tool_filter=create_static_tool_filter(allowed_tool_names=["doctor"]),
        client_session_timeout_seconds=15,
    ) as mcp:
        agent = Agent(name="Diagnostics", mcp_servers=[mcp])
        # Keep Runner.run(agent, ...) inside this context when adding a model.
        result = await agent.mcp_servers[0].call_tool("doctor", {})
        # MCP Python 2.x uses snake_case for model attributes.
        failed = result.is_error if hasattr(result, "is_error") else result.isError
        if failed:
            raise RuntimeError(result.content[0].text)
        print(result.content[0].text)


if __name__ == "__main__":
    asyncio.run(main())
