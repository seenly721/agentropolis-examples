"""OpenAI Agents SDK + Agent Preflight (x402-paid MCP tools).

    python preflight_openai_agents.py            # connect + list the 5 Preflight tools (dry run, no wallet)
    python preflight_openai_agents.py --pay      # one paid preflight_swap call ($0.02) with BUYER_PRIVATE_KEY
    python preflight_openai_agents.py --agent    # an Agent that must preflight before it acts (needs OPENAI_API_KEY + --pay)

The Agents SDK's MCP client lists the tools; paid calls go through x402 (agentropolis_preflight.preflight),
capped by MAX_PAYMENT_USD (default $0.05) and Base only.
"""
import asyncio
import json

from agents.mcp import MCPServerStreamableHttp

from agentropolis_pay import AGENT, PAY
from agentropolis_preflight import PREFLIGHT_MCP_URL, preflight

SWAP = {"tokenAddress": "0x4200000000000000000000000000000000000006", "sizeUsd": 100}  # WETH on Base


async def main() -> int:
    async with MCPServerStreamableHttp(name="agent-preflight", params={"url": PREFLIGHT_MCP_URL, "timeout": 60}, cache_tools_list=True) as server:
        tools = await server.list_tools()
        print(f"Connected to {PREFLIGHT_MCP_URL}: {', '.join(t.name for t in tools)}")
    if not PAY:
        print("Dry run. Add --pay for one paid preflight_swap call ($0.02).")
        return 0
    out = await preflight("preflight_swap", SWAP)
    print("preflight_swap ->", out.get("verdict"), "|", out.get("action"), "| tx", (out.get("_payment") or {}).get("transaction"))

    if AGENT:
        from agents import Agent, Runner, function_tool

        @function_tool
        async def agent_preflight(tool: str, args_json: str) -> str:
            """Run Agent Preflight before acting. tool: preflight_pay | preflight_data | preflight_sign | preflight_swap | preflight_deep.
            args_json: the tool's JSON arguments. Returns verdict allow / warn / block with reasons. Costs $0.01-$0.03."""
            return json.dumps(await preflight(tool, json.loads(args_json)))

        agent = Agent(
            name="Careful trader",
            instructions="Before any swap, call agent_preflight with preflight_swap. Proceed only on allow; on warn ask the user; on block refuse.",
            tools=[agent_preflight],
        )
        result = await Runner.run(agent, "Should I buy $100 of WETH (0x4200000000000000000000000000000000000006) on Base?")
        print("\nAgent:\n" + str(result.final_output))
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
