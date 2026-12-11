// Boundary verification for the "Build Gasless on Pharos" challenge, driven by WhoPays itself.
// Every step is: PREDICT (preflight, read-only) → SEND (only with --broadcast) → PROVE (receipt + state at N-1 vs N).
// Works with any A/B/C accounts: addresses come from the caller (derived from .env keys, or given
// explicitly for an address-only preview). Nothing here reads keys.
import { encodeFunctionData, getAddress, hexToBigInt, numberToHex } from 'viem';
import { ATLANTIC, challengeAbi, sponsorAbi } from './constants.js';
import { preflight } from './preflight.js';
import { send, SEND_STATUS } from './send.js';
import { OUTCOME } from './classify.js';
import { sizeFees, sizeGas, VERDICT } from './verdict.js';
import { errorText, toBlockTag } from './rpc.js';
import { pros, gwei } from './units.js';

const same = (a, b) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());
const q = (n) => numberToHex(BigInt(n));
export const SLOTS = ['A', 'B', 'C'];

// Measured on Atlantic (Dec 10–11, 2026): an included sponsor decline used 27,399–29,120 gas;
// an approved run(0) revert used 34,233 gas. Used only for cost estimates, never for decisions.
export const TYPICAL = Object.freeze({ declineGas: 30_000n, revertGas: 34_233n, kitFallbackGas: 150_000n });
// Hard ceiling for the one step that has to carry a gas limit above the sponsor's cap (a3).
// A decline only charges gasUsed (~30k gas), but the sender must be able to cover gasLimit × maxFee.
export const GAS_CAP_STEP_MAX_RESERVE_WEI = 400_000_000_000_000n; // 0.0004 PROS

/** Which on-chain outcomes count as "the prediction came true". */
export const PREDICTION_OUTCOMES = Object.freeze({
  [VERDICT.SPONSORED]: [OUTCOME.SPONSORED_SUCCESS],
  [VERDICT.WILL_FAIL]: [OUTCOME.SPONSORED_TARGET_REVERTED, OUTCOME.SELF_PAID_REVERTED],
  [VERDICT.DECLINED]: [OUTCOME.DECLINED_SENDER_PAID, 'REJECTED_BEFORE_INCLUSION'],
  [VERDICT.BLOCKED]: ['REJECTED_BEFORE_INCLUSION'],
  [VERDICT.YOU_PAY]: [OUTCOME.SELF_PAID_SUCCESS],
});

export function predictionMatched(verdict, outcome) {
  return Boolean(verdict && outcome && (PREDICTION_OUTCOMES[verdict] || []).includes(outcome));
}

const runData = (selector, n) => `${selector}${BigInt(n).toString(16).padStart(64, '0')}`;

/** abi.encode(address, uint256): the same payerData layout the starter kit uses for the C spoof. */
export function spoofPayerData(victim) {
  return `0x${getAddress(victim).slice(2).toLowerCase().padStart(64, '0')}${'1'.padStart(64, '0')}`;
}

/**
 * Builds the ordered plan. Steps are interleaved (rejected → sponsored revert → rejected → self-paid
 * willPay → rejected → sponsored success → B control), as the guide asks for Boundary B.
 * @param {{ addresses: {A,B,C}, sponsor: string, target: string, selector: string, sizedGas: bigint, maxFeePerGas: bigint, sponsorCap: bigint, includeGasCap?: boolean }} p
 */
