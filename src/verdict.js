// Pure decision logic for preflight(). No network access: every input arrives in `facts`,
// so the same facts always give the same verdict (and the logic is unit-tested offline).
import { DEFAULTS, KNOWN_ERRORS } from './constants.js';
import { ceilDiv, gwei, pct, pros } from './units.js';

export const VERDICT = Object.freeze({
  SPONSORED: 'SPONSORED', // the sponsor will pay
  YOU_PAY: 'YOU_PAY', // you pay the fee (no sponsor, or sponsor said no and you opted into self-pay)
  WILL_FAIL: 'WILL_FAIL', // the target call would revert: do not send
  DECLINED: 'DECLINED', // the sponsor will not cover it
  BLOCKED: 'BLOCKED', // the RPC would refuse it before inclusion (nobody pays, nothing happens)
});

const DECISION_WORDS = {
  Approved: 'the sponsor approves this exact transaction',
  Paused: 'the sponsor is paused',
  WrongChain: 'the transaction is for the wrong chain',
  SenderMismatch: 'the sender does not match',
  NotSingleCall: 'the sponsor only pays for a single call',
  WrongTarget: 'the sponsor does not pay for calls to this contract',
  NonZeroValue: 'the sponsor does not pay when you send PROS along with the call (value must be 0)',
  WrongSelector: 'the sponsor does not pay for this function',
  GasLimitTooHigh: 'the gas limit is above the sponsor’s per-transaction cap',
  InsufficientBudget: 'your sponsor budget is too small for this transaction’s upfront reservation',
};

export function explainRevert(revertData) {
  if (!revertData || revertData === '0x') return 'the call reverts (no reason given)';
  const sel = revertData.slice(0, 10).toLowerCase();
  return KNOWN_ERRORS[sel] ? `the call reverts with ${KNOWN_ERRORS[sel]}` : `the call reverts (error ${sel})`;
}

/** Works out gas sizing numbers from the raw estimates. */
export function sizeGas({ requested = null, estimatedSponsored = null, estimatedPlain = null, sponsorCap = null, bufferBps = DEFAULTS.gasBufferBps }) {
  let recommended;
  let basis;
  if (estimatedSponsored) {
    recommended = ceilDiv(estimatedSponsored * bufferBps, 10000n);
    basis = 'sponsored eth_estimateGas +20%';
  } else if (estimatedPlain) {
    // willPay adds roughly 15k gas on Atlantic (measured: 29,022 plain vs 44,564 sponsored for run(1)).
    recommended = ceilDiv((estimatedPlain + 20000n) * bufferBps, 10000n);
    basis = 'plain eth_estimateGas + 20k sponsor overhead, +20% (approximate)';
  } else {
    recommended = DEFAULTS.fallbackGasLimit;
    basis = 'no estimate possible (the call reverts or estimation failed), kit fallback';
  }
  if (sponsorCap && recommended > sponsorCap && (!estimatedSponsored || estimatedSponsored <= sponsorCap)) recommended = sponsorCap;
  const chosen = requested ?? recommended;
  return { requested, estimatedSponsored, estimatedPlain, recommended, chosen, basis, sponsorCap };
}

/** Suggested fee caps. Atlantic's eth_gasPrice (10 gwei) over-reports the real base fee (1 gwei). */
export function sizeFees({ baseFeeWei, priorityFeeWei = DEFAULTS.priorityFeeWei, headroomBps = DEFAULTS.feeHeadroomBps, payerMaxGasPriceWei = null }) {
  let maxFeePerGas = ceilDiv(baseFeeWei * headroomBps, 10000n) + priorityFeeWei;
  if (payerMaxGasPriceWei && payerMaxGasPriceWei > 0n && maxFeePerGas > payerMaxGasPriceWei) maxFeePerGas = payerMaxGasPriceWei;
  return { maxFeePerGas, maxPriorityFeePerGas: priorityFeeWei };
}

/**
 * @param {object} facts  see preflight.js for how these are gathered
 * @returns {object} verdict object (plain words + numbers)
 */
