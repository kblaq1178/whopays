import './_offline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideVerdict, sizeFees, sizeGas, VERDICT, explainRevert } from '../src/verdict.js';

const GWEI = 1_000_000_000n;
const CS = '0xfa219F1493D5ee63cEbC266327E40F0A299D431B';
const A = '0x28a1dEb4596ad7c1de1f8b8a7CC5b8c175Cf4BF8';

// Facts modelled on real Atlantic reads (Dec 11): base fee 1 gwei, eth_gasPrice 10 gwei,
// run(1) sponsored estimate 44,564 gas, plain 29,022, ChallengeSponsor cap 300,000.
function facts(over = {}) {
  const gas = sizeGas({ estimatedSponsored: 44564n, estimatedPlain: 29022n, sponsorCap: 300000n, ...(over.gasIn || {}) });
  const maxFeePerGas = over.maxFeePerGas ?? 1_200_000_000n;
  return {
    sender: A,
    payer: 'payer' in over ? over.payer : CS,
    gas,
    fees: { baseFeeWei: GWEI, networkGasPriceWei: 10n * GWEI, maxFeePerGas, maxPriorityFeePerGas: 0n },
    target: over.target ?? { ok: true },
    policy: 'policy' in over ? over.policy : { decision: 'Approved', approved: true, reserveWei: gas.chosen * maxFeePerGas, remainingWei: 20_000_000_000_000_000n, granted: true },
    willPayDryRun: 'willPay' in over ? over.willPay : { approved: true },
    registry: over.registry ?? { lockedWei: 410n * 10n ** 18n, maxGasPriceWei: 20n * GWEI, pendingExitWei: 0n },
    senderState: over.senderState ?? { latestNonce: 3n, pendingNonce: 3n, balanceWei: 19_945_876_000_000_000n },
    options: over.options ?? {},
  };
}

test('sizeGas: sponsored estimate +20%, plain fallback, kit fallback, clamp to cap', () => {
  assert.equal(sizeGas({ estimatedSponsored: 44564n }).recommended, 53477n);
  assert.equal(sizeGas({ estimatedPlain: 29022n }).recommended, 58827n);
  assert.equal(sizeGas({}).recommended, 150000n);
  assert.equal(sizeGas({ estimatedPlain: 400000n, sponsorCap: 300000n }).recommended, 300000n);
  assert.equal(sizeGas({ requested: 90000n, estimatedSponsored: 44564n }).chosen, 90000n);
});

test('sizeFees: base fee +20%, never above the sponsor cap', () => {
  assert.equal(sizeFees({ baseFeeWei: GWEI }).maxFeePerGas, 1_200_000_000n);
  assert.equal(sizeFees({ baseFeeWei: 30n * GWEI, payerMaxGasPriceWei: 20n * GWEI }).maxFeePerGas, 20n * GWEI);
});

test('SPONSORED: right-sized run(1) for account A', () => {
  const v = decideVerdict(facts());
  assert.equal(v.verdict, VERDICT.SPONSORED);
  assert.equal(v.whoPays, 'sponsor');
  assert.equal(v.reserveWei, 53477n * 1_200_000_000n);
  assert.equal(v.remainingAfterWei, 20_000_000_000_000_000n - 53477n * 1_200_000_000n);
  assert.equal(v.runwaySends, 311n);
  assert.equal(v.advice.length, 0);
  assert.equal(v.warnings.length, 0);
});

test('SPONSORED but wasteful: padded gas and fee cap trigger trim advice and budget warnings (account B case)', () => {
  const v = decideVerdict(facts({
    gasIn: { requested: 300000n }, maxFeePerGas: 20n * GWEI,
    policy: { decision: 'Approved', approved: true, reserveWei: 6_000_000_000_000_000n, remainingWei: 9_465_230_000_000_000n, granted: true },
  }));
  assert.equal(v.verdict, VERDICT.SPONSORED);
  const codes = v.advice.map((a) => a.code);
  assert.ok(codes.includes('TRIM_GAS_LIMIT'));
  assert.ok(codes.includes('LOWER_MAX_FEE'));
  assert.equal(v.advice.find((a) => a.code === 'TRIM_GAS_LIMIT').saveWei, (300000n - 53477n) * 20n * GWEI);
  const w = v.warnings.map((x) => x.code);
  assert.ok(w.includes('BIG_BITE'));
  assert.ok(w.includes('LOW_BUDGET'));
  assert.equal(v.runwaySends, 1n);
});

test('WILL_FAIL + approve-then-revert: run(0) would burn sponsor budget', () => {
  const v = decideVerdict(facts({ gasIn: { estimatedSponsored: null, estimatedPlain: null }, target: { ok: false, revertData: '0xaf458c07' } }));
  assert.equal(v.verdict, VERDICT.WILL_FAIL);
  assert.equal(v.approveThenRevert, true);
  assert.equal(v.quotaBurnIfSentWei, 150000n * 1_200_000_000n);
  assert.match(v.reasons.join(' '), /ZeroInput/);
  assert.match(v.headline, /burned/);
});

