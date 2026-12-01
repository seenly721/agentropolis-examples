"""Agent Preflight over MCP, paid with x402 from YOUR OWN wallet (USDC on Base).

One call before your agent pays, acts on fetched data, signs or swaps -> allow / warn / block.
A check that is down comes back as "skipped" and never counts as a pass.

    python agentropolis_preflight.py            # list the 5 tools + show the price quote (dry run, no wallet needed)
    python agentropolis_preflight.py --pay      # one paid data-mode call ($0.01) with BUYER_PRIVATE_KEY

Tools (same price over HTTP at https://seenly-kit-finder.vercel.app/api/preflight/<mode>):
    preflight_pay  $0.01   before paying an x402 / 402 challenge
    preflight_data $0.01   before acting on fetched data or a tool result
    preflight_sign $0.02   before signing a Base transaction or EIP-712 message
    preflight_swap $0.02   before buying / swapping a Base token
    preflight_deep $0.03   sign checks + the wallet's open token approvals
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
from typing import Any

from agentropolis_pay import MAX_PAYMENT_USD, NETWORK, buyer_key

PREFLIGHT_MCP_URL = os.getenv("PREFLIGHT_MCP_URL", "https://seenly-kit-finder.vercel.app/api/preflight/mcp")
TOOLS = {"preflight_pay": 0.01, "preflight_data": 0.01, "preflight_sign": 0.02, "preflight_swap": 0.02, "preflight_deep": 0.03}


def _parse(result: Any) -> dict:
    content = getattr(result, "content", None) or []
    for c in content:
        text = c.get("text") if isinstance(c, dict) else getattr(c, "text", None)
        if text:
            try:
                return json.loads(text)
            except ValueError:
                return {"text": text}
    return {}


async def preflight(tool: str, args: dict, pay: bool = True) -> dict:
    """Call one Agent Preflight MCP tool. Pays at most MAX_PAYMENT_USD (default $0.05), Base only.

    Returns the verdict JSON ({verdict, action, reasons, checks, coverage, receipt}) plus `_payment`
    (settlement tx) when paid, or `_quote` (the price asked) when pay=False.
    """
    from mcp import ClientSession
    from mcp.client.streamable_http import streamablehttp_client

    if tool not in TOOLS:
        raise ValueError(f"tool must be one of {', '.join(TOOLS)}")
    async with streamablehttp_client(PREFLIGHT_MCP_URL) as (read, write, _):
        async with ClientSession(read, write) as session:
            await session.initialize()
            if not pay:
                r = await session.call_tool(tool, args)  # unpaid: the server answers with the x402 payment requirements
                return {"_quote": _parse(r) or str(r)[:400]}

            from eth_account import Account
            from x402 import x402Client
            from x402.mcp.client import x402MCPSession
            from x402.mechanisms.evm.exact.register import register_exact_evm_client
            from x402.mechanisms.evm.signers import EthAccountSigner

            cap = round(MAX_PAYMENT_USD * 1_000_000)

            def guard(_version, reqs):  # refuse anything above the cap or off Base
                return [r for r in reqs if r.network == NETWORK and int(r.get_amount()) <= cap]

            client = x402Client()
            register_exact_evm_client(client, EthAccountSigner(Account.from_key(buyer_key())), policies=[guard])
            paid = x402MCPSession(session, client, True)
            r = await paid.call_tool(tool, args)
            out = _parse(r)
            if r.payment_made and r.payment_response:
                pr = r.payment_response
                out["_payment"] = {"transaction": getattr(pr, "transaction", None), "network": getattr(pr, "network", None), "success": getattr(pr, "success", None)}
            return out


async def list_tools() -> list[str]:
    from mcp import ClientSession
    from mcp.client.streamable_http import streamablehttp_client

    async with streamablehttp_client(PREFLIGHT_MCP_URL) as (read, write, _):
        async with ClientSession(read, write) as session:
            await session.initialize()
            return [t.name for t in (await session.list_tools()).tools]


SAMPLE = {
    "content": '{"city": "Naples", "temp_f": 81, "source": "https://open-meteo.com"}',
    "expect": "json",
    "task": "Get today's weather",
}


async def main() -> int:
    print(f"{PREFLIGHT_MCP_URL}: {', '.join(await list_tools())}")
    pay = "--pay" in sys.argv
    out = await preflight("preflight_data", SAMPLE, pay=pay)
    if not pay:
        print("Dry run (no payment). Quote:", json.dumps(out)[:600])
        return 0
    print("verdict:", out.get("verdict"), "|", out.get("action"))
    for c in out.get("checks", []):
        print(f"  {c['id']}: {c['status']}" + (f" ({c.get('skipped_reason')})" if c.get("skipped_reason") else ""))
    print("payment:", out.get("_payment"))
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