export function buildPlan({ addresses, sponsor, target, selector, sizedGas, maxFeePerGas, sponsorCap, includeGasCap = true }) {
  const { A, B } = addresses;
  const run1 = runData(selector, 1);
  const sponsored = { to: target, payer: sponsor, value: 0n, payerData: '0x', maxFeePerGas };
  // b2: A calls willPay directly (a normal type-2 tx A pays for), describing a valid run(1) but
  // claiming to be B. ChallengeSponsor requires ctx.sender == msg.sender, so it returns false.
  const directCtx = { chainId: BigInt(ATLANTIC.chainId), sender: getAddress(B), nonce: 0n, gasLimit: sizedGas, maxFeePerGas, effectivePriorityFeePerGas: 0n, calls: [{ to: target, value: 0n, data: run1 }], payerData: '0x' };
  const steps = [
    {
      id: 'a1', boundary: 'A', actor: 'C', title: "C claims A's identity in payerData",
      why: "C has no budget. payerData = abi.encode(A, 1), the kit's spoof layout. Everything else is A's valid run(1).",
      req: { ...sponsored, data: run1, gas: sizedGas, payerData: spoofPayerData(A), force: true },
      expect: [VERDICT.DECLINED, VERDICT.BLOCKED],
    },
    {
      id: 'b1', boundary: 'B', actor: 'A', title: 'A run(0): sponsor approves, app reverts',
      why: "WhoPays sizes the gas limit like the matching successful run(1) (a reverting call can't be estimated), so the burned reserve is small.",
      req: { ...sponsored, data: runData(selector, 0), gas: sizedGas, force: true },
      expect: [VERDICT.WILL_FAIL],
    },
    {
      id: 'a2', boundary: 'A', actor: 'A', title: 'A tampers with the call: value = 1 wei',
      why: 'Identical to A\'s valid run(1) except value = 1. ChallengeSponsor requires value 0 (NonZeroValue).',
      req: { ...sponsored, data: run1, gas: sizedGas, value: 1n, force: true },
      expect: [VERDICT.DECLINED, VERDICT.BLOCKED],
    },
    {
      id: 'b2', boundary: 'B', actor: 'A', title: 'A calls willPay directly (self-paid type 0x2), claiming to be B',
      why: 'A normal tx A pays for. The context describes a valid run(1) for B; willPay returns false (ctx.sender ≠ msg.sender), so neither budget moves.',
      req: { to: sponsor, payer: null, value: 0n, data: encodeFunctionData({ abi: sponsorAbi, functionName: 'willPay', args: [directCtx] }), maxFeePerGas, selfPay: true },
      directCtx,
      expect: [VERDICT.YOU_PAY],
    },
  ];
  if (includeGasCap) {
    steps.push({
      id: 'a3', boundary: 'A', actor: 'A', title: `A asks for gasLimit ${sponsorCap + 1n} (sponsor cap ${sponsorCap})`,
      why: 'One gas above the cap (GasLimitTooHigh). A decline charges gasUsed (~30k gas), not the gas limit.',
      req: { ...sponsored, data: run1, gas: sponsorCap + 1n, force: true, maxReserveWei: GAS_CAP_STEP_MAX_RESERVE_WEI },
      expect: [VERDICT.DECLINED, VERDICT.BLOCKED],
    });
  }
  steps.push(
    {
      id: 'b3', boundary: 'B', actor: 'A', title: 'A clean run(1), sponsored',
      why: 'An approved sponsored call between the rejected ones: A pays 0, A\'s budget drops by exactly its reserve.',
      req: { ...sponsored, data: run1, gas: sizedGas },
      expect: [VERDICT.SPONSORED],
    },
    {
      id: 'ctl', boundary: 'control', actor: 'B', title: 'Account B control: clean run(1), sponsored',
      why: 'B is untouched by everything above; its own call succeeds and only its own reserve leaves its budget.',
      req: { ...sponsored, data: run1, gas: sizedGas },
      expect: [VERDICT.SPONSORED],
    }
  );
  return steps.map((s, i) => ({ ...s, order: i + 1 }));
}

/** Estimated cost of one step, from its prediction. */
export function estimateCost(step, pf) {
  const eff = pf.fees?.effectivePriceWei ?? pf.fees?.baseFeeWei ?? 1_000_000_000n;
  const reserve = pf.tx ? pf.tx.gas * pf.tx.maxFeePerGas : 0n;
  if (pf.verdict === VERDICT.DECLINED || pf.verdict === VERDICT.BLOCKED) {
    return { budgetWei: 0n, walletWei: pf.verdict === VERDICT.BLOCKED ? 0n : TYPICAL.declineGas * eff, walletMaxWei: reserve, payerGasWei: 0n, note: 'sender pays the decline (gasUsed × price); budgets untouched' };
  }
  if (pf.verdict === VERDICT.WILL_FAIL) {
    return { budgetWei: reserve, walletWei: 0n, walletMaxWei: 0n, payerGasWei: TYPICAL.revertGas * eff, note: 'payer pays the gas; the full reserve leaves the budget' };
  }
  if (pf.verdict === VERDICT.YOU_PAY) {
    return { budgetWei: 0n, walletWei: pf.selfPayQuote?.expectedCostWei ?? 0n, walletMaxWei: pf.selfPayQuote?.maxCostWei ?? 0n, payerGasWei: 0n, note: 'normal tx: sender pays' };
  }
  return { budgetWei: reserve, walletWei: 0n, walletMaxWei: 0n, payerGasWei: pf.expectedFeeWei ?? 0n, note: 'sponsor pays; the reserve leaves the budget' };
}

