// A small autonomous gasless agent ("Activate once, run gasless after").
// Loop per task: preflight → decide (send sponsored / trim gas / switch to self-pay / stop)
//                → send → prove → update its budget model. Every decision is explained in words.
// Defaults to a DRY RUN (reads only). Live mode is hard-capped at 3 sponsored sends.
import { CONTRACTS } from './constants.js';
import { preflight } from './preflight.js';
import { send, SEND_STATUS } from './send.js';
import { VERDICT } from './verdict.js';
import { pros } from './units.js';

export const AGENT_LIVE_HARD_CAP = 3;

const runData = (n) => `0xa444f5e9${BigInt(n).toString(16).padStart(64, '0')}`;

/**
 * @param {object} o
 * @param {object} o.client              createWhoPaysClient() or createMockClient()
 * @param {string} o.address             agent's address (public)
 * @param {object} [o.account]           viem account; required only for live sends
 * @param {number} [o.calls=5]           goal: call run(input) this many times
 * @param {bigint|number} [o.input=1]
 * @param {boolean} [o.live=false]
 * @param {number} [o.maxLiveSends=3]    clamped to AGENT_LIVE_HARD_CAP
 * @param {bigint} [o.allowanceWei]      the agent's own spending allowance (sponsor budget it may use + any self-pay)
 * @param {bigint} [o.startGas=150000n]  a naive gas limit, like many tools default to (the agent learns to trim it)
 * @param {boolean} [o.allowSelfPay=false]
 * @param {(ev:object)=>void} [o.onEvent]
 */
