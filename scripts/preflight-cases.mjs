#!/usr/bin/env node
// npm run preflight-cases [-- --write-evidence] [-- --out <file>]
// Writes reports/preflight-cases.json by default (reports/ is git-ignored). With --write-evidence it rewrites the tracked
// evidence/preflight-cases.json instead, whose timestamps and live block numbers then change.
// Generates reproducible preflight decisions (inputs → verdict → reason) for the
// edge cases a sponsored-tx client hits. Keyless and read-only: nothing is signed or sent.
// Every case is labeled with its source: "live" (real reads on the public Atlantic RPC at a stated block) or
// "mock" (WhoPays' in-memory chain, for states the live sponsor is not in, such as exiting or below the water level).
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { encodeFunctionData, parseGwei } from 'viem';
import { createWhoPaysClient, preflight, createMockClient, safeLog, safeWriteFile, toJson, CONTRACTS } from '../src/index.js';
import { referenceAppAbi } from '../src/constants.js';
import { friendlyError } from '../src/cliErrors.js';

const argv = process.argv.slice(2);
const oi = argv.indexOf('--out');
const writeEvidence = argv.includes('--write-evidence');
const out = path.resolve(oi !== -1 ? argv[oi + 1] : writeEvidence ? 'evidence/preflight-cases.json' : 'reports/preflight-cases.json');

// Public challenge accounts (the same addresses as evidence/whopays-boundaries.json). No keys involved.
const A = '0x28a1dEb4596ad7c1de1f8b8a7CC5b8c175Cf4BF8';
const B = '0xd0887Ed0876c1e9f9f6561E723baEEfeb76b2265';
const C = '0x61A7050b50E84D25f26d70aBB13a7F1875013Ad2';
const RUN = (n) => encodeFunctionData({ abi: referenceAppAbi, functionName: 'run', args: [BigInt(n)] });
const PING = encodeFunctionData({ abi: referenceAppAbi, functionName: 'ping' });
const base = { to: CONTRACTS.referenceApp, payer: CONTRACTS.challengeSponsor, data: RUN(1) };

const summarize = (v) => ({
  verdict: v.verdict,
  whoPays: v.whoPays,
  headline: v.headline,
  policyDecision: v.policy?.decision ?? null,
  willPayDryRun: v.willPayDryRun?.approved ?? null,
  reasons: v.reasons,
  advice: v.advice.map((a) => ({ code: a.code, text: a.text })),
  warnings: v.warnings.map((w) => ({ code: w.code, text: w.text })),
  reserveWei: v.reserveWei,
  remainingWei: v.remainingWei ?? v.policy?.remainingWei ?? null,
  atBlock: v.atBlock,
  signedFieldsWouldBe: { gas: v.tx.gas, maxFeePerGas: v.tx.maxFeePerGas, nonce: v.tx.nonce },
});

function mockWorld(over = {}) {
  const client = createMockClient({
    accounts: {
      [A]: { balanceWei: 19_804_090_000_000_000n, budgetWei: over.budgetA ?? 18_050_793_200_000_000n, granted: true, nonce: 16 },
      [B]: { balanceWei: 19_979_000_000_000_000n, budgetWei: 9_401_057_600_000_000n, granted: true, nonce: 3 },
      [C]: { balanceWei: 19_920_760_000_000_000n, budgetWei: 0n, granted: false, nonce: 3 },
    },
  });
  Object.assign(client.state, over.state ?? {});
  return client;
}