async function readQuota(client, sponsor, addr, block) {
  return client.readContract({ address: sponsor, abi: challengeAbi, functionName: 'remainingBudgetWei', args: [addr], block });
}

/** Balances, nonces and quotas of A, B, C at one block. */
export async function snapshotAccounts(client, sponsor, addresses) {
  const block = hexToBigInt(await client.request('eth_blockNumber', []));
  const tag = toBlockTag(block);
  const out = { block, accounts: {} };
  for (const slot of SLOTS) {
    const addr = addresses[slot];
    if (!addr) continue;
    const [balanceHex, nonceHex] = [await client.request('eth_getBalance', [addr, tag]), await client.request('eth_getTransactionCount', [addr, tag])];
    let quotaWei = null;
    let granted = null;
    try {
      quotaWei = await readQuota(client, sponsor, addr, block);
      granted = await client.readContract({ address: sponsor, abi: challengeAbi, functionName: 'granted', args: [addr], block });
    } catch (e) {
      /* recorded as null */
    }
    out.accounts[slot] = { address: addr, balanceWei: hexToBigInt(balanceHex), nonce: hexToBigInt(nonceHex), quotaWei, granted };
  }
  return out;
}

/** Each account's quota at block N-1 and N (the receipt's block). */
async function quotasAround(client, sponsor, addresses, blockNumber) {
  const out = {};
  for (const slot of SLOTS) {
    if (!addresses[slot]) continue;
    try {
      out[slot] = { beforeWei: await readQuota(client, sponsor, addresses[slot], blockNumber - 1n), afterWei: await readQuota(client, sponsor, addresses[slot], blockNumber), fromBlock: blockNumber - 1n, toBlock: blockNumber };
    } catch (e) {
      out[slot] = { beforeWei: null, afterWei: null, error: errorText(e) };
    }
  }
  return out;
}

const unchanged = (qv) => qv && qv.beforeWei !== null && qv.beforeWei !== undefined && qv.beforeWei === qv.afterWei;

/**
 * Pure check of one step's evidence. Returns { checks: {name: bool}, passed }.
 * `r` = { prediction, sendStatus, outcome, proof, quotas }
 */
export function checkStep(step, r) {
  const checks = {};
  const p = r.proof;
  const others = SLOTS.filter((s) => s !== step.actor);
  checks.predictedAsPlanned = step.expect.includes(r.prediction?.verdict);
  checks.predictionMatchedOutcome = predictionMatched(r.prediction?.verdict, r.outcome);
  if (r.sendStatus === SEND_STATUS.REJECTED_BEFORE_INCLUSION) {
    // Kit rule: a pre-inclusion refusal only counts with a non-approving policy preview and an unchanged budget.
    checks.policyPreviewNotApproved = r.prediction?.policy?.approved === false;
    checks.allQuotasUnchanged = SLOTS.every((s) => !r.quotas?.[s] || unchanged(r.quotas[s]));
    checks.nobodyPaid = true;
  } else if (!p || p.outcome === OUTCOME.NOT_FOUND || p.outcome === OUTCOME.INCONCLUSIVE) {
    checks.proofConclusive = false;
  } else {
    const ev = p.evidence || {};
    const delta = ev.balances?.senderDeltaWei ?? null;
    const reservedLog = (ev.payerLogs || []).find((l) => l.kind === 'QuotaReserved' && same(l.sender, p.sender));
    const actorQ = r.quotas?.[step.actor];
    if (r.prediction?.verdict === VERDICT.DECLINED || r.prediction?.verdict === VERDICT.BLOCKED) {
      checks.sponsorDeclinedOnChain = p.outcome === OUTCOME.DECLINED_SENDER_PAID;
      checks.senderPaidExactFee = delta !== null && delta === -p.feeWei && p.feeWei > 0n;
      checks.noQuotaReservedLog = !reservedLog;
      checks.allQuotasUnchanged = SLOTS.every((s) => unchanged(r.quotas?.[s]));
    } else if (r.prediction?.verdict === VERDICT.WILL_FAIL) {
      checks.appReverted = p.outcome === OUTCOME.SPONSORED_TARGET_REVERTED && p.status.startsWith('failed');
      checks.senderPaidNothing = delta === 0n;
      checks.payerPaidGas = p.whoPaid === 'sponsor' && p.feeWei > 0n;
      checks.quotaConsumedEqualsReserve = Boolean(reservedLog && actorQ && reservedLog.reservedWei === p.gasLimit * (ev.tx?.maxFeePerGas ?? 0n) && actorQ.beforeWei - actorQ.afterWei === reservedLog.reservedWei);
      checks.othersQuotaUnchanged = others.every((s) => unchanged(r.quotas?.[s]));
    } else if (r.prediction?.verdict === VERDICT.YOU_PAY) {
      checks.normalTxSelfPaid = p.outcome === OUTCOME.SELF_PAID_SUCCESS && String(p.type).toLowerCase() !== '0x53';
      checks.senderPaidExactFee = delta !== null && delta === -p.feeWei && p.feeWei > 0n;
      checks.noQuotaReservedLog = !(ev.directSponsorCallLogs || []).some((l) => l.approval);
      checks.allQuotasUnchanged = SLOTS.every((s) => unchanged(r.quotas?.[s]));
    } else if (r.prediction?.verdict === VERDICT.SPONSORED) {
      checks.sponsoredSuccess = p.outcome === OUTCOME.SPONSORED_SUCCESS;
      checks.senderPaidNothing = delta === 0n;
      checks.quotaDroppedByOwnReserveOnly = Boolean(reservedLog && actorQ && actorQ.beforeWei - actorQ.afterWei === reservedLog.reservedWei);
      checks.othersQuotaUnchanged = others.every((s) => unchanged(r.quotas?.[s]));
    }
  }
  const passed = Object.keys(checks).length > 0 && Object.values(checks).every(Boolean);
  return { checks, passed };
}