export async function runAgent(o) {
  const {
    client, address, account = null, calls = 5, input = 1n, live = false,
    allowanceWei = 200_000_000_000_000n, startGas = 150000n, allowSelfPay = false, onEvent = () => {},
  } = o;
  const maxLiveSends = Math.min(o.maxLiveSends ?? AGENT_LIVE_HARD_CAP, AGENT_LIVE_HARD_CAP);
  if (live && !account) throw new Error('Live mode needs a local account.');
  let seq = 0;
  const events = [];
  const emit = (kind, text, data = {}) => {
    const ev = { seq: ++seq, at: new Date().toISOString(), kind, text, ...data };
    events.push(ev);
    onEvent(ev);
    return ev;
  };

  const model = { allowanceWei, usedWei: 0n, senderPaidWei: 0n, sponsorRemainingWei: null, simulatedSpendWei: 0n, done: 0, liveSends: 0 };
  const req = { to: CONTRACTS.referenceApp, payer: CONTRACTS.challengeSponsor, data: runData(input) };
  let gas = BigInt(startGas);
  let stopReason = null;

  emit('start', `Goal: call run(${input}) ${calls} time${calls === 1 ? '' : 's'} as ${address}. Mode: ${live ? `LIVE (at most ${maxLiveSends} sponsored sends)` : 'dry run (nothing is sent)'}. My allowance: ${pros(allowanceWei)}.`, { model: snapshot(model) });

  task: for (let i = 1; i <= calls; i++) {
    emit('think', `Task ${i}/${calls}: before I sign anything, I ask who would pay.`);
    for (let attempt = 0; attempt < 3; attempt++) {
      const pf = await preflight(client, { ...req, from: address, gas, selfPay: allowSelfPay });
      const remaining = pf.remainingWei ?? null;
      const effRemaining = remaining === null ? null : live ? remaining : remaining - model.simulatedSpendWei;
      model.sponsorRemainingWei = effRemaining;
      emit('check', `Preflight says ${pf.verdict}: ${pf.headline}`, { verdict: pf.verdict, reserveWei: pf.reserveWei, gas: pf.gas.chosen, recommendedGas: pf.gas.recommended, model: snapshot(model) });

      if (pf.verdict === VERDICT.BLOCKED) { stopReason = `The network would refuse it (${pf.reasons[0] ?? 'blocked'}). Stopping.`; break task; }
      if (pf.verdict === VERDICT.WILL_FAIL) { stopReason = `The call would revert${pf.approveThenRevert ? ` and burn ${pros(pf.quotaBurnIfSentWei)} of sponsor budget for nothing` : ''}. A careful agent does not send that. Stopping.`; break task; }

      if (pf.verdict === VERDICT.SPONSORED) {
        const trim = pf.advice.find((a) => a.code === 'TRIM_GAS_LIMIT');
        if (trim && gas > pf.gas.recommended) {
          emit('decide', `TRIM: my gas limit ${gas} is padded. The sponsor reserves gasLimit × maxFee up front, so I trim to ${pf.gas.recommended} and save ${pros(trim.saveWei)} of budget per send. Checking again.`, { decision: 'trim', from: gas, to: pf.gas.recommended });
          gas = pf.gas.recommended;
          continue;
        }
        const reserve = pf.reserveWei;
        if (model.usedWei + reserve > model.allowanceWei) { stopReason = `STOP: this send would take my spending to ${pros(model.usedWei + reserve)}, above my allowance of ${pros(model.allowanceWei)}.`; break task; }
        if (effRemaining !== null && effRemaining - reserve < reserve) { stopReason = `STOP: the sponsor budget (${pros(effRemaining)}) would be nearly gone after this send. I stop before it runs out so the next call can't be surprised by a decline.`; break task; }
        if (live && model.liveSends >= maxLiveSends) { stopReason = `STOP: I reached my live limit of ${maxLiveSends} sponsored sends.`; break task; }

        emit('decide', `SEND SPONSORED: the sponsor approves, reserve ${pros(reserve)}, I pay 0. ${effRemaining !== null ? `About ${(effRemaining - reserve) / reserve} sends would be left after this one.` : ''}`, { decision: 'sponsored' });
        if (live) {
          const r = await send(client, account, { ...req, gas });
          model.liveSends += 1;
          if (r.status !== SEND_STATUS.SENT) { stopReason = `STOP: the send did not land (${r.status}: ${r.reason ?? ''}).`; break task; }
          emit('send', `Sent ${r.txHash}`, { txHash: r.txHash, explorerUrl: r.explorerUrl });
          emit('proof', `Proved: ${r.proof.outcome}. Who paid: ${r.proof.whoPaid}. ${r.proof.paddingWastePct !== null ? `Padding: ${r.proof.paddingWastePct}% of the reserve.` : ''}`, { outcome: r.proof.outcome, whoPaid: r.proof.whoPaid, txHash: r.txHash, explorerUrl: r.explorerUrl, paddingWastePct: r.proof.paddingWastePct });
          if (r.proof.whoPaid !== 'sponsor') { stopReason = 'STOP: the proof says the sponsor did not pay. I stop instead of guessing.'; break task; }
          model.usedWei += r.proof.quotaChargedWei ?? reserve;
          if (effRemaining !== null) model.sponsorRemainingWei = effRemaining - (r.proof.quotaChargedWei ?? reserve);
        } else {
          emit('send', `Dry run: I would now sign a 0x53 with gas ${gas} and send it. Nothing was sent.`, { simulated: true });
          model.usedWei += reserve;
          model.simulatedSpendWei += reserve;
          if (effRemaining !== null) model.sponsorRemainingWei = effRemaining - reserve;
        }
        model.done += 1;
        emit('model', `Budget model: I've used ${pros(model.usedWei)} of my ${pros(model.allowanceWei)} allowance; sponsor budget ≈ ${pros(model.sponsorRemainingWei)}.`, { model: snapshot(model) });
        continue task;
      }

      // DECLINED or YOU_PAY. A padded gas limit can be the only reason for an "InsufficientBudget" decline:
      // the sponsor reserves gasLimit × maxFee, so trim first and ask again before giving up.
      if (pf.verdict === VERDICT.DECLINED && pf.policy?.decision === 'InsufficientBudget' && pf.gas?.recommended && gas > pf.gas.recommended) {
        emit('decide', `TRIM: the sponsor declined because my padded gas limit (${gas}) reserves more than the budget left. I trim to ${pf.gas.recommended} and ask again.`, { decision: 'trim', from: gas, to: pf.gas.recommended });
        gas = pf.gas.recommended;
        continue;
      }
      // DECLINED or YOU_PAY
      if ((pf.verdict === VERDICT.YOU_PAY || pf.verdict === VERDICT.DECLINED) && allowSelfPay && pf.selfPayQuote) {
        const cost = pf.selfPayQuote.maxCostWei;
        if (model.usedWei + cost > model.allowanceWei) { stopReason = `STOP: paying myself (up to ${pros(cost)}) would exceed my allowance.`; break task; }
        emit('decide', `SELF-PAY: the sponsor won't cover this, and you allowed self-pay. A normal transaction costs about ${pros(pf.selfPayQuote.expectedCostWei)}.`, { decision: 'self-pay' });
        if (live) {
          const r = await send(client, account, { ...req, selfPay: true });
          if (r.status !== SEND_STATUS.SENT) { stopReason = `STOP: self-pay did not land (${r.status}).`; break task; }
          emit('proof', `Proved: ${r.proof.outcome}. Who paid: ${r.proof.whoPaid}.`, { outcome: r.proof.outcome, whoPaid: r.proof.whoPaid, txHash: r.txHash, explorerUrl: r.explorerUrl });
          model.senderPaidWei += r.proof.feeWei;
          model.usedWei += r.proof.feeWei;
        } else {
          emit('send', 'Dry run: I would now send a normal, self-paid transaction. Nothing was sent.', { simulated: true });
          model.usedWei += cost;
        }
        model.done += 1;
        continue task;
      }
      stopReason = `STOP: the sponsor declined (${pf.reasons.find((r) => r.startsWith('Sponsor policy')) ?? 'no reason'}). Sending anyway would land as a failure and charge you, and self-pay is not allowed. Stopping.`;
      break task;
    }
    stopReason = 'STOP: I could not settle on a safe gas limit.';
    break;
  }

  if (stopReason) emit('stop', stopReason, { model: snapshot(model) });
  emit('done', `Finished ${model.done}/${calls} task${calls === 1 ? '' : 's'}. Sponsor budget used: ${pros(model.usedWei - model.senderPaidWei)}. You paid: ${pros(model.senderPaidWei)}.`, { model: snapshot(model) });
  return { done: model.done, calls, stopReason, model: snapshot(model), events };
}

function snapshot(m) {
  return { allowanceWei: m.allowanceWei, usedWei: m.usedWei, senderPaidWei: m.senderPaidWei, sponsorRemainingWei: m.sponsorRemainingWei, done: m.done, liveSends: m.liveSends };
}
