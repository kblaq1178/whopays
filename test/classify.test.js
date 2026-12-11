import { reviveBig } from './_offline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { encodeAbiParameters, pad } from 'viem';
import { classifyEvidence, renderProof, OUTCOME } from '../src/classify.js';
import { decodePayerLogs } from '../src/prove.js';
import { TOPICS } from '../src/constants.js';

const { cases } = reviveBig(readFileSync(new URL('./fixtures/evidence.json', import.meta.url), 'utf8'));

for (const c of cases) {
  test(`real Atlantic tx ${c.hash.slice(0, 10)}… → ${c.expected} (${c.note})`, () => {
    const p = classifyEvidence(c.evidence);
    assert.equal(p.outcome, c.expected);
    assert.equal(p.confidence, 'proven');
    assert.equal(p.explorerUrl, `https://atlantic.pharosscan.xyz/tx/${c.hash}`);
    if (c.expected.startsWith('SPONSORED')) assert.equal(p.whoPaid, 'sponsor');
    else assert.equal(p.whoPaid, 'sender');
    const text = renderProof(p);
    assert.match(text, /WHO PAID/);
    assert.match(text, /pharosscan/);
  });
}

test('approve-then-revert shows the quota burned and the padding waste', () => {
  const c = cases.find((x) => x.expected === 'SPONSORED_TARGET_REVERTED');
  const p = classifyEvidence(c.evidence);
  assert.equal(p.quotaChargedWei, 1_500_000_000_000_000n);
  assert.equal(p.feeWei, 34233n * 1_000_000_000n);
  assert.equal(p.paddingWasteWei, 1_500_000_000_000_000n - 34_233_000_000_000n);
  assert.match(p.revertReason, /ZeroInput/);
});

test('Kehinde’s warmup decline: sender charged exactly 33,124 gas × 1 gwei', () => {
  const c = cases.find((x) => x.hash.startsWith('0xceb85f'));
  const p = classifyEvidence(c.evidence);
  assert.equal(p.feeWei, 33_124_000_000_000n);
  assert.equal(c.evidence.balances.senderDeltaWei, -33_124_000_000_000n);
});

test('a contradiction (success but sender charged) is INCONCLUSIVE, never guessed', () => {
  const c = structuredClone(cases.find((x) => x.expected === 'SPONSORED_SUCCESS').evidence);
  c.balances.senderDeltaWei = -(c.receipt.gasUsed * c.receipt.effectiveGasPrice);
  const p = classifyEvidence(c);
  assert.equal(p.outcome, OUTCOME.INCONCLUSIVE);
  assert.equal(p.whoPaid, 'unclear');
});

test('failed 0x53 with no usable evidence is INCONCLUSIVE', () => {
  const c = structuredClone(cases.find((x) => x.expected === 'DECLINED_SENDER_PAID').evidence);
  c.balances = { senderDeltaWei: null };
  c.quota = null;
  c.sponsorEmitsApprovalLog = false;
  assert.equal(classifyEvidence(c).outcome, OUTCOME.INCONCLUSIVE);
});

test('mixed block (2 txs from the sender): balance line is skipped, logs still decide', () => {
  const c = structuredClone(cases.find((x) => x.expected === 'SPONSORED_TARGET_REVERTED').evidence);
  c.block.sameSenderTxCount = 2;
  const p = classifyEvidence(c);
  assert.equal(p.outcome, OUTCOME.SPONSORED_TARGET_REVERTED);
  assert.equal(p.confidence, 'likely');
});

test('missing receipt → NOT_FOUND', () => {
  assert.equal(classifyEvidence({ txHash: '0x' + '1'.repeat(64), found: false }).outcome, OUTCOME.NOT_FOUND);
});

test('decodePayerLogs decodes ChallengeSponsor QuotaReserved and ignores other contracts', () => {
  const CS = '0xfa219F1493D5ee63cEbC266327E40F0A299D431B';
  const sender = '0x28a1dEb4596ad7c1de1f8b8a7CC5b8c175Cf4BF8';
  const log = { address: CS, topics: [TOPICS.challengeQuotaReserved, pad(sender), pad('0x03')], data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [64172400000000n, 19935827600000000n]) };
  const other = { ...log, address: '0x0000000000000000000000000000000000000001' };
  const out = decodePayerLogs([log, other], CS);
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'QuotaReserved');
  assert.equal(out[0].sender, sender);
  assert.equal(out[0].nonce, 3n);
  assert.equal(out[0].reservedWei, 64172400000000n);
});
