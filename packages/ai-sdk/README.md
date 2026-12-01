# @agentropolis/ai-sdk

Agent Preflight for the [Vercel AI SDK](https://ai-sdk.dev). Your agent makes one call **before** it pays, acts on fetched data, signs or swaps, and gets back `allow` / `warn` / `block` with the reasons, each check's status and a receipt hash.

- **Skipped is never pass.** If a check is down, it shows as `skipped` and the verdict is at least `warn`. If every check is down the call returns 503 and you are not charged.
- **Pay per call with x402** in USDC on Base, from your own wallet. Settlement happens only on success. There is no account and no API key.
- **Hard spend caps** (`maxPerCallUsd`, `maxPerDayUsd`) live in your code. The model can't raise them.

| Tool | Price | Checks |
| --- | --- | --- |
| `preflight_pay` | $0.01 | Pay Guard (payee, price, asset, network) + URL Safety + payment-injection screen |
| `preflight_data` | $0.01 | Payload Check + injection screen + URL Safety on links in the data |
| `preflight_sign` | $0.02 | Presign Guard (simulation, drainer approvals, permits) + OFAC screen of the counterparty |
| `preflight_swap` | $0.02 | Token Preflight + Trade Preflight (buy/sell simulation at your size) |
| `preflight_deep` | $0.03 | `sign` + Approval Exposure on the signing wallet |

## Install

```bash
npm install @agentropolis/ai-sdk ai zod viem
```

## Use

```ts
import { generateText, stepCountIs } from 'ai';
import { privateKeyToAccount } from 'viem/accounts';
import { agentPreflightTools } from '@agentropolis/ai-sdk';

const account = privateKeyToAccount(process.env.AGENT_PRIVATE_KEY as `0x${string}`); // hot wallet with a few $ of USDC on Base

const { text } = await generateText({
  model: 'openai/gpt-5-mini',
  tools: {
    ...agentPreflightTools({ account, maxPerCallUsd: 0.03, maxPerDayUsd: 1 }),
    // ...your own tools
  },
  system: 'Before you pay, act on fetched data, sign or swap, call the matching preflight tool. Proceed only if verdict is "allow".',
  prompt: 'Should I buy 0x4200000000000000000000000000000000000006 with $50?',
  stopWhen: stepCountIs(5),
});
```

Use it as a hard gate in your own code, outside the model loop:

```ts
import { preflight } from '@agentropolis/ai-sdk';

const r = await preflight('sign', { from, to, data, value }, { account });
if ('error' in r || r.verdict !== 'allow') throw new Error(`Preflight: ${'error' in r ? r.error.message : r.reasons.join('; ')}`);
```

Expose only some modes with `agentPreflightTools({ account, modes: ['pay', 'data'] })`.

## Other ways in

- MCP (Streamable HTTP, x402 per tool call): `https://seenly-kit-finder.vercel.app/api/preflight/mcp`
- HTTP: `POST https://seenly-kit-finder.vercel.app/api/preflight/{pay|data|sign|swap|deep}`
- Docs and schemas: https://seenly-kit-finder.vercel.app/preflight · Python and framework examples: https://github.com/seenly721/agentropolis-examples

Preflight is an automated, advisory check, not a guarantee. MIT licensed.
