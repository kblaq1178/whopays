// npm run boundaries, offline: plan building, prediction matching, the no-send preview, the full
// predict → send → prove run on the in-memory chain, and that keys never reach output.
import './_offline.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { generatePrivateKey } from 'viem/accounts';
import { createMockWorld } from '../src/mockSetup.js';
import { CONTRACTS, VERDICT, OUTCOME } from '../src/index.js';
import { buildPlan, checkStep, predictionMatched, runBoundaries, spoofPayerData, estimateCost } from '../src/boundaries.js';
import { renderBoundariesMarkdown, renderAttributionBlock, replaceAttributionBlock, ATTRIBUTION_START, ATTRIBUTION_END } from '../src/boundariesReport.js';

const addrs = { A: '0x28a1dEb4596ad7c1de1f8b8a7CC5b8c175Cf4BF8', B: '0xd0887Ed0876c1e9f9f6561E723baEEfeb76b2265', C: '0x61A7050b50E84D25f26d70aBB13a7F1875013Ad2' };
const planArgs = { addresses: addrs, sponsor: CONTRACTS.challengeSponsor, target: CONTRACTS.referenceApp, selector: '0xa444f5e9', sizedGas: 53477n, maxFeePerGas: 1_200_000_000n, sponsorCap: 300000n };

test('plan: 7 interleaved steps, right actors, tamper fields and expectations', () => {
  const plan = buildPlan(planArgs);
  assert.deepEqual(plan.map((s) => s.id), ['a1', 'b1', 'a2', 'b2', 'a3', 'b3', 'ctl']);
  assert.deepEqual(plan.map((s) => s.actor), ['C', 'A', 'A', 'A', 'A', 'A', 'B']);
  const [a1, b1, a2, b2, a3, b3, ctl] = plan;
  assert.equal(a1.req.payerData, spoofPayerData(addrs.A));
  assert.ok(a1.req.payerData.toLowerCase().includes(addrs.A.slice(2).toLowerCase()));
  assert.ok(b1.req.data.endsWith('0'.repeat(64)) && b1.req.gas === 53477n && b1.req.force);
  assert.equal(a2.req.value, 1n);
  assert.equal(b2.req.payer, null);
  assert.equal(b2.req.to, CONTRACTS.challengeSponsor);
  assert.equal(b2.directCtx.sender, addrs.B);
  assert.equal(a3.req.gas, 300001n);
  assert.deepEqual(b3.expect, [VERDICT.SPONSORED]);
  assert.deepEqual(ctl.expect, [VERDICT.SPONSORED]);
  assert.equal(buildPlan({ ...planArgs, includeGasCap: false }).length, 6);
});

test('prediction ↔ outcome matching', () => {
  assert.ok(predictionMatched(VERDICT.DECLINED, OUTCOME.DECLINED_SENDER_PAID));
  assert.ok(predictionMatched(VERDICT.DECLINED, 'REJECTED_BEFORE_INCLUSION'));
  assert.ok(predictionMatched(VERDICT.WILL_FAIL, OUTCOME.SPONSORED_TARGET_REVERTED));
  assert.ok(predictionMatched(VERDICT.SPONSORED, OUTCOME.SPONSORED_SUCCESS));
  assert.ok(predictionMatched(VERDICT.YOU_PAY, OUTCOME.SELF_PAID_SUCCESS));
  assert.ok(!predictionMatched(VERDICT.SPONSORED, OUTCOME.DECLINED_SENDER_PAID));
  assert.ok(!predictionMatched(VERDICT.DECLINED, OUTCOME.SPONSORED_SUCCESS));
  assert.ok(!predictionMatched(VERDICT.WILL_FAIL, 'TIMEOUT'));
});

test('checkStep: a decline that touched a budget fails; a timeout is never a pass', () => {
  const step = buildPlan(planArgs)[0];
  const proof = { outcome: OUTCOME.DECLINED_SENDER_PAID, sender: addrs.C, feeWei: 29108n * 10n ** 9n, evidence: { balances: { senderDeltaWei: -29108n * 10n ** 9n }, payerLogs: [] } };
  const q = (b, a) => ({ beforeWei: b, afterWei: a });
  const ok = checkStep(step, { prediction: { verdict: VERDICT.DECLINED }, sendStatus: 'SENT', outcome: proof.outcome, proof, quotas: { A: q(5n, 5n), B: q(7n, 7n), C: q(0n, 0n) } });
  assert.equal(ok.passed, true);
  const bad = checkStep(step, { prediction: { verdict: VERDICT.DECLINED }, sendStatus: 'SENT', outcome: proof.outcome, proof, quotas: { A: q(5n, 4n), B: q(7n, 7n), C: q(0n, 0n) } });
  assert.equal(bad.passed, false);
  assert.equal(bad.checks.allQuotasUnchanged, false);
  const to = checkStep(step, { prediction: { verdict: VERDICT.DECLINED }, sendStatus: 'TIMEOUT', outcome: 'TIMEOUT', proof: null, quotas: null });
  assert.equal(to.passed, false);
});

