/**
 * @agentropolis/ai-sdk — Agent Preflight as Vercel AI SDK tools.
 *
 * One call before your agent pays, acts on fetched data, signs or swaps. Runs the right Agentropolis checks
 * in parallel and returns allow / warn / block with reasons, per-check status and a receipt hash.
 * A check that is down comes back as "skipped" and never counts as a pass.
 *
 * Paid per call with x402 (USDC on Base) from YOUR wallet; settles only on success.
 * Spend is bounded by maxPerCallUsd and maxPerDayUsd, which the model cannot change.
 */
import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import { x402Client, type PaymentPolicy } from '@x402/core/client';
import { registerExactEvmScheme } from '@x402/evm/exact/client';
import { decodePaymentResponseHeader, wrapFetchWithPayment } from '@x402/fetch';
import type { LocalAccount } from 'viem';

export type PreflightMode = 'pay' | 'data' | 'sign' | 'swap' | 'deep';
export const PREFLIGHT_MODES: PreflightMode[] = ['pay', 'data', 'sign', 'swap', 'deep'];
export const PREFLIGHT_PRICES_USD: Record<PreflightMode, number> = { pay: 0.01, data: 0.01, sign: 0.02, swap: 0.02, deep: 0.03 };
export const DEFAULT_BASE_URL = 'https://seenly-kit-finder.vercel.app';
const BASE_MAINNET = 'eip155:8453';
const USDC_BASE = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';

export interface PreflightCheck {
  id: string;
  name: string;
  status: 'pass' | 'warn' | 'fail' | 'skipped' | 'not_applicable';
  severity: string;
  verdict: string | null;
  summary: string;
  target?: string;
  skipped_reason?: string;
}

export interface PreflightResult {
  verdict: 'allow' | 'warn' | 'block';
  action: string;
  reasons: string[];
  checks: PreflightCheck[];
  coverage: { ran: number; passed: number; warned: number; failed: number; skipped: string[]; not_applicable: string[]; partial: boolean };
  receipt: { kit: string; version: string; mode: PreflightMode; ts: string; input_sha256: string };
  payment?: { transaction?: string; network?: string; payer?: string };
  [k: string]: unknown;
}

export interface PreflightError { error: { code: string; message: string }; charged: false }

export interface AgentPreflightOptions {
  /** viem LocalAccount that pays (e.g. privateKeyToAccount(process.env.AGENT_PRIVATE_KEY)). Needs USDC on Base; no ETH needed. */
  account: LocalAccount;
  /** Which modes to expose as tools (default: all five). */
  modes?: PreflightMode[];
  /** Hard cap per call in USD (default 0.03). Requirements above it are refused before signing. */
  maxPerCallUsd?: number;
  /** Hard cap per day in USD for this process (default 1.00). */
  maxPerDayUsd?: number;
  /** Override the service origin (default https://seenly-kit-finder.vercel.app). */
  baseUrl?: string;
  /** Custom fetch (default global fetch). */
  fetch?: typeof fetch;
}

const ADDR = z.string().regex(/^0x[0-9a-fA-F]{40}$/, '0x-prefixed 20-byte address');

export const PREFLIGHT_INPUTS = {
  pay: z.object({
    challenge: z.record(z.string(), z.unknown()).describe('The 402 payment requirements: {payTo, amount (atomic units), asset, network, resource}, or the whole 402 body with accepts[].'),
    max_price_usd: z.number().min(0).describe('Most the agent will pay for this call, in USD.'),
    domain: z.string().optional().describe('Seller domain you expect (defaults to the resource host).'),
    context: z.string().max(32000).optional().describe('Text the agent is reacting to (402 body, page, tool output), screened for payment injection.'),
    task: z.string().max(500).optional(),
  }),
  data: z.object({
    content: z.union([z.string(), z.record(z.string(), z.unknown()), z.array(z.unknown())]).describe('Fetched data or tool result the agent is about to act on.'),
    expect: z.enum(['auto', 'json', 'text']).optional(),
    source: z.enum(['tool_result', 'web_page', 'email', 'file', 'chat', 'api_response', 'other']).optional(),
    task: z.string().max(500).optional(),
  }),
  sign: z.object({
    from: ADDR.optional().describe('Signing wallet (transaction mode).'),
    to: ADDR.optional(),
    data: z.string().optional().describe('Calldata hex, "0x" for a plain transfer.'),
    value: z.string().optional().describe('Wei, decimal or 0x-hex.'),
    typedData: z.record(z.string(), z.unknown()).optional().describe('EIP-712 typed data (instead of from/to/data).'),
    signer: ADDR.optional(),
    counterparty: ADDR.optional().describe('Address to sanctions-screen; defaults to the approve/transfer recipient or `to`.'),
  }),
  swap: z.object({
    tokenAddress: ADDR.describe('Base token the agent plans to buy.'),
    sizeUsd: z.number().min(1).max(100000).optional().describe('Planned trade size in USD (default 100).'),
  }),
  deep: z.object({
    from: ADDR.optional(), to: ADDR.optional(), data: z.string().optional(), value: z.string().optional(),
    typedData: z.record(z.string(), z.unknown()).optional(), signer: ADDR.optional(), counterparty: ADDR.optional(),
  }),
} as const;