test('WILL_FAIL without a sponsor: the sender would pay for a failure', () => {
  const v = decideVerdict(facts({ payer: null, policy: null, willPay: null, target: { ok: false, revertData: '0xdeadbeef' } }));
  assert.equal(v.verdict, VERDICT.WILL_FAIL);
  assert.equal(v.approveThenRevert, false);
  assert.equal(v.whoPays, 'you (for nothing)');
});

test('sponsor declines AND the call would revert → DECLINED (the decline is what lands on-chain)', () => {
  const v = decideVerdict(facts({ target: { ok: false, revertData: null }, policy: { decision: 'NonZeroValue', approved: false, remainingWei: 10n ** 16n, granted: true }, willPay: { approved: false } }));
  assert.equal(v.verdict, VERDICT.DECLINED);
  assert.match(v.reasons.join(' '), /value must be 0/);
  assert.match(v.reasons.join(' '), /never executed/);
});

test('DECLINED: account C was never granted a budget, decline cost is shown in advance', () => {
  const v = decideVerdict(facts({ gasIn: { estimatedSponsored: null }, policy: { decision: 'InsufficientBudget', approved: false, reserveWei: 58827n * 1_200_000_000n, remainingWei: 0n, granted: false }, willPay: { approved: false } }));
  assert.equal(v.verdict, VERDICT.DECLINED);
  assert.equal(v.declineCostIfSentSponsoredWei, 58827n * 1_200_000_000n);
  assert.match(v.reasons.join(' '), /never granted/);
  assert.equal(v.selfPayQuote.expectedCostWei, 29022n * GWEI);
});

test('YOU_PAY: sponsor declines and the caller opted into self-pay', () => {
  const v = decideVerdict(facts({ policy: { decision: 'InsufficientBudget', approved: false, remainingWei: 0n, granted: false }, willPay: { approved: false }, options: { selfPay: true } }));
  assert.equal(v.verdict, VERDICT.YOU_PAY);
  assert.equal(v.sponsorDeclined, true);
  assert.equal(v.selfPayQuote.gasLimit, 34827n);
});

test('YOU_PAY: no sponsor at all', () => {
  const v = decideVerdict(facts({ payer: null, policy: null, willPay: null }));
  assert.equal(v.verdict, VERDICT.YOU_PAY);
});

test('DECLINED with a fix: gas limit above the sponsor cap', () => {
  const v = decideVerdict(facts({ gasIn: { requested: 400000n }, policy: { decision: 'GasLimitTooHigh', approved: false, remainingWei: 1n, granted: true }, willPay: { approved: false } }));
  assert.equal(v.verdict, VERDICT.DECLINED);
  assert.ok(v.advice.some((a) => a.code === 'TRIM_GAS_LIMIT' && /300000/.test(a.text)));
});

test('DECLINED with right-size advice when a smaller reservation would fit the budget', () => {
  const v = decideVerdict(facts({ gasIn: { requested: 300000n }, maxFeePerGas: 20n * GWEI, policy: { decision: 'InsufficientBudget', approved: false, remainingWei: 1_000_000_000_000_000n, granted: true }, willPay: { approved: false } }));
  assert.equal(v.verdict, VERDICT.DECLINED);
  assert.ok(v.advice.some((a) => a.code === 'RIGHT_SIZE_TO_FIT'));
});

test('BLOCKED: sender not activated, fee above sponsor cap, sponsor exiting, no lock', () => {
  assert.equal(decideVerdict(facts({ senderState: { latestNonce: 0n, pendingNonce: 0n, balanceWei: 0n } })).verdict, VERDICT.BLOCKED);
  assert.equal(decideVerdict(facts({ maxFeePerGas: 25n * GWEI })).verdict, VERDICT.BLOCKED);
  assert.equal(decideVerdict(facts({ registry: { lockedWei: 1n, maxGasPriceWei: 20n * GWEI, pendingExitWei: 5n } })).verdict, VERDICT.BLOCKED);
  assert.equal(decideVerdict(facts({ registry: { lockedWei: 0n, maxGasPriceWei: 20n * GWEI, pendingExitWei: 0n } })).verdict, VERDICT.BLOCKED);
});

test('safety: previews that disagree, or an unknown decision, are treated as a decline', () => {
  assert.equal(decideVerdict(facts({ willPay: { approved: false } })).verdict, VERDICT.DECLINED);
  assert.equal(decideVerdict(facts({ policy: null, willPay: null })).verdict, VERDICT.DECLINED);
  // generic sponsor (no checkPayment): willPay dry-run alone decides
  assert.equal(decideVerdict(facts({ policy: null, willPay: { approved: true } })).verdict, VERDICT.SPONSORED);
});

test('explainRevert names known errors', () => {
  assert.match(explainRevert('0xaf458c07'), /ZeroInput/);
  assert.match(explainRevert(null), /no reason/);
});
