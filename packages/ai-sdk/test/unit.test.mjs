import { test } from 'node:test';
import assert from 'node:assert/strict';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { agentPreflightTools, createPreflightClient, PREFLIGHT_PRICES_USD } from '../dist/index.js';

const account = privateKeyToAccount(generatePrivateKey());

test('exposes five tools with the published prices', () => {
  const tools = agentPreflightTools({ account });
  assert.deepEqual(Object.keys(tools).sort(), ['preflight_data', 'preflight_deep', 'preflight_pay', 'preflight_sign', 'preflight_swap']);
  assert.deepEqual(PREFLIGHT_PRICES_USD, { pay: 0.01, data: 0.01, sign: 0.02, swap: 0.02, deep: 0.03 });
  assert.equal(Object.keys(agentPreflightTools({ account, modes: ['swap'] })).length, 1);
});

test('refuses a mode above the per-call cap without any network call', async () => {
  let called = false;
  const pf = createPreflightClient({ account, maxPerCallUsd: 0.01, fetch: async () => { called = true; return new Response('{}'); } });
  const r = await pf.run('deep', {});
  assert.equal(r.error.code, 'over_per_call_cap');
  assert.equal(called, false);
});

test('refuses once the daily cap is reached', async () => {
  const pf = createPreflightClient({ account, maxPerDayUsd: 0.005, fetch: async () => new Response('{}') });
  const r = await pf.run('data', { content: 'x' });
  assert.equal(r.error.code, 'over_daily_cap');
});

test('returns {error, charged:false} for a 422 (never throws)', async () => {
  const pf = createPreflightClient({ account, fetch: async () => new Response(JSON.stringify({ error: { code: 'invalid_request', message: 'bad' } }), { status: 422, headers: { 'content-type': 'application/json' } }) });
  const r = await pf.run('swap', { tokenAddress: 'nope' });
  assert.equal(r.error.code, 'invalid_request');
  assert.equal(r.charged, false);
});
