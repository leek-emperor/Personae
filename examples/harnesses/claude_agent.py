"""Check the Claude Agent SDK's stdio connection without starting a model turn."""
import asyncio

from claude_agent_sdk import ClaudeAgentOptions, ClaudeSDKClient
from stdio_config import server


async def main():
    options = ClaudeAgentOptions(
        mcp_servers={"personae": server},
        allowed_tools=["mcp__personae__doctor"],
        setting_sources=[],
        tools=[],
    )
    async with ClaudeSDKClient(options=options) as client:
        for _ in range(60):
            status = await client.get_mcp_status()
            for item in status["mcpServers"]:
                if item["name"] != "personae" or item["status"] == "pending":
                    continue
                if item["status"] != "connected":
                    raise RuntimeError(item["status"])
                # A connected server proves discovery. Call doctor to check the desktop.
                print("Personae MCP connected")
                return
            await asyncio.sleep(0.25)
        raise TimeoutError("Personae MCP did not connect")


if __name__ == "__main__":
    asyncio.run(main())
