#!/usr/bin/env node
// Read-only CLI. Needs no keys, sends nothing.
//   node bin/whopays.mjs prove <txHash> [--json]
//   node bin/whopays.mjs preflight <fromAddress> [--input 1] [--gas 60000] [--max-fee-gwei 1.2] [--payer <addr>|none] [--self-pay] [--json]
import { parseGwei } from 'viem';
import { createWhoPaysClient, preflight, prove, renderVerdict, loadDotEnv, safeLog, toJson, CONTRACTS } from '../src/index.js';

loadDotEnv('.env');
const [cmd, subject, ...rest] = process.argv.slice(2);
const flag = (name) => {
  const i = rest.indexOf(`--${name}`);
  return i === -1 ? undefined : rest[i + 1];
};
const has = (name) => rest.includes(`--${name}`);
const client = createWhoPaysClient();

if (cmd === 'prove' && subject) {
  const p = await prove(client, subject);
  safeLog(has('json') ? toJson({ ...p, evidence: undefined }) : p.text);
} else if (cmd === 'preflight' && subject) {
  const input = BigInt(flag('input') ?? 1);
  const payerFlag = flag('payer');
  const v = await preflight(client, {
    from: subject,
    to: flag('to') ?? CONTRACTS.referenceApp,
    data: flag('data') ?? `0xa444f5e9${input.toString(16).padStart(64, '0')}`,
    payer: payerFlag === 'none' ? null : payerFlag ?? CONTRACTS.challengeSponsor,
    gas: flag('gas') ? BigInt(flag('gas')) : undefined,
    maxFeePerGas: flag('max-fee-gwei') ? parseGwei(flag('max-fee-gwei')) : undefined,
    selfPay: has('self-pay'),
  });
  safeLog(has('json') ? toJson(v) : renderVerdict(v));
} else {
  safeLog('Usage:\n  node bin/whopays.mjs prove <txHash> [--json]\n  node bin/whopays.mjs preflight <fromAddress> [--input 1] [--gas 60000] [--max-fee-gwei 1.2] [--payer <addr>|none] [--self-pay] [--json]');
  process.exitCode = 1;
}
