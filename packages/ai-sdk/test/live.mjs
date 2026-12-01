// ONE live paid call through the package (data mode, $0.01). Payer key from PAYER_FILE, never printed.
import { readFileSync } from 'node:fs';
import { privateKeyToAccount } from 'viem/accounts';
import { agentPreflightTools } from '../dist/index.js';
const account = privateKeyToAccount(JSON.parse(readFileSync(process.env.PAYER_FILE, 'utf8')).privateKey);
const tools = agentPreflightTools({ account, maxPerCallUsd: 0.01, maxPerDayUsd: 0.02 });
const out = await tools.preflight_data.execute({ content: '{"city":"Naples","temp_f":81}', expect: 'json', task: 'Get the weather' }, { toolCallId: 't', messages: [] });
console.log(JSON.stringify({ verdict: out.verdict, checks: out.checks?.map((c) => `${c.id}=${c.status}`), payment: out.payment, error: out.error }));
