import './_offline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeFunctionData } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { send, SEND_STATUS } from '../src/send.js';
import { CONTRACTS } from '../src/constants.js';
import { decodeSponsored } from '../src/encode.js';

const GWEI = 1_000_000_000n;
const hex = (n) => `0x${BigInt(n).toString(16)}`;
const RUN1 = '0xa444f5e90000000000000000000000000000000000000000000000000000000000000001';

/** In-memory fake of the Atlantic RPC. Records what would have been broadcast. */
function fakeClient({ decision = 0, remaining = 20_000_000_000_000_000n, granted = true, targetReverts = false, rejectWith = null, balance = 10n ** 16n } = {}) {
  const sent = [];
  let receiptReady = false;
  const request = async (method, params) => {
    switch (method) {
      case 'eth_chainId': return hex(688689);
      case 'eth_getTransactionCount': return '0x3';
      case 'eth_getBalance': return hex(balance);
      case 'eth_blockNumber': return hex(100);
      case 'eth_getBlockByNumber': return { number: hex(100), baseFeePerGas: hex(GWEI), transactions: [] };
      case 'eth_gasPrice': return hex(10n * GWEI);
      case 'eth_call':
        if (targetReverts) { const e = new Error('execution reverted'); e.data = '0xaf458c07'; throw e; }
        return '0x';
      case 'eth_estimateGas':
        if (params[0].payer && decision !== 0) throw new Error('execution reverted');
        return params[0].payer ? hex(44564) : hex(29022);
      case 'eth_sendRawTransaction':
        if (rejectWith) throw new Error(rejectWith);
        sent.push(params[0]);
        receiptReady = true;
        return '0xabc';
      case 'eth_getTransactionReceipt':
      case 'eth_getTransactionByHash':
        return receiptReady ? null : null; // proving is covered elsewhere; here we stop at TIMEOUT
      default: throw new Error(`unexpected ${method}`);
    }
  };
  const readContract = async ({ functionName }) => {
    switch (functionName) {
      case 'lockedBalanceOf': return 410n * 10n ** 18n;
      case 'maxGasPriceOf': return 20n * GWEI;
      case 'withdrawalOf': return [0n, 0n];
      case 'maxGasLimitPerTx': return 300000n;
      case 'checkPayment': return [decision, 0n, remaining];
      case 'granted': return granted;
      case 'willPay': return decision === 0;
      case 'remainingBudgetWei': return remaining;
      default: throw new Error(`unexpected read ${functionName}`);
    }
  };
  return { request, readContract, assertChain: async () => true, contracts: { ...CONTRACTS }, explorerTx: (h) => `x/${h}`, sent };
}

const account = privateKeyToAccount(generatePrivateKey());
const base = { to: CONTRACTS.referenceApp, data: RUN1, payer: CONTRACTS.challengeSponsor, timeoutMs: 1 };

test('SPONSORED → signs a right-sized 0x53 and broadcasts it', async () => {
  const c = fakeClient();
  const r = await send(c, account, base);
  assert.equal(r.path, 'sponsored');
  assert.equal(r.status, SEND_STATUS.TIMEOUT); // fake chain never mines
  assert.equal(c.sent.length, 1);
  const d = await decodeSponsored(c.sent[0]);
  assert.equal(d.sender, account.address);
  assert.equal(d.gas, 53477n);
  assert.equal(d.maxFeePerGas, 1_200_000_000n);
  assert.equal(d.payer, CONTRACTS.challengeSponsor);
});

test('DECLINED → nothing is sent unless the caller opts in', async () => {
  const c = fakeClient({ decision: 9, remaining: 0n, granted: false });
  const r = await send(c, account, base);
  assert.equal(r.status, SEND_STATUS.NOT_SENT);
  assert.equal(r.preflight.verdict, 'DECLINED');
  assert.equal(c.sent.length, 0);
});

test('DECLINED + selfPay → sends a normal type-2 tx paid by the sender', async () => {
  const c = fakeClient({ decision: 9, remaining: 0n, granted: false });
  const r = await send(c, account, { ...base, selfPay: true });
  assert.equal(r.path, 'self-pay');
  assert.equal(c.sent.length, 1);
  assert.ok(c.sent[0].startsWith('0x02'));
});

test('DECLINED + force → sends the 0x53 anyway (to prove a decline on-chain)', async () => {
  const c = fakeClient({ decision: 9, remaining: 0n, granted: false });
  const r = await send(c, account, { ...base, force: true });
  assert.equal(r.path, 'sponsored');
  assert.ok(c.sent[0].startsWith('0x53'));
});

test('WILL_FAIL → refused (approve-then-revert would burn sponsor budget)', async () => {
  const c = fakeClient({ targetReverts: true });
  const r = await send(c, account, base);
  assert.equal(r.status, SEND_STATUS.NOT_SENT);
  assert.equal(r.preflight.verdict, 'WILL_FAIL');
  assert.equal(r.preflight.approveThenRevert, true);
  assert.equal(c.sent.length, 0);
});

test('spend guardrail blocks an oversized reservation', async () => {
  const c = fakeClient();
  const r = await send(c, account, { ...base, gas: 300000n, maxFeePerGas: 20n * GWEI });
  assert.equal(r.status, SEND_STATUS.NOT_SENT);
  assert.match(r.reason, /Guardrail/);
  assert.equal(c.sent.length, 0);
});

test('RPC refusal is reported as REJECTED_BEFORE_INCLUSION (nobody paid)', async () => {
  const c = fakeClient({ rejectWith: 'TX_SPONSOR_GASPRICE_TOO_HIGH' });
  const r = await send(c, account, base);
  assert.equal(r.status, SEND_STATUS.REJECTED_BEFORE_INCLUSION);
  assert.match(r.reason, /Nobody paid/);
});

test('sanity: encodeFunctionData run(1) matches the selector the sponsor allows', () => {
  const d = encodeFunctionData({ abi: [{ type: 'function', name: 'run', inputs: [{ type: 'uint256' }], outputs: [] }], functionName: 'run', args: [1n] });
  assert.equal(d, RUN1);
});
