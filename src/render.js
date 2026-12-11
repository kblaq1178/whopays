import { gwei, pros } from './units.js';

/** Human-readable preflight verdict. */
export function renderVerdict(v) {
  const out = [];
  out.push(`VERDICT: ${v.verdict}  (who pays: ${v.whoPays})`);
  out.push(v.headline);
  out.push(`Sender ${v.sender} · payer ${v.payer ?? 'none (normal tx)'} · checked at block ${v.atBlock}`);
  if (v.payer) {
    out.push(`Gas limit ${v.gas.chosen} (needs ~${v.gas.recommended}; ${v.gas.basis}) · max fee ${gwei(v.fees.maxFeePerGas)} (base fee ${gwei(v.fees.baseFeeWei)}) · upfront reserve ${pros(v.reserveWei)}`);
  }
  if (v.remainingWei !== undefined && v.remainingWei !== null) out.push(`Sponsor budget left: ${pros(v.remainingWei)}${v.remainingAfterWei !== undefined ? ` → ${pros(v.remainingAfterWei)} after this send` : ''}`);
  if (v.selfPayQuote) out.push(`Self-pay quote (normal tx): about ${pros(v.selfPayQuote.expectedCostWei)}, at most ${pros(v.selfPayQuote.maxCostWei)}`);
  for (const r of v.reasons) out.push(`  • ${r}`);
  for (const w of v.warnings) out.push(`  ⚠ ${w.text}`);
  for (const a of v.advice) out.push(`  → ${a.text}`);
  return out.join('\n');
}
