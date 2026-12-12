// verifyEvidence(): re-proves every transaction in evidence/whopays-boundaries.json from the chain, with no keys,
// and compares each field WhoPays recorded at broadcast time with what the public RPC says now.
import { challengeAbi } from './constants.js';
import { prove } from './prove.js';

export const CANONICAL_B_CONTROL = '0xfee9fd80507282bd1948c8fef95c967ad6eb43706b43fa1faeb90f3e30898066';
const big = (v) => (v === null || v === undefined || v === '' ? null : BigInt(v));
const low = (v) => String(v ?? '').toLowerCase();

/** Pure comparison of one evidence step with a fresh proof (+ fresh quota readings). Returns a list of checks. */
export function compareStep(step, proof, quotasNow = null) {
  const checks = [];
  const add = (name, recorded, now, ok = String(recorded) === String(now)) => checks.push({ name, recorded: String(recorded), now: String(now), ok });
  add('found on chain', true, proof.outcome !== 'NOT_FOUND');
  add('outcome', step.outcome, proof.outcome);
  add('fee paid by', step.feeBearer, proof.whoPaid);
  add('tx type', low(step.receipt?.type), low(proof.type));
  add('receipt status', step.receipt?.status, proof.status);
  add('sender', low(step.sender), low(proof.sender));
  add('block', step.receipt?.blockNumber, proof.blockNumber);
  add('gasUsed', step.receipt?.gasUsed, proof.gasUsed);
  add('effectiveGasPrice', step.receipt?.effectiveGasPrice, proof.effectiveGasPrice);
  add('fee (gasUsed × price)', step.receipt?.feeWei, proof.feeWei);
  if (step.quotaChargedWei !== undefined && step.quotaChargedWei !== null) add('sponsor budget charged', big(step.quotaChargedWei), big(proof.quotaChargedWei));
  if (quotasNow && step.quotas) {
    for (const [slot, q] of Object.entries(step.quotas)) {
      const n = quotasNow[slot];
      if (!n) continue;
      add(`quota ${slot} at block ${q.fromBlock}`, big(q.beforeWei), n.beforeWei);
      add(`quota ${slot} at block ${q.toBlock}`, big(q.afterWei), n.afterWei);
    }
  }
  return checks;
}

/**
 * @param {object} client  createWhoPaysClient()
 * @param {object} evidence parsed evidence/whopays-boundaries.json
 * @param {object} [deps]   { proveFn } for offline tests
 */
export async function verifyEvidence(client, evidence, { proveFn = prove, readQuotas = true, onStep = () => {} } = {}) {
  const steps = (evidence.steps ?? []).filter((s) => s.txHash);
  const results = [];
  for (const step of steps) {
    const proof = await proveFn(client, step.txHash);
    let quotasNow = null;
    if (readQuotas && step.quotas) {
      quotasNow = {};
      for (const [slot, q] of Object.entries(step.quotas)) {
        const address = evidence.addresses?.[slot];
        if (!address) continue;
        const read = (block) => client.readContract({ address: evidence.config?.sponsor ?? client.contracts.challengeSponsor, abi: challengeAbi, functionName: 'remainingBudgetWei', args: [address], block });
        quotasNow[slot] = { beforeWei: await read(BigInt(q.fromBlock)), afterWei: await read(BigInt(q.toBlock)) };
      }
    }
    const checks = compareStep(step, proof, quotasNow);
    const r = { id: step.id, boundary: step.boundary, title: step.title, txHash: step.txHash, outcome: proof.outcome, whoPaid: proof.whoPaid, checks, ok: checks.every((c) => c.ok) };
    results.push(r);
    onStep(r);
  }
  const ctl = steps.find((s) => s.id === 'ctl');
  const control = {
    txHash: ctl?.txHash ?? null,
    isCanonical: low(ctl?.txHash) === CANONICAL_B_CONTROL,
    senderIsB: Boolean(ctl && evidence.addresses?.B && low(ctl.sender) === low(evidence.addresses.B)),
  };
  const stepsOk = results.length > 0 && results.every((r) => r.ok);
  return {
    tool: 'whopays verify-evidence',
    checkedAt: new Date().toISOString(),
    evidenceGeneratedAt: evidence.generatedAt ?? null,
    steps: results,
    matched: `${results.filter((r) => r.ok).length}/${results.length}`,
    bControl: control,
    recordedVerdict: evidence.verdict ?? null,
    allMatched: stepsOk && control.isCanonical && control.senderIsB && evidence.verdict?.allPassed === true,
  };
}
