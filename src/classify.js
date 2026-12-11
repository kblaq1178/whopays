// Pure outcome classifier for prove(). Input: an evidence object (see prove.js). No network.
// Rule from the kit: a failed receipt alone proves nothing, and shared registry deltas are not proof.
// So WhoPays weighs independent evidence lines and says how many agree.
import { ATLANTIC } from './constants.js';
import { gwei, pct, pros, short } from './units.js';

export const OUTCOME = Object.freeze({
  SPONSORED_SUCCESS: 'SPONSORED_SUCCESS',
  SPONSORED_TARGET_REVERTED: 'SPONSORED_TARGET_REVERTED', // approved, then the call failed: sponsor paid, quota burned
  DECLINED_SENDER_PAID: 'DECLINED_SENDER_PAID', // sponsor said no at execution: tx still landed, sender charged
  SELF_PAID_SUCCESS: 'SELF_PAID_SUCCESS',
  SELF_PAID_REVERTED: 'SELF_PAID_REVERTED',
  NOT_FOUND: 'NOT_FOUND', // no receipt (pending, dropped, or rejected before inclusion)
  INCONCLUSIVE: 'INCONCLUSIVE', // evidence missing or contradictory; WhoPays refuses to guess
});

const HEADLINES = {
  SPONSORED_SUCCESS: 'Sponsor paid. Your call succeeded and you paid nothing for gas.',
  SPONSORED_TARGET_REVERTED: 'Sponsor paid, for nothing: the sponsor approved, then your call reverted. Sponsor budget was burned on a failed transaction.',
  DECLINED_SENDER_PAID: 'You paid: the sponsor declined at execution, the transaction still landed as a failure, and you were charged the gas.',
  SELF_PAID_SUCCESS: 'You paid (normal transaction). The call succeeded.',
  SELF_PAID_REVERTED: 'You paid (normal transaction), and the call reverted.',
  NOT_FOUND: 'No receipt found. It is pending, dropped, or was rejected before inclusion (in which case nobody paid).',
  INCONCLUSIVE: 'Inconclusive: the evidence is missing or disagrees, so WhoPays will not guess who paid.',
};

/**
 * @param {object} ev evidence (bigints for amounts)
 * @returns {object} proof result: outcome, whoPaid, evidence lines, numbers, explorer link
 */
