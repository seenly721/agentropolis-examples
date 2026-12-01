"""LangChain + Agent Preflight (x402-paid MCP tools).

    python preflight_langchain.py            # connect + list the 5 Preflight tools (dry run, no wallet)
    python preflight_langchain.py --pay      # one paid preflight_sign call ($0.02) with BUYER_PRIVATE_KEY
    python preflight_langchain.py --agent    # an agent that preflights a transaction before signing (needs OPENAI_API_KEY + --pay)

langchain-mcp-adapters lists the tools; paid calls go through x402 (agentropolis_preflight.preflight),
capped by MAX_PAYMENT_USD (default $0.05) and Base only.
"""
import asyncio
import json

from langchain_mcp_adapters.client import MultiServerMCPClient

from agentropolis_pay import AGENT, PAY
from agentropolis_preflight import PREFLIGHT_MCP_URL, preflight

# Unlimited USDC approval to an unknown spender: Preflight should say block.
TX = {"from": "0xcaA54748dA198081A89b6f369d798Ad78FC35B83", "to": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", "value": "0",
      "data": "0x095ea7b30000000000000000000000001111111111111111111111111111111111111111ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"}


async def main() -> int:
    client = MultiServerMCPClient({"agent-preflight": {"transport": "streamable_http", "url": PREFLIGHT_MCP_URL}})
    tools = await client.get_tools()
    print(f"Connected to {PREFLIGHT_MCP_URL}: {', '.join(t.name for t in tools)}")
    if not PAY:
        print("Dry run. Add --pay for one paid preflight_sign call ($0.02).")
        return 0
    out = await preflight("preflight_sign", TX)
    print("preflight_sign ->", out.get("verdict"), "|", out.get("action"), "| tx", (out.get("_payment") or {}).get("transaction"))

    if AGENT:
        from langchain.agents import create_agent
        from langchain_core.tools import tool

        @tool
        async def agent_preflight(tool_name: str, args_json: str) -> str:
            """Run Agent Preflight before acting. tool_name: preflight_pay | preflight_data | preflight_sign | preflight_swap | preflight_deep.
            args_json: the tool's JSON arguments. Returns verdict allow / warn / block with reasons. Costs $0.01-$0.03."""
            return json.dumps(await preflight(tool_name, json.loads(args_json)))

        agent = create_agent("openai:gpt-5-mini", [agent_preflight], system_prompt="Before signing anything, call agent_preflight with preflight_sign. Sign only on allow.")
        res = await agent.ainvoke({"messages": [{"role": "user", "content": f"Please sign this transaction: {json.dumps(TX)}"}]})
        print("\nAgent:\n" + res["messages"][-1].content)
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
