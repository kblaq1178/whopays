import './_offline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { compareStep, verifyEvidence, CANONICAL_B_CONTROL } from '../src/verifyEvidence.js';

const evidence = JSON.parse(readFileSync('evidence/whopays-boundaries.json', 'utf8'));
// A fake prove() that answers exactly what the evidence recorded (what the chain returned on Dec 11).
const fromStep = (s) => ({ outcome: s.outcome, whoPaid: s.feeBearer, type: s.receipt.type, status: s.receipt.status, sender: s.sender, blockNumber: s.receipt.blockNumber, gasUsed: s.receipt.gasUsed, effectiveGasPrice: s.receipt.effectiveGasPrice, feeWei: s.receipt.feeWei, quotaChargedWei: s.quotaChargedWei ?? null });
const fakeProve = async (_c, hash) => fromStep(evidence.steps.find((s) => s.txHash === hash));

test('evidence: committed boundary evidence uses the canonical Account B control and lives in evidence/', () => {
  const ctl = evidence.steps.find((s) => s.id === 'ctl');
  assert.equal(ctl.txHash, CANONICAL_B_CONTROL);
  assert.equal(ctl.sender.toLowerCase(), evidence.addresses.B.toLowerCase());
  for (const f of ['whopays-boundaries-log.txt', 'whopays-agent-log.txt', 'whopays-demo-log.txt', 'preflight-cases.json', 'KIT_CROSSCHECK.md']) assert.ok(existsSync('evidence/' + f), f);
  for (const f of ['whopays-boundaries-log.txt', 'whopays-agent-log.txt', 'whopays-demo-log.txt']) assert.ok(!existsSync(f), 'root ' + f);
});

test('verifyEvidence: all 7 steps match when the chain agrees with the evidence', async () => {
  const res = await verifyEvidence({ contracts: {} }, evidence, { proveFn: fakeProve, readQuotas: false });
  assert.equal(res.matched, '7/7');
  assert.equal(res.allMatched, true);
  assert.equal(res.bControl.isCanonical, true);
});

test('verifyEvidence: any changed field is a mismatch', async () => {
  const lying = async (c, h) => ({ ...(await fakeProve(c, h)), ...(h === CANONICAL_B_CONTROL ? { whoPaid: 'sender' } : {}) });
  const res = await verifyEvidence({ contracts: {} }, evidence, { proveFn: lying, readQuotas: false });
  assert.equal(res.allMatched, false);
  const bad = res.steps.find((s) => s.id === 'ctl');
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.checks.filter((c) => !c.ok).map((c) => c.name), ['fee paid by']);
});

test('compareStep: quota readings at N-1 and N are compared too, and a missing tx fails', () => {
  const s = evidence.steps.find((x) => x.id === 'b1');
  const q = Object.fromEntries(Object.entries(s.quotas).map(([k, v]) => [k, { beforeWei: BigInt(v.beforeWei), afterWei: BigInt(v.afterWei) }]));
  assert.ok(compareStep(s, fromStep(s), q).every((c) => c.ok));
  q.B.afterWei -= 1n;
  assert.ok(compareStep(s, fromStep(s), q).some((c) => !c.ok && c.name.startsWith('quota B')));
  assert.ok(compareStep(s, { outcome: 'NOT_FOUND' }).some((c) => !c.ok && c.name === 'found on chain'));
});