export function classifyEvidence(ev) {
  const explorerUrl = `${ATLANTIC.explorerUrl}/tx/${ev.txHash}`;
  if (!ev.found) {
    return { outcome: OUTCOME.NOT_FOUND, whoPaid: 'nobody yet', headline: HEADLINES.NOT_FOUND, txHash: ev.txHash, explorerUrl, lines: [], confidence: 'none' };
  }
  const { tx, receipt } = ev;
  const isSponsored = String(tx.type).toLowerCase() === '0x53';
  const success = receipt.status === 1;
  const feeWei = receipt.gasUsed * receipt.effectiveGasPrice;
  const reservedWei = tx.gas * tx.maxFeePerGas;
  const value = tx.value ?? 0n;
  const lines = [];

  // Line A: sender balance change (the kit's primary rule). Only clean when this is the sender's only tx in the block.
  let balanceSays = null; // 'sponsor' | 'sender' | 'unclear'
  const delta = ev.balances?.senderDeltaWei ?? null;
  const solo = (ev.block?.sameSenderTxCount ?? 1) <= 1;
  if (delta !== null && solo) {
    const charge = -delta; // positive = sender lost this much
    if (charge === 0n || (success && charge === value)) balanceSays = 'sponsor';
    else if (charge === feeWei || (success && charge === feeWei + value)) balanceSays = 'sender';
    else balanceSays = 'unclear';
    lines.push({
      name: 'Sender balance change',
      observed: `${pros(charge)} left the sender between block ${ev.balances.fromBlock} and ${ev.balances.toBlock} (${ev.balances.source})`,
      says: balanceSays === 'sponsor' ? 'sender paid no gas' : balanceSays === 'sender' ? 'sender paid exactly gasUsed × effectiveGasPrice' : 'does not match either payer cleanly',
      weight: 'primary',
    });
  } else if (delta !== null && !solo) {
    lines.push({ name: 'Sender balance change', observed: `sender sent ${ev.block.sameSenderTxCount} transactions in this block, so the balance change mixes them`, says: 'not usable on its own', weight: 'skipped' });
  } else {
    lines.push({ name: 'Sender balance change', observed: 'historical balance not available from this RPC', says: 'unknown', weight: 'skipped' });
  }

  if (!isSponsored) {
    const outcome = success ? OUTCOME.SELF_PAID_SUCCESS : OUTCOME.SELF_PAID_REVERTED;
    const conflict = balanceSays === 'sponsor' && feeWei > 0n;
    return finish(ev, {
      outcome: conflict ? OUTCOME.INCONCLUSIVE : outcome,
      whoPaid: conflict ? 'unclear' : 'sender',
      lines: [{ name: 'Transaction type', observed: `type ${tx.type} (not 0x53)`, says: 'the sender pays its own gas', weight: 'primary' }, ...lines],
      feeWei, reservedWei, explorerUrl,
    });
  }

  // Line B: approval log from the payer (willPay events survive a target revert, are dropped on decline).
  const approvalLog = (ev.payerLogs || []).find((l) => l.approval && (!l.sender || l.sender.toLowerCase() === tx.from.toLowerCase()));
  let logSays = null;
  if (ev.payerLogs) {
    logSays = approvalLog ? 'approved' : ev.sponsorEmitsApprovalLog ? 'declined' : null;
    lines.push({
      name: 'Sponsor approval log',
      observed: approvalLog ? `${approvalLog.kind} from ${short(approvalLog.payer)}${approvalLog.reservedWei !== undefined ? ` reserving ${pros(approvalLog.reservedWei)}` : ''}` : `no approval log from ${short(tx.payer)}`,
      says: approvalLog ? 'sponsor approved (willPay returned true)' : ev.sponsorEmitsApprovalLog ? 'sponsor did not approve (its approval event is missing)' : 'this sponsor is not known to log approvals, so absence proves nothing',
      weight: approvalLog || ev.sponsorEmitsApprovalLog ? 'supporting' : 'skipped',
    });
  }

  // Line C: the sender's quota before vs after (ChallengeSponsor only).
  let quotaSays = null;
  let quotaBurnedWei = null;
  if (ev.quota && ev.quota.beforeWei !== null && ev.quota.afterWei !== null && ev.quota.beforeWei !== undefined) {
    quotaBurnedWei = ev.quota.beforeWei - ev.quota.afterWei;
    const otherSends = (ev.block?.sameSenderTxCount ?? 1) > 1;
    if (!otherSends) {
      quotaSays = quotaBurnedWei > 0n ? 'approved' : quotaBurnedWei === 0n ? 'declined' : 'unclear';
      lines.push({
        name: 'Sponsor budget before vs after',
        observed: `${pros(ev.quota.beforeWei)} → ${pros(ev.quota.afterWei)} (block ${ev.quota.fromBlock} → ${ev.quota.toBlock})`,
        says: quotaBurnedWei > 0n ? `${pros(quotaBurnedWei)} of budget was used` : quotaBurnedWei === 0n ? 'budget untouched' : 'budget went up (top-up in between?)',
        weight: 'supporting',
      });
    }
  }

  // Line D: registry lock change for the payer. Shared pool: shown as context only, never as proof.
  if (ev.registry && ev.registry.beforeWei !== null && ev.registry.beforeWei !== undefined) {
    const d = ev.registry.beforeWei - ev.registry.afterWei;
    lines.push({
      name: 'Sponsor registry balance (context only)',
      observed: `${pros(d)} left ${short(tx.payer)}'s locked balance in block ${receipt.blockNumber}${ev.registry.otherPayerTxs ? ` (${ev.registry.otherPayerTxs} other tx(s) in the block also name this payer)` : ''}`,
      says: 'shared pool: not used as proof (kit rule 3)',
      weight: 'context',
    });
  }

  // Decide approval.
  let approved = null;
  if (success) approved = true; // a 0x53 tx only runs the target after approval
  else {
    const votes = [logSays, quotaSays, balanceSays === 'sponsor' ? 'approved' : balanceSays === 'sender' ? 'declined' : null].filter(Boolean);
    const yes = votes.filter((v) => v === 'approved').length;
    const no = votes.filter((v) => v === 'declined').length;
    if (yes && !no) approved = true;
    else if (no && !yes) approved = false;
    else approved = null;
  }

  // Who actually paid.
  let whoPaid;
  if (balanceSays === 'sponsor') whoPaid = 'sponsor';
  else if (balanceSays === 'sender') whoPaid = 'sender';
  else whoPaid = approved === true ? 'sponsor' : approved === false ? 'sender' : 'unclear';

  let outcome;
  const contradiction =
    (approved === true && balanceSays === 'sender') || (approved === false && balanceSays === 'sponsor') || (success && balanceSays === 'sender');
  if (contradiction || approved === null || balanceSays === 'unclear') outcome = OUTCOME.INCONCLUSIVE;
  else if (success) outcome = OUTCOME.SPONSORED_SUCCESS;
  else if (approved) outcome = OUTCOME.SPONSORED_TARGET_REVERTED;
  else outcome = OUTCOME.DECLINED_SENDER_PAID;

  if (outcome === OUTCOME.INCONCLUSIVE) whoPaid = 'unclear';
  const quotaCharged = approvalLog?.reservedWei ?? (quotaBurnedWei && quotaBurnedWei > 0n ? quotaBurnedWei : null);
  return finish(ev, { outcome, whoPaid, lines, feeWei, reservedWei, quotaChargedWei: quotaCharged, explorerUrl });
}