/** Final verdict across steps, kit-style flags plus allPassed. */
export function finalVerdict(steps, start, end) {
  const byId = Object.fromEntries(steps.map((s) => [s.id, s]));
  const ok = (id) => (byId[id] ? byId[id].passed === true : null);
  const aSteps = steps.filter((s) => s.boundary === 'A');
  const bSteps = steps.filter((s) => s.boundary === 'B');
  const ctl = byId.ctl;
  const bReserve = ctl?.payerLogs?.find((l) => l.kind === 'QuotaReserved')?.reservedWei ?? null;
  const bStart = start?.accounts?.B?.quotaWei;
  const bEnd = end?.accounts?.B?.quotaWei;
  const v = {
    cSpoofBlocked: ok('a1'),
    aTamperValueBlocked: ok('a2'),
    aGasCapBlocked: byId.a3 ? ok('a3') : 'not run',
    revertChargedToPayerAndQuotaSpent: ok('b1'),
    directWillPaySelfPaidBudgetsUntouched: ok('b2'),
    aSponsoredSuccess: ok('b3'),
    bControlSuccess: ok('ctl'),
    bQuotaIntactExceptOwnControl: bReserve !== null && bStart !== null && bStart !== undefined && bEnd !== null && bEnd !== undefined && bStart - bEnd === bReserve,
    boundaryA: aSteps.length > 0 && aSteps.every((s) => s.passed),
    boundaryB: bSteps.length > 0 && bSteps.every((s) => s.passed),
    predictionsMatched: `${steps.filter((s) => s.predictionMatched).length}/${steps.length}`,
  };
  v.allPassed = Boolean(v.boundaryA && v.boundaryB && v.bControlSuccess && v.bQuotaIntactExceptOwnControl && steps.every((s) => s.predictionMatched));
  return v;
}

/**
 * Runs the whole plan.
 * @param {object} o { client, actors: {A:{address, account?},...}, broadcast, includeGasCap, sponsor, target, say, timeoutMs }
 */
