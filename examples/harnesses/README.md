# Local agent integrations

Start Personae on this machine. From the repository root run `cd examples/harnesses`. Choose one row. Use a Python virtual environment or install the JS packages locally with the flags shown. The stdio examples launch this checkout's MCP server with Node.js. Python 3.11+ and Node 22.13+ are recommended.

| Framework                                                                        | Setup                                                                            | Probe                       |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | --------------------------- |
| [OpenAI Agents SDK](https://openai.github.io/openai-agents-python/mcp/)          | `python -m pip install openai-agents`                                            | `python openai_agents.py`   |
| [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/python)             | `python -m pip install claude-agent-sdk`                                         | `python claude_agent.py`    |
| [LangChain and LangGraph](https://docs.langchain.com/oss/python/langchain/tools) | `python -m pip install langchain langgraph ../../packages/personae-python`       | `python langchain_graph.py` |
| [Mastra](https://mastra.ai/docs/connections/mcp)                                 | `npm install --prefix . --no-save --package-lock=false @mastra/core @mastra/mcp` | `node mastra.mjs`           |
| [Vercel AI SDK](https://ai-sdk.dev/cookbook/node/mcp-tools)                      | `npm install --prefix . --no-save --package-lock=false @ai-sdk/mcp ai`           | `node vercel.mjs`           |

These examples make no model request. Claude checks MCP server discovery through its own runtime, which may require local sign-in. The other probes run `doctor` to verify desktop connectivity. LangGraph wraps the [Python SDK](../../packages/personae-python/README.md) in one narrow tool and needs no Node installation.

Keep the connection open for the entire task. Expose only the tools you need, check permissions before adding write operations, and release sessions on exit. The Claude SDK's `allowed_tools` pre-approves the named tool. It does not hide other MCP tools. For multi-role work use a stable client throughout [scenario execution](../../docs/scenarios.md).