function finish(ev, r) {
  const { tx, receipt } = ev;
  const primary = r.lines.filter((l) => l.weight === 'primary' || l.weight === 'supporting');
  const confidence = r.outcome === 'INCONCLUSIVE' ? 'inconclusive' : primary.length >= 2 ? 'proven' : primary.length === 1 ? 'likely' : 'weak';
  const paddingWasteWei = r.quotaChargedWei ? r.quotaChargedWei - r.feeWei : null;
  return {
    outcome: r.outcome,
    whoPaid: r.whoPaid,
    headline: HEADLINES[r.outcome],
    confidence,
    txHash: ev.txHash,
    explorerUrl: r.explorerUrl,
    blockNumber: receipt.blockNumber,
    type: tx.type,
    status: receipt.status === 1 ? 'success (0x1)' : 'failed (0x0)',
    sender: tx.from,
    to: tx.to,
    declaredPayer: tx.payer ?? null,
    gasUsed: receipt.gasUsed,
    gasLimit: tx.gas,
    effectiveGasPrice: receipt.effectiveGasPrice,
    feeWei: r.feeWei,
    upfrontReserveWei: String(tx.type).toLowerCase() === '0x53' ? r.reservedWei : null,
    quotaChargedWei: r.quotaChargedWei ?? null,
    paddingWasteWei,
    paddingWastePct: paddingWasteWei !== null && r.quotaChargedWei ? pct(paddingWasteWei, r.quotaChargedWei) : null,
    revertReason: ev.revertReason ?? null,
    lines: r.lines,
    note: 'receipt.payer is only the DECLARED payer. Who actually paid comes from the evidence lines above.',
  };
}

/** Human-readable receipt. */
export function renderProof(p) {
  const out = [];
  out.push(`WHO PAID: ${p.whoPaid.toUpperCase()}  [${p.outcome}, ${p.confidence}]`);
  out.push(p.headline);
  if (p.outcome === 'NOT_FOUND') {
    out.push(`Tx: ${p.explorerUrl}`);
    return out.join('\n');
  }
  out.push(`Tx: ${p.explorerUrl}`);
  out.push(`Block ${p.blockNumber} · type ${p.type} · ${p.status} · sender ${p.sender} · declared payer ${p.declaredPayer ?? 'none'}`);
  out.push(`Gas: ${p.gasUsed} used of ${p.gasLimit} limit × ${gwei(p.effectiveGasPrice)} = fee ${pros(p.feeWei)}`);
  if (p.quotaChargedWei) {
    out.push(`Sponsor budget charged: ${pros(p.quotaChargedWei)} (reserved up front as gasLimit × maxFee). Actual gas cost: ${pros(p.feeWei)}. Padding waste: ${pros(p.paddingWasteWei)} (${p.paddingWastePct}%).`);
  }
  if (p.revertReason) out.push(`Why it reverted: ${p.revertReason}`);
  out.push('Evidence:');
  for (const l of p.lines) out.push(`  - [${l.weight}] ${l.name}: ${l.observed} → ${l.says}`);
  out.push(`Note: ${p.note}`);
  return out.join('\n');
}