const DESCRIPTIONS: Record<PreflightMode, string> = {
  pay: 'Call BEFORE paying an x402/402 challenge. Checks payee, price, asset and network against your plan (Pay Guard), the resource URL, and the surrounding text for payment injection. Returns verdict allow | warn | block. Proceed only on allow. Costs $0.01.',
  data: 'Call BEFORE acting on fetched data or a tool result. Checks for broken/empty/placeholder data, payment-injection instructions and unsafe links. Returns verdict allow | warn | block. Costs $0.01.',
  sign: 'Call BEFORE signing a Base transaction or EIP-712 message. Simulates it (drainer approvals, permits, asset changes) and OFAC-screens the counterparty. Returns verdict allow | warn | block. Costs $0.02.',
  swap: 'Call BEFORE buying or swapping a Base token. Checks honeypot, taxes, owner powers and liquidity, and simulates the buy/sell at your size. Returns verdict allow | warn | block. Costs $0.02.',
  deep: 'Sign checks plus the signing wallet\'s open token approvals (Approval Exposure). Returns verdict allow | warn | block. Costs $0.03.',
};

export interface PreflightClient {
  /** Run one preflight. Never throws for HTTP errors: returns {error, charged:false} instead. */
  run(mode: PreflightMode, input: Record<string, unknown>): Promise<PreflightResult | PreflightError>;
  /** USD spent by this client today (UTC). */
  spentTodayUsd(): number;
}

export function createPreflightClient(opts: AgentPreflightOptions): PreflightClient {
  const baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, '');
  const maxPerCall = opts.maxPerCallUsd ?? 0.03;
  const maxPerDay = opts.maxPerDayUsd ?? 1;
  const capUnits = BigInt(Math.round(maxPerCall * 1_000_000));
  const guard: PaymentPolicy = (_v, reqs) =>
    reqs.filter((r) => r.network === BASE_MAINNET && String(r.asset).toLowerCase() === USDC_BASE && BigInt(r.amount) <= capUnits);
  const client = new x402Client();
  registerExactEvmScheme(client, { signer: opts.account, policies: [guard] });
  const paidFetch = wrapFetchWithPayment(opts.fetch ?? fetch, client);
  let day = new Date().toISOString().slice(0, 10);
  let spent = 0;
  const roll = () => { const d = new Date().toISOString().slice(0, 10); if (d !== day) { day = d; spent = 0; } };

  return {
    spentTodayUsd: () => { roll(); return spent; },
    async run(mode, input) {
      roll();
      const price = PREFLIGHT_PRICES_USD[mode];
      if (price === undefined) return { error: { code: 'invalid_mode', message: `mode must be one of ${PREFLIGHT_MODES.join(', ')}` }, charged: false };
      if (price > maxPerCall + 1e-9) return { error: { code: 'over_per_call_cap', message: `${mode} costs $${price}, above maxPerCallUsd $${maxPerCall}.` }, charged: false };
      if (spent + price > maxPerDay + 1e-9) return { error: { code: 'over_daily_cap', message: `Daily cap $${maxPerDay} reached ($${spent.toFixed(2)} spent).` }, charged: false };
      const res = await paidFetch(`${baseUrl}/api/preflight/${mode}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': '@agentropolis/ai-sdk/0.1.0' },
        body: JSON.stringify(input ?? {}),
      });
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      const pr = res.headers.get('payment-response');
      if (!res.ok) {
        const e = (body.error ?? {}) as { code?: string; message?: string };
        return { error: { code: e.code ?? `http_${res.status}`, message: e.message ?? `HTTP ${res.status}` }, charged: false };
      }
      let payment: PreflightResult['payment'];
      if (pr) {
        try {
          const s = decodePaymentResponseHeader(pr) as { transaction?: string; network?: string; payer?: string; success?: boolean };
          payment = { transaction: s.transaction, network: s.network, payer: s.payer };
          if (s.success) spent += price;
        } catch { /* header unreadable: result still valid */ }
      }
      return { ...(body as PreflightResult), payment };
    },
  };
}

/**
 * AI SDK ToolSet: preflight_pay, preflight_data, preflight_sign, preflight_swap, preflight_deep.
 * Give these to generateText / streamText / an Agent and instruct the model to proceed only on "allow".
 */
export function agentPreflightTools(opts: AgentPreflightOptions): ToolSet {
  const pf = createPreflightClient(opts);
  const modes = opts.modes ?? PREFLIGHT_MODES;
  const set: ToolSet = {};
  for (const m of modes) {
    set[`preflight_${m}`] = tool({
      description: DESCRIPTIONS[m],
      inputSchema: PREFLIGHT_INPUTS[m] as z.ZodType<Record<string, unknown>>,
      execute: async (input: Record<string, unknown>) => {
        const out = await pf.run(m, input);
        if ('error' in out) return out;
        // Keep the model-facing result compact; full per-check detail stays available on the HTTP API.
        return {
          verdict: out.verdict, action: out.action, reasons: out.reasons,
          checks: out.checks.map(({ id, status, verdict, summary, target, skipped_reason }) => ({ id, status, verdict, summary, target, skipped_reason })),
          coverage: out.coverage, receipt: out.receipt, payment: out.payment,
        };
      },
    } as never);
  }
  return set;
}

/** Convenience: run one preflight outside the model loop (e.g. as a hard gate in your own code). */
export async function preflight(mode: PreflightMode, input: Record<string, unknown>, opts: AgentPreflightOptions) {
  return createPreflightClient(opts).run(mode, input);
}
