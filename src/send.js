// send(): preflight → (sponsored 0x53 | opt-in self-pay | refuse) → wait → prove.
// Signing happens locally with the caller's viem account. Raw bytes go out via eth_sendRawTransaction.
import { hexToBigInt, keccak256 } from 'viem';
import { challengeAbi, DEFAULTS } from './constants.js';
import { preflight, isChallengeSponsor } from './preflight.js';
import { prove } from './prove.js';
import { errorText } from './rpc.js';
import { signSponsored } from './encode.js';
import { VERDICT } from './verdict.js';
import { pros } from './units.js';

export const SEND_STATUS = Object.freeze({
  NOT_SENT: 'NOT_SENT',
  SENT: 'SENT', // included; see proof
  REJECTED_BEFORE_INCLUSION: 'REJECTED_BEFORE_INCLUSION', // RPC refused it: nobody paid, nonce unused
  TIMEOUT: 'TIMEOUT', // no receipt yet: proves nothing; run prove(hash) later before retrying
});

const PRE_INCLUSION = [
  ['TX_SPONSOR_BELOW_WATER_LEVEL', 'the sponsor is below the water level'],
  ['TX_SPONSOR_GASPRICE_TOO_HIGH', 'maxFeePerGas is above the sponsor’s gas-price cap'],
  ['TX_SPONSOR_WITHDRAW_PENDING', 'the sponsor is exiting'],
  ['TX_GAS_PAYER_AUTH_NULL', 'payer authorization is missing or invalid'],
  ['TX_DECODE_FAILED', 'the node could not decode the transaction bytes'],
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function snapshot(client, address, payer) {
  const block = hexToBigInt(await client.request('eth_blockNumber', []));
  const tag = `0x${block.toString(16)}`;
  const balanceWei = hexToBigInt(await client.request('eth_getBalance', [address, tag]));
  const snap = { block, balanceWei };
  if (payer && isChallengeSponsor(client, payer)) {
    try {
      snap.quotaWei = await client.readContract({ address: payer, abi: challengeAbi, functionName: 'remainingBudgetWei', args: [address], block });
    } catch {
      /* optional */
    }
  }
  return snap;
}

async function waitForReceipt(client, hash, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const r = await client.request('eth_getTransactionReceipt', [hash]).catch(() => null);
    if (r) return r;
    await sleep(Math.max(0, Math.min(2500, end - Date.now())));
  }
  return null;
}

/**
 * @param {object} client   createWhoPaysClient()
 * @param {object} account  a viem local account (e.g. loadAccount('A').account)
 * @param {object} req      { to, data, value?, payer?, payerData?, gas?, maxFeePerGas?,
 *                            selfPay?: boolean   // opt in: if the sponsor won't pay, send a normal tx you pay for
 *                            force?: boolean     // send the 0x53 even if preflight says DECLINED/WILL_FAIL (to prove a boundary)
 *                            expectVerdicts?: string[] // refuse to send unless preflight's verdict is one of these
 *                            nonce?: bigint|number     // intended nonce (see preflight)
 *                            maxReserveWei?: bigint, timeoutMs?: number, onStep?: (msg) => void }
 */