test('cost estimate: declines cost the sender ~30k gas, the revert costs budget only', () => {
  const fees = { effectivePriceWei: 10n ** 9n };
  assert.equal(estimateCost({}, { verdict: VERDICT.DECLINED, fees, tx: { gas: 53477n, maxFeePerGas: 12n * 10n ** 8n } }).walletWei, 30000n * 10n ** 9n);
  const r = estimateCost({}, { verdict: VERDICT.WILL_FAIL, fees, tx: { gas: 53477n, maxFeePerGas: 12n * 10n ** 8n } });
  assert.equal(r.budgetWei, 53477n * 12n * 10n ** 8n);
  assert.equal(r.walletWei, 0n);
});

test('preview: predictions as planned, nothing signed or sent, works with addresses only', async () => {
  const { client, accounts } = createMockWorld({ latencyMs: 0 });
  const actors = { A: { address: accounts.A.address }, B: { address: accounts.B.address }, C: { address: accounts.C.address } };
  const report = await runBoundaries({ client, actors, broadcast: false });
  assert.equal(client.sent.length, 0);
  assert.deepEqual(report.steps.map((s) => s.prediction.verdict), ['DECLINED', 'WILL_FAIL', 'DECLINED', 'YOU_PAY', 'DECLINED', 'SPONSORED', 'SPONSORED']);
  assert.equal(report.verdict.predictedAsPlanned, '7/7');
  assert.ok(report.steps.every((s) => !s.txHash));
  assert.equal(report.steps.find((s) => s.id === 'b2').directWillPayReturns, false);
});

test('broadcast without keys is refused before anything is read or sent', async () => {
  const { client, accounts } = createMockWorld({ latencyMs: 0 });
  const actors = { A: { address: accounts.A.address }, B: { address: accounts.B.address }, C: { address: accounts.C.address } };
  await assert.rejects(runBoundaries({ client, actors, broadcast: true }), /needs PRIVATE_KEY/);
  assert.equal(client.sent.length, 0);
});

test('broadcast on the mock chain: every prediction matches, Boundary A/B and B control pass', async () => {
  const { client, accounts } = createMockWorld({ latencyMs: 0 });
  const report = await runBoundaries({ client, actors: accounts, broadcast: true, timeoutMs: 1000 });
  assert.equal(client.sent.length, 7);
  assert.equal(report.verdict.allPassed, true, JSON.stringify(report.verdict));
  assert.equal(report.verdict.predictionsMatched, '7/7');
  const b1 = report.steps.find((s) => s.id === 'b1');
  assert.equal(b1.outcome, OUTCOME.SPONSORED_TARGET_REVERTED);
  assert.equal(b1.paddingComparison.quotaBurnedWei, 53477n * 1_200_000_000n);
  assert.equal(b1.paddingComparison.kitStyleReserveWei, 1_500_000_000_000_000n);
  const md = renderBoundariesMarkdown(report);
  assert.match(md, /ALL PASSED/);
  const doc = `# x\n\n${ATTRIBUTION_START}\nold\n${ATTRIBUTION_END}\n\ntail\n`;
  const next = replaceAttributionBlock(doc, renderAttributionBlock(report));
  assert.ok(!next.includes('\nold\n') && next.includes('tail') && next.includes('SPONSORED_TARGET_REVERTED'));
});

test('a surprise prediction stops that step from sending (expectVerdicts guard)', async () => {
  const { client, accounts } = createMockWorld({ latencyMs: 0 });
  client.state.budgets[accounts.A.address.toLowerCase()] = 0n; // A has no budget: b1/b3 become DECLINED
  const report = await runBoundaries({ client, actors: accounts, broadcast: true, timeoutMs: 1000 });
  const b1 = report.steps.find((s) => s.id === 'b1');
  assert.equal(b1.outcome, 'NOT_SENT');
  assert.equal(b1.passed, false);
  assert.equal(report.verdict.allPassed, false);
});

test('CLI: keys from .env-style variables never appear in stdout or any written file', () => {
  const out = mkdtempSync(path.join(tmpdir(), 'wp-bnd-'));
  const keys = { PRIVATE_KEY_A: generatePrivateKey(), PRIVATE_KEY_B: generatePrivateKey(), PRIVATE_KEY_C: generatePrivateKey() };
  const r = spawnSync(process.execPath, ['boundaries.mjs', '--mock', '--broadcast', '--out-dir', out], { env: { ...process.env, ...keys }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /"allPassed": true/);
  const texts = [r.stdout, r.stderr];
  const walk = (d) => readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : texts.push(readFileSync(path.join(d, e.name), 'utf8'))));
  walk(out);
  assert.ok(existsSync(path.join(out, 'evidence', 'whopays-boundaries.json')));
  for (const t of texts) for (const k of Object.values(keys)) {
    assert.ok(!t.toLowerCase().includes(k.slice(2).toLowerCase()), 'a private key leaked into output');
  }
});

test('CLI: --address-only refuses --broadcast', () => {
  const r = spawnSync(process.execPath, ['boundaries.mjs', '--address-only', '--broadcast', '--a', addrs.A, '--b', addrs.B, '--c', addrs.C], { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /can only preview/);
});