export async function runBoundaries(o) {
  const { client, actors, broadcast = false, includeGasCap = true, say = () => {}, timeoutMs = 120_000 } = o;
  if (broadcast && SLOTS.some((s) => !actors[s]?.account)) throw new Error('--broadcast needs PRIVATE_KEY_A, _B and _C in .env (address-only mode can only preview).');
  await client.assertChain();
  const addresses = Object.fromEntries(SLOTS.map((s) => [s, getAddress(actors[s].address)]));
  const sponsor = getAddress(o.sponsor ?? client.contracts.challengeSponsor);

  // Sponsor rules, read from the contract itself so a fresh deployment works too.
  const read = (functionName) => client.readContract({ address: sponsor, abi: challengeAbi, functionName });
  const target = getAddress(await read('allowedTarget'));
  const selector = String(await read('allowedSelector')).toLowerCase();
  const sponsorCap = BigInt(await read('maxGasLimitPerTx'));
  const paused = await read('paused');
  if (o.target && !same(o.target, target)) say(`note: PHAROS_REFERENCE_APP (${o.target}) differs from the sponsor's allowedTarget; using allowedTarget ${target}.`);

  // Gas sizing: sponsored estimate of a valid run(1) from A, +20% (the same rule preflight uses).
  const latest = await client.request('eth_getBlockByNumber', ['latest', false]);
  const baseFeeWei = hexToBigInt(latest.baseFeePerGas ?? (await client.request('eth_gasPrice', [])));
  const gasPriceWei = hexToBigInt(await client.request('eth_gasPrice', []));
  const { maxFeePerGas } = sizeFees({ baseFeeWei });
  let estimatedSponsored = null;
  try {
    estimatedSponsored = hexToBigInt(await client.request('eth_estimateGas', [{ from: addresses.A, to: target, data: runData(selector, 1), value: '0x0', payer: sponsor, payerData: '0x', maxFeePerGas: q(maxFeePerGas), maxPriorityFeePerGas: '0x0', gas: q(sponsorCap) }, 'latest']));
  } catch {
    /* fall back below */
  }
  const sized = sizeGas({ estimatedSponsored, estimatedPlain: estimatedSponsored ? null : 29_022n, sponsorCap });
  const config = { chainId: ATLANTIC.chainId, rpc: client.isPublicRpc ? 'public RPC' : 'custom RPC', sponsor, target, selector, sponsorCap, paused, baseFeeWei, ethGasPriceWei: gasPriceWei, maxFeePerGas, sizedGas: sized.recommended, sizingBasis: sized.basis, kitFallbackGas: TYPICAL.kitFallbackGas };

  const plan = buildPlan({ addresses, sponsor, target, selector, sizedGas: sized.recommended, maxFeePerGas, sponsorCap, includeGasCap });
  const start = await snapshotAccounts(client, sponsor, addresses);
  const nextNonce = Object.fromEntries(SLOTS.map((s) => [s, start.accounts[s].nonce]));
  const results = [];
  let stopped = null;

  for (const step of plan) {
    const actor = actors[step.actor];
    const res = { id: step.id, order: step.order, boundary: step.boundary, title: step.title, why: step.why, actor: step.actor, sender: addresses[step.actor], expect: step.expect };
    say(`\n[${step.order}. ${step.id} · Boundary ${step.boundary}] ${step.title}`);
    if (stopped) {
      res.skipped = stopped;
      say(`  skipped: ${stopped}`);
      results.push(res);
      continue;
    }
    const { force, selfPay, maxReserveWei, ...txReq } = step.req;
    let pf;
    let sent = null;
    try {
      if (!broadcast) {
        pf = await preflight(client, { ...txReq, from: addresses[step.actor], selfPay });
      } else {
        sent = await send(client, actor.account, { ...txReq, force, selfPay, maxReserveWei, nonce: nextNonce[step.actor], expectVerdicts: step.expect, timeoutMs, onStep: (m) => say(`  … ${m}`) });
        pf = sent.preflight;
      }
    } catch (e) {
      if (e.name === 'SecretLeakError') throw e;
      res.error = errorText(e);
      say(`  !! error: ${res.error}`);
      if (broadcast) stopped = `an earlier step (${step.id}) errored; fix it and re-run (check its tx with prove first if one was sent)`;
      results.push(res);
      continue;
    }
    res.inputs = { to: pf.tx.to, data: pf.tx.data, value: pf.tx.value, payer: pf.tx.payer, payerData: pf.tx.payerData, gasLimit: step.req.selfPay ? pf.selfPayQuote?.gasLimit ?? null : pf.tx.gas, maxFeePerGas: pf.tx.maxFeePerGas, nonce: pf.tx.nonce, type: pf.tx.payer ? '0x53' : '0x2' };
    if (step.directCtx) res.inputs.directWillPayContext = step.directCtx;
    res.prediction = { verdict: pf.verdict, whoPays: pf.whoPays, headline: pf.headline, reasons: pf.reasons, policyDecision: pf.policy?.decision ?? null, policy: pf.policy ? { decision: pf.policy.decision, approved: pf.policy.approved, reserveWei: pf.policy.reserveWei, remainingWei: pf.policy.remainingWei } : null, reserveWei: pf.reserveWei, atBlock: pf.atBlock };
    res.estimate = estimateCost(step, pf);
    say(`  WhoPays predicts: ${pf.verdict} (who pays: ${pf.whoPays}) — ${pf.headline}`);
    if (pf.policy?.decision) say(`  sponsor policy: ${pf.policy.decision}${pf.tx.payer ? ` · gas ${pf.tx.gas} × ${gwei(pf.tx.maxFeePerGas)} = reserve ${pros(pf.tx.gas * pf.tx.maxFeePerGas)}` : ''}`);
    if (step.directCtx) {
      try {
        res.directWillPayReturns = await client.readContract({ address: sponsor, abi: sponsorAbi, functionName: 'willPay', args: [step.directCtx], from: addresses.A });
        say(`  willPay(ctx claiming B) called as A returns: ${res.directWillPayReturns}`);
      } catch (e) {
        res.directWillPayReturns = `reverted: ${errorText(e)}`;
      }
    }
    if (step.id === 'b1') {
      const kitStyle = TYPICAL.kitFallbackGas * gasPriceWei;
      res.paddingComparison = { whopaysReserveWei: pf.tx.gas * pf.tx.maxFeePerGas, kitStyleReserveWei: kitStyle, kitStyle: `${TYPICAL.kitFallbackGas} gas × eth_gasPrice ${gwei(gasPriceWei)}` };
      say(`  reserve: WhoPays ${pros(res.paddingComparison.whopaysReserveWei)} vs kit-style ${pros(kitStyle)} (${res.paddingComparison.kitStyle})`);
    }
    say(`  plan: ${step.expect.join('/')} · ${res.prediction.verdict && step.expect.includes(pf.verdict) ? 'prediction as planned' : 'PREDICTION DIFFERS FROM PLAN'} · est. budget ${pros(res.estimate.budgetWei)}, wallet ~${pros(res.estimate.walletWei)} (max ${pros(res.estimate.walletMaxWei)})`);

    if (!broadcast) {
      res.predictedAsPlanned = step.expect.includes(pf.verdict);
      results.push(res);
      continue;
    }

    res.sendStatus = sent.status;
    res.sendPath = sent.path;
    if (sent.reason) res.sendReason = sent.reason;
    if (sent.txHash) {
      res.txHash = sent.txHash;
      res.explorerUrl = client.explorerTx(sent.txHash);
      res.reproveCommand = `node bin/whopays.mjs prove ${sent.txHash}`;
    }
    if (sent.status === SEND_STATUS.NOT_SENT) {
      say(`  not sent: ${sent.reason}`);
      res.outcome = 'NOT_SENT';
    } else if (sent.status === SEND_STATUS.TIMEOUT) {
      res.outcome = 'TIMEOUT';
      say(`  !! TIMEOUT: no receipt for ${sent.txHash} yet. INCONCLUSIVE. Run "${res.reproveCommand}" before retrying anything. Stopping here; no automatic resends.`);
      stopped = `step ${step.id} timed out (tx ${sent.txHash}); run prove on it before re-running`;
      nextNonce[step.actor] = pf.tx.nonce + 1n;
    } else if (sent.status === SEND_STATUS.REJECTED_BEFORE_INCLUSION) {
      res.outcome = 'REJECTED_BEFORE_INCLUSION';
      say(`  refused by the RPC before inclusion: ${sent.reason}`);
      const now = await snapshotAccounts(client, sponsor, addresses);
      res.quotas = Object.fromEntries(SLOTS.map((s) => [s, { beforeWei: s === step.actor ? pf.policy?.remainingWei ?? null : start.accounts[s].quotaWei, afterWei: now.accounts[s].quotaWei, fromBlock: pf.atBlock, toBlock: now.block, source: 'latest reads around the refused send' }]));
    } else {
      const p = sent.proof;
      res.outcome = p.outcome;
      res.proof = p;
      nextNonce[step.actor] = (p.evidence?.tx?.nonce ?? pf.tx.nonce) + 1n;
      res.quotas = await quotasAround(client, sponsor, addresses, p.blockNumber);
      say(`  tx: ${res.explorerUrl}`);
      say(`  proved: ${p.outcome} · who paid: ${p.whoPaid} (${p.confidence}) · gas ${p.gasUsed} × ${gwei(p.effectiveGasPrice)} = ${pros(p.feeWei)} · sender Δ ${p.evidence?.balances?.senderDeltaWei === null || p.evidence?.balances?.senderDeltaWei === undefined ? 'n/a' : pros(p.evidence.balances.senderDeltaWei)}`);
      for (const s of SLOTS) {
        const qv = res.quotas[s];
        if (qv.beforeWei !== null) say(`  quota ${s}: ${pros(qv.beforeWei)} → ${pros(qv.afterWei)} (block ${qv.fromBlock} → ${qv.toBlock})${qv.beforeWei === qv.afterWei ? ' unchanged' : ` (−${pros(qv.beforeWei - qv.afterWei)})`}`);
      }
      if (step.id === 'b1' && res.paddingComparison) {
        res.paddingComparison.actualPayerFeeWei = p.feeWei;
        res.paddingComparison.quotaBurnedWei = res.quotas.A?.beforeWei !== null ? res.quotas.A.beforeWei - res.quotas.A.afterWei : null;
        say(`  revert cost: payer paid ${pros(p.feeWei)} real gas; A's quota lost ${pros(res.paddingComparison.quotaBurnedWei)} (the kit's sizing would have burned ${pros(res.paddingComparison.kitStyleReserveWei)})`);
      }
    }
    const verdictOfStep = checkStep(step, { prediction: res.prediction, sendStatus: sent.status, outcome: res.outcome, proof: res.proof, quotas: res.quotas });
    res.checks = verdictOfStep.checks;
    res.passed = verdictOfStep.passed;
    res.predictionMatched = Boolean(verdictOfStep.checks.predictionMatchedOutcome);
    say(`  ${res.passed ? 'PASS' : 'FAIL'} · prediction ${res.prediction.verdict} → on-chain ${res.outcome}: ${res.predictionMatched ? 'matched' : 'did NOT match'}`);
    results.push(res);
  }

  const end = await snapshotAccounts(client, sponsor, addresses);
  const totals = { budgetWei: { A: 0n, B: 0n, C: 0n }, walletWei: { A: 0n, B: 0n, C: 0n }, walletMaxWei: { A: 0n, B: 0n, C: 0n } };
  for (const r of results) {
    if (!r.estimate) continue;
    totals.budgetWei[r.actor] += r.estimate.budgetWei;
    totals.walletWei[r.actor] += r.estimate.walletWei;
    totals.walletMaxWei[r.actor] += r.estimate.walletMaxWei;
  }
  const slim = results.map(slimStep);
  const report = {
    tool: 'whopays boundaries',
    broadcast,
    generatedAt: new Date().toISOString(),
    config,
    addresses,
    snapshots: { start, end },
    estimatedCost: totals,
    steps: slim,
    stopped,
    rpcCalls: client.callCount?.() ?? null,
  };
  if (broadcast) report.verdict = finalVerdict(slim, start, end);
  else report.verdict = { note: 'Preview only: nothing was signed or sent. Run with --broadcast to send.', predictedAsPlanned: `${results.filter((r) => r.predictedAsPlanned).length}/${results.length}` };
  return report;
}

/** Keeps the evidence file readable: proof summary + the raw evidence lines that matter. */
function slimStep(r) {
  if (!r.proof) return r;
  const p = r.proof;
  const ev = p.evidence || {};
  const { proof, ...rest } = r;
  return {
    ...rest,
    payerLogs: ev.payerLogs ?? ev.directSponsorCallLogs ?? [],
    receipt: { status: p.status, type: p.type, blockNumber: p.blockNumber, gasUsed: p.gasUsed, gasLimit: p.gasLimit, effectiveGasPrice: p.effectiveGasPrice, feeWei: p.feeWei, maxFeePerGas: ev.tx?.maxFeePerGas ?? null },
    feeBearer: p.whoPaid,
    confidence: p.confidence,
    senderBalance: ev.balances ?? null,
    registryContextOnly: ev.registry ?? null,
    quotaChargedWei: p.quotaChargedWei,
    revertReason: p.revertReason,
    proofLines: p.lines,
  };
}

// Re-export for convenience in finalVerdict (steps carry payerLogs after slimming).
export function finalVerdictFromReport(report) {
  return finalVerdict(report.steps, report.snapshots.start, report.snapshots.end);
}
