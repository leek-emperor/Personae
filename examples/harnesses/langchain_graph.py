"""Register a narrow LangChain tool and invoke it from a LangGraph node."""
from langchain.messages import AIMessage
from langchain.tools import tool
from langgraph.graph import END, START, MessagesState, StateGraph
from langgraph.prebuilt import ToolNode
from personae import Client


@tool
def personae_doctor() -> dict:
    """Check whether the local desktop supports multi-role scenarios."""
    status = Client().doctor()
    return {"version": status["desktopVersion"], "scenarios": status["capabilities"].get("scenario")}


if __name__ == "__main__":
    node = ToolNode([personae_doctor], handle_tool_errors=False)
    graph = StateGraph(MessagesState)
    graph.add_node("tools", node)
    graph.add_edge(START, "tools")
    graph.add_edge("tools", END)
    call = {"name": personae_doctor.name, "args": {}, "id": "probe-1"}
    result = graph.compile().invoke({"messages": [AIMessage(content="", tool_calls=[call])]})
    print(result["messages"][-1].content)