export async function send(client, account, req) {
  const step = req.onStep ?? (() => {});
  const maxReserveWei = req.maxReserveWei ?? DEFAULTS.maxReserveWei;
  const pf = await preflight(client, { ...req, from: account.address });
  step(`preflight: ${pf.verdict} — ${pf.headline}`);

  // A scripted run (e.g. npm run boundaries) states the verdict it planned for. Anything else is a surprise: stop.
  if (Array.isArray(req.expectVerdicts) && !req.expectVerdicts.includes(pf.verdict)) {
    return { status: SEND_STATUS.NOT_SENT, path: null, reason: `Preflight said ${pf.verdict}, but this step planned for ${req.expectVerdicts.join('/')}. Not sent: ${pf.headline}`, preflight: pf };
  }

  // Pick a path.
  let path = null;
  if (pf.verdict === VERDICT.SPONSORED) path = 'sponsored';
  else if (pf.verdict === VERDICT.YOU_PAY) path = 'self-pay';
  else if (req.force && req.payer) path = 'sponsored';
  else if (req.force && !req.payer) path = 'self-pay';

  if (!path) {
    return { status: SEND_STATUS.NOT_SENT, path: null, reason: `${pf.verdict}: ${pf.headline}`, preflight: pf };
  }
  if (path === 'self-pay' && !req.selfPay && !req.force) {
    return { status: SEND_STATUS.NOT_SENT, path: null, reason: 'Self-pay needs an explicit opt-in (selfPay: true).', preflight: pf };
  }

  let signed;
  let spendCapWei;
  if (path === 'sponsored') {
    spendCapWei = pf.tx.gas * pf.tx.maxFeePerGas;
    if (spendCapWei > maxReserveWei) {
      return { status: SEND_STATUS.NOT_SENT, path, reason: `Guardrail: this would reserve ${pros(spendCapWei)}, above the ${pros(maxReserveWei)} limit. Trim gas/fee or raise maxReserveWei.`, preflight: pf };
    }
    signed = await signSponsored(account, pf.tx);
  } else {
    const q = pf.selfPayQuote;
    if (!q) return { status: SEND_STATUS.NOT_SENT, path, reason: 'No self-pay gas estimate available (the call may revert).', preflight: pf };
    spendCapWei = q.maxCostWei;
    if (spendCapWei > maxReserveWei) {
      return { status: SEND_STATUS.NOT_SENT, path, reason: `Guardrail: self-pay could cost up to ${pros(spendCapWei)}, above the ${pros(maxReserveWei)} limit.`, preflight: pf };
    }
    if (q.affordable === false) {
      return { status: SEND_STATUS.NOT_SENT, path, reason: `Not enough balance to self-pay (needs up to ${pros(q.maxCostWei)}).`, preflight: pf };
    }
    const raw = await account.signTransaction({
      type: 'eip1559',
      chainId: pf.tx.chainId,
      nonce: Number(pf.tx.nonce),
      gas: q.gasLimit,
      maxFeePerGas: q.maxFeePerGas,
      maxPriorityFeePerGas: pf.tx.maxPriorityFeePerGas,
      to: pf.tx.to,
      value: pf.tx.value,
      data: pf.tx.data,
    });
    signed = { raw, hash: keccak256(raw), sender: account.address };
  }

  const before = await snapshot(client, account.address, path === 'sponsored' ? pf.tx.payer : null);
  step(`sending ${path === 'sponsored' ? '0x53 sponsored' : 'normal (self-paid)'} tx ${signed.hash}`);
  try {
    await client.request('eth_sendRawTransaction', [signed.raw]);
  } catch (err) {
    const text = errorText(err);
    const known = PRE_INCLUSION.find(([code]) => text.includes(code));
    return {
      status: SEND_STATUS.REJECTED_BEFORE_INCLUSION,
      path,
      txHash: signed.hash,
      reason: `The RPC refused the transaction before inclusion${known ? ` (${known[0]}: ${known[1]})` : ''}. Nobody paid and the nonce was not used. RPC said: ${text}`,
      preflight: pf,
    };
  }

  const receipt = await waitForReceipt(client, signed.hash, req.timeoutMs ?? DEFAULTS.receiptTimeoutMs);
  if (!receipt) {
    return { status: SEND_STATUS.TIMEOUT, path, txHash: signed.hash, explorerUrl: client.explorerTx(signed.hash), reason: 'No receipt before the timeout. This proves nothing. Run prove(hash) later before retrying.', preflight: pf };
  }
  const after = await snapshot(client, account.address, path === 'sponsored' ? pf.tx.payer : null);
  const proof = await prove(client, signed.hash, { snapshots: { before, after } });
  step(`proved: ${proof.outcome} — who paid: ${proof.whoPaid}`);
  return { status: SEND_STATUS.SENT, path, txHash: signed.hash, explorerUrl: proof.explorerUrl, preflight: pf, proof };
}