const cases = [
  { id: 'c-not-granted', title: 'Account C (never granted a budget) asks for a sponsored run(1)', source: 'live', req: { ...base, from: C } },
  { id: 'quota-exhausted-right-size', title: "A's budget is nearly used up and the request is padded (150,000 gas at 10 gwei): too big to fit, but a right-sized request would", source: 'mock', mock: { budgetA: 100_000_000_000_000n }, req: { ...base, from: A, gas: 150000n, maxFeePerGas: parseGwei('10') } },
  { id: 'quota-fully-exhausted', title: 'A granted account whose budget is completely spent', source: 'mock', mock: { budgetA: 0n }, req: { ...base, from: A } },
  { id: 'wrong-target', title: 'A asks ChallengeSponsor to pay for run(1) sent to a different address (B, an EOA) instead of ReferenceApp', source: 'live', req: { ...base, from: A, to: B } },
  { id: 'wrong-selector', title: 'A asks ChallengeSponsor to pay for ReferenceApp.ping() instead of run(uint256)', source: 'live', req: { ...base, from: A, data: PING } },
  { id: 'sponsor-exiting', title: 'The sponsor has a pending SponsorRegistry withdrawal (exit)', source: 'mock', mock: { state: { withdrawal: 409_994_382_192_000_000_000n } }, req: { ...base, from: A } },
  { id: 'below-water-level', title: 'The sponsor is locked at 399 PROS with a 20 gwei cap (estimated water level 400 PROS)', source: 'mock', mock: { state: { locked: 399n * 10n ** 18n } }, req: { ...base, from: A } },
  { id: 'live-near-water-level', title: 'A right-sized run(1) from A today: sponsored, but the live pool sits just above its estimated water level', source: 'live', req: { ...base, from: A } },
];

const results = [];
let live = null;
for (const c of cases) {
  const client = c.source === 'live' ? (live ??= createWhoPaysClient()) : mockWorld(c.mock);
  const sourceText = c.source === 'live' ? (client.isPublicRpc ? 'live: real read-only calls on the public Atlantic RPC' : 'live: real read-only calls on a custom Atlantic RPC') : 'mock: WhoPays in-memory chain (simulated state)';
  try {
    const v = await preflight(client, c.req);
    results.push({ id: c.id, title: c.title, source: sourceText, inputs: c.req, mockState: c.mock ?? null, result: summarize(v) });
    safeLog(`${c.id.padEnd(27)} [${c.source}] ${v.verdict.padEnd(9)} ${v.policy?.decision ?? ''}`);
  } catch (err) {
    results.push({ id: c.id, title: c.title, source: sourceText, inputs: c.req, error: friendlyError(err, client).message });
    safeLog(`${c.id.padEnd(27)} [${c.source}] ERROR ${friendlyError(err, client).message}`);
  }
}

// RPC down: a real attempt against an endpoint that refuses connections (simulated outage, no retries).
{
  const client = createWhoPaysClient({ rpcUrl: 'http://127.0.0.1:9', retryCount: 0, timeoutMs: 5000 });
  const req = { ...base, from: A };
  let entry;
  try {
    await preflight(client, req);
    entry = { error: 'unexpected: the unreachable RPC answered' };
  } catch (err) {
    const f = friendlyError(err, { isPublicRpc: true });
    entry = { verdict: 'NO_VERDICT', exitCodeCli: f.exitCode, message: f.message.replace('the public RPC (atlantic.dplabs-internal.com)', 'the RPC') };
  }
  results.push({ id: 'rpc-down', title: 'The RPC is unreachable', source: 'simulated outage: a real request to a local endpoint that refuses connections (http://127.0.0.1:9, no retries)', inputs: req, result: entry });
  safeLog(`${'rpc-down'.padEnd(27)} [simulated] ${entry.verdict ?? 'ERROR'} exit ${entry.exitCodeCli ?? '?'}`);
}

mkdirSync(path.dirname(out), { recursive: true });
safeWriteFile(out, `${toJson({ tool: 'whopays preflight-cases', generatedAt: new Date().toISOString(), note: 'Keyless and read-only: nothing was signed or sent. "live" cases are real reads on Atlantic at the stated block; "mock" cases use the in-memory chain for sponsor states that the live sponsor is not in.', cases: results })}\n`);
safeLog(`\nWrote ${path.relative(process.cwd(), out)} (${results.length} cases).`);
if (!writeEvidence && oi === -1) safeLog('The tracked evidence/preflight-cases.json was left unchanged. Use --write-evidence to update it.');