export function decideVerdict(facts) {
  const { sender, payer, gas, fees, target = {}, policy = null, willPayDryRun = null, registry = null, senderState = {}, options = {} } = facts;
  const reasons = [];
  const advice = [];
  const warnings = [];
  const maxFee = fees.maxFeePerGas;
  const effectivePrice = minBig(maxFee, (fees.baseFeeWei ?? maxFee) + (fees.maxPriorityFeePerGas ?? 0n));
  const reserveWei = gas.chosen * maxFee;
  const expectedGas = gas.estimatedSponsored ?? (gas.estimatedPlain ? gas.estimatedPlain + 15000n : gas.chosen);
  const expectedSponsoredFeeWei = expectedGas * effectivePrice;

  // Self-pay quote: a normal (non-0x53) transaction paid by the sender.
  const selfPayGas = gas.estimatedPlain ? ceilDiv(gas.estimatedPlain * DEFAULTS.gasBufferBps, 10000n) : null;
  const selfPayQuote = selfPayGas
    ? {
        gasLimit: selfPayGas,
        maxFeePerGas: maxFee,
        maxCostWei: selfPayGas * maxFee,
        expectedCostWei: gas.estimatedPlain * effectivePrice,
        affordable: senderState.balanceWei !== undefined ? senderState.balanceWei >= selfPayGas * maxFee : null,
      }
    : null;

  // ---- advice that applies to every verdict ----
  if (gas.requested && gas.requested > gas.recommended) {
    const wasted = (gas.requested - gas.recommended) * maxFee;
    advice.push({
      code: 'TRIM_GAS_LIMIT',
      text: `Your gas limit (${gas.requested}) is ${pct(gas.requested - gas.recommended, gas.recommended)}% above what this call needs (${gas.recommended}, ${gas.basis}). The sponsor reserves gasLimit × maxFee up front and never refunds the unused part of that reservation from your quota, so trimming saves ${pros(wasted)} of budget on every send.`,
      saveWei: wasted,
      suggestedGasLimit: gas.recommended,
    });
  }
  if (fees.baseFeeWei) {
    const suggested = sizeFees({ baseFeeWei: fees.baseFeeWei, priorityFeeWei: fees.maxPriorityFeePerGas ?? 0n }).maxFeePerGas;
    if (maxFee > (suggested * 125n) / 100n) {
      const wasted = gas.chosen * (maxFee - suggested);
      advice.push({
        code: 'LOWER_MAX_FEE',
        text: `Your maxFeePerGas (${gwei(maxFee)}) is far above the block base fee (${gwei(fees.baseFeeWei)}). You'd still only be charged the base fee, but the sponsor reserves the cap, so lowering it to ${gwei(suggested)} saves ${pros(wasted)} of budget per send.${fees.networkGasPriceWei && fees.networkGasPriceWei > fees.baseFeeWei * 2n ? ` (Atlantic's eth_gasPrice says ${gwei(fees.networkGasPriceWei)}, which is why many tools over-reserve.)` : ''}`,
        saveWei: wasted,
        suggestedMaxFeePerGas: suggested,
      });
    }
  }

  const base = {
    sender,
    payer: payer ?? null,
    reserveWei: payer ? reserveWei : null,
    expectedFeeWei: expectedSponsoredFeeWei,
    gas,
    fees: { ...fees, effectivePriceWei: effectivePrice },
    policy,
    willPayDryRun,
    target,
    registry,
    selfPayQuote,
    advice,
    warnings,
    reasons,
    note: 'A preview is not a guarantee: only the decision at execution counts, and another transaction in the same block can use up a tight budget first.',
  };
  const done = (verdict, whoPays, headline, extra = {}) => ({ verdict, whoPays, headline, ...base, ...extra });

  // ---- 1. things the RPC refuses before inclusion ----
  if (senderState.latestNonce === 0n && senderState.balanceWei === 0n) {
    reasons.push('The sender account does not exist on-chain yet (nonce 0 and zero balance).');
    advice.push({ code: 'ACTIVATE', text: 'Fund the account from the Atlantic faucet once to create it. "Activate once, run gasless after."' });
    return done(VERDICT.BLOCKED, 'nobody', 'Not sendable yet: this account has to be activated first. Nothing would be charged.');
  }
  if (payer && registry) {
    if (registry.pendingExitWei && registry.pendingExitWei > 0n) {
      reasons.push('The sponsor is withdrawing its locked funds, so it sponsors nothing new (TX_SPONSOR_WITHDRAW_PENDING).');
      return done(VERDICT.BLOCKED, 'nobody', 'The network would refuse this before it lands: the sponsor is exiting. Nothing would be charged.');
    }
    if (registry.maxGasPriceWei && registry.maxGasPriceWei > 0n && maxFee > registry.maxGasPriceWei) {
      reasons.push(`Your maxFeePerGas (${gwei(maxFee)}) is above the sponsor's gas-price cap (${gwei(registry.maxGasPriceWei)}) (TX_SPONSOR_GASPRICE_TOO_HIGH).`);
      advice.push({ code: 'LOWER_MAX_FEE', text: `Set maxFeePerGas at or below ${gwei(registry.maxGasPriceWei)}.`, suggestedMaxFeePerGas: registry.maxGasPriceWei });
      return done(VERDICT.BLOCKED, 'nobody', 'The network would refuse this before it lands: your fee cap is above what the sponsor allows. Nothing would be charged.');
    }
    if (registry.lockedWei !== undefined && registry.lockedWei === 0n) {
      reasons.push('The sponsor has no locked balance in SponsorRegistry (below the water level).');
      return done(VERDICT.BLOCKED, 'nobody', 'The network would refuse this before it lands: the sponsor has no funds locked. Nothing would be charged.');
    }
    if (registry.lockedWei !== undefined && registry.waterLevelWei && registry.lockedWei < registry.waterLevelWei) {
      reasons.push(`The sponsor's locked balance (${pros(registry.lockedWei)}) is below its water level (${pros(registry.waterLevelWei)}, estimated as gas-price cap × 20 billion gas) (TX_SPONSOR_BELOW_WATER_LEVEL).`);
      return done(VERDICT.BLOCKED, 'nobody', 'The network would refuse this before it lands: the sponsor is below its water level. Nothing would be charged.');
    }
    if (registry.lockedWei !== undefined && registry.waterLevelWei && registry.lockedWei * 10000n < registry.waterLevelWei * (10000n + DEFAULTS.poolWarnMarginBps)) {
      warnings.push({ code: 'POOL_NEAR_WATER_LEVEL', text: `The sponsor's locked balance (${pros(registry.lockedWei)}) is within ${Number(DEFAULTS.poolWarnMarginBps) / 100}% of its estimated water level (${pros(registry.waterLevelWei)}). Below it, every sponsored tx is refused before inclusion. Run "whopays monitor" to watch it.` });
    }
  }

  // ---- sponsor decision ----
  let approved = null;
  if (policy && policy.approved !== null && policy.approved !== undefined) approved = policy.approved;
  else if (willPayDryRun && willPayDryRun.approved !== null && willPayDryRun.approved !== undefined) approved = willPayDryRun.approved;
  if (policy?.approved !== undefined && willPayDryRun?.approved !== undefined && policy.approved !== null && willPayDryRun.approved !== null && policy.approved !== willPayDryRun.approved) {
    warnings.push({ code: 'PREVIEW_DISAGREES', text: `checkPayment says ${policy.decision} but a willPay dry-run returned ${willPayDryRun.approved}. Treating the sponsor as NOT paying to be safe.` });
    approved = false;
  }
  if (policy?.decision) reasons.push(`Sponsor policy says: ${DECISION_WORDS[policy.decision] ?? policy.decision}.`);

  // ---- 2. the target call itself would fail ----
  // With a sponsor that definitely declines, the decline is what happens on-chain (the target is never
  // called), so that case falls through to the DECLINED branch below with the revert noted as a reason.
  if (target.ok === false) reasons.push(`Simulating your call: ${explainRevert(target.revertData)}.`);
  if (target.ok === false && !(payer && approved === false)) {
    if (payer && approved === true) {
      return done(
        VERDICT.WILL_FAIL,
        'sponsor (for nothing)',
        `Don't send: the sponsor would approve, your call would then revert, and ${pros(reserveWei)} of sponsor budget (gas limit ${gas.chosen} × ${gwei(maxFee)}) would be burned for a failed transaction.`,
        { approveThenRevert: true, quotaBurnIfSentWei: reserveWei, sponsorFeeIfSentWei: expectedSponsoredFeeWei }
      );
    }
    return done(
      VERDICT.WILL_FAIL,
      'you (for nothing)',
      `Don't send: your call would revert${payer ? ' and the sponsor would not cover it, so you would be charged' : ', and you would still pay'} up to ${pros(payer ? reserveWei : selfPayQuote?.maxCostWei ?? reserveWei)} for a failed transaction.`,
      { approveThenRevert: false, quotaBurnIfSentWei: 0n }
    );
  }

  // ---- 3. no sponsor at all ----
  if (!payer) {
    return done(VERDICT.YOU_PAY, 'you', `You pay: about ${pros(selfPayQuote?.expectedCostWei)} (at most ${pros(selfPayQuote?.maxCostWei)}).`);
  }

  // ---- 4. sponsor approves ----
  if (approved === true) {
    const remaining = policy?.remainingWei ?? null;
    const extra = { quotaBurnIfSentWei: reserveWei };
    if (remaining !== null) {
      const after = remaining - reserveWei;
      const runway = reserveWei > 0n ? remaining / reserveWei : null;
      Object.assign(extra, { remainingWei: remaining, remainingAfterWei: after, runwaySends: runway });
      reasons.push(`Budget left: ${pros(remaining)}. This send reserves ${pros(reserveWei)}, leaving ${pros(after)} (enough for about ${runway} more send${runway === 1n ? '' : 's'} of this size).`);
      if (reserveWei * 10000n > remaining * DEFAULTS.budgetShareWarnBps) {
        warnings.push({ code: 'BIG_BITE', text: `This one transaction reserves ${pct(reserveWei, remaining)}% of your remaining sponsor budget.` });
      }
      if (runway !== null && runway < DEFAULTS.lowRunwaySends) {
        warnings.push({ code: 'LOW_BUDGET', text: `Budget is running low: only about ${runway} send${runway === 1n ? '' : 's'} of this size left. Plan a self-pay fallback.` });
      }
    }
    return done(VERDICT.SPONSORED, 'sponsor', `Sponsored: the sponsor pays (about ${pros(expectedSponsoredFeeWei)} of gas). You pay 0.`, extra);
  }

  // ---- 5. sponsor declines (or could not be confirmed) ----
  if (target.ok === false) reasons.push('The sponsor says no first, so the call itself is never executed on-chain: a forced send lands as a sponsor decline, not as an app revert.');
  if (approved === null) reasons.push('Could not confirm the sponsor would approve (preview unavailable). Treating it as a decline to be safe.');
  if (policy?.decision === 'GasLimitTooHigh' && gas.sponsorCap) {
    advice.push({ code: 'TRIM_GAS_LIMIT', text: `Lower the gas limit to at most ${gas.sponsorCap} (this call needs about ${gas.recommended}).`, suggestedGasLimit: gas.recommended });
  }
  if (policy?.decision === 'InsufficientBudget') {
    if (policy.granted === false || (policy.remainingWei ?? 0n) === 0n) {
      reasons.push(policy.granted === false ? 'This account was never granted a budget by this sponsor.' : 'This account has no budget left with this sponsor.');
    } else {
      const minReserve = gas.recommended * sizeFees({ baseFeeWei: fees.baseFeeWei ?? maxFee }).maxFeePerGas;
      reasons.push(`Budget left: ${pros(policy.remainingWei)}, but this transaction reserves ${pros(reserveWei)}.`);
      if (minReserve <= policy.remainingWei) {
        advice.push({ code: 'RIGHT_SIZE_TO_FIT', text: `Right-sized (gas ${gas.recommended}, fee cap ${gwei(sizeFees({ baseFeeWei: fees.baseFeeWei ?? maxFee }).maxFeePerGas)}) it would reserve only ${pros(minReserve)} and fit your budget.` });
      }
    }
  }
  const declineCost = reserveWei; // worst case: a decline is included and charges the sender for gas used, up to gasLimit × maxFee
  if (options.selfPay && selfPayQuote) {
    return done(
      VERDICT.YOU_PAY,
      'you',
      `The sponsor won't cover this, so you'll pay it yourself as a normal transaction: about ${pros(selfPayQuote.expectedCostWei)} (at most ${pros(selfPayQuote.maxCostWei)}).`,
      { sponsorDeclined: true, declineCostIfSentSponsoredWei: declineCost, remainingWei: policy?.remainingWei ?? null }
    );
  }
  return done(
    VERDICT.DECLINED,
    'you (if sent anyway)',
    `Declined: the sponsor won't pay. If you sent it anyway it would still land as a failed transaction and charge you up to ${pros(declineCost)}.${selfPayQuote ? ` Paying it yourself instead costs about ${pros(selfPayQuote.expectedCostWei)}.` : ''}`,
    { sponsorDeclined: true, declineCostIfSentSponsoredWei: declineCost, remainingWei: policy?.remainingWei ?? null }
  );
}

function minBig(a, b) {
  return a < b ? a : b;
}
