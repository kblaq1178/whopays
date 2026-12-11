// End-to-end against the in-memory chain: real preflight → send → prove code, throwaway keys, no network.
import './_offline.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockWorld } from '../src/mockSetup.js';
import { preflight, send, CONTRACTS, VERDICT, OUTCOME, SEND_STATUS } from '../src/index.js';

const RUN = (n) => `0xa444f5e9${BigInt(n).toString(16).padStart(64, '0')}`;
const req = (n = 1) => ({ to: CONTRACTS.referenceApp, payer: CONTRACTS.challengeSponsor, data: RUN(n) });

test('mock: granted account, right-sized run(1) is SPONSORED and proves SPONSORED_SUCCESS', async () => {
  const { client, accounts } = createMockWorld({ latencyMs: 0 });
  const pf = await preflight(client, { ...req(), from: accounts.A.address });
  assert.equal(pf.verdict, VERDICT.SPONSORED);
  const r = await send(client, accounts.A.account, req());
  assert.equal(r.status, SEND_STATUS.SENT);
  assert.equal(r.proof.outcome, OUTCOME.SPONSORED_SUCCESS);
  assert.equal(r.proof.whoPaid, 'sponsor');
  assert.equal(r.proof.confidence, 'proven');
  assert.ok(r.proof.paddingWastePct > 0 && r.proof.paddingWastePct < 60);
});

test('mock: ungranted account is DECLINED and a normal send refuses to fire', async () => {
  const { client, accounts } = createMockWorld({ latencyMs: 0 });
  const pf = await preflight(client, { ...req(), from: accounts.C.address });
  assert.equal(pf.verdict, VERDICT.DECLINED);
  const r = await send(client, accounts.C.account, req());
  assert.notEqual(r.status, SEND_STATUS.SENT);
  assert.equal(client.sent.length, 0);
});

test('mock: forced decline proves DECLINED_SENDER_PAID; self-pay proves SELF_PAID_SUCCESS', async () => {
  const { client, accounts } = createMockWorld({ latencyMs: 0 });
  const f = await send(client, accounts.C.account, { ...req(), force: true });
  assert.equal(f.proof.outcome, OUTCOME.DECLINED_SENDER_PAID);
  assert.equal(f.proof.whoPaid, 'sender');
  const s = await send(client, accounts.C.account, { ...req(), selfPay: true });
  assert.equal(s.proof.outcome, OUTCOME.SELF_PAID_SUCCESS);
});

test('mock: run(0) is WILL_FAIL before signing', async () => {
  const { client, accounts } = createMockWorld({ latencyMs: 0 });
  const pf = await preflight(client, { ...req(0), from: accounts.A.address });
  assert.equal(pf.verdict, VERDICT.WILL_FAIL);
});
