import './_offline.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { createMockClient } from '../src/mock.js';
import { runAgent, AGENT_LIVE_HARD_CAP } from '../src/agent.js';

const P = 10n ** 18n;
function world(budgetWei, granted = true) {
  const account = privateKeyToAccount(generatePrivateKey());
  const client = createMockClient({ accounts: { [account.address]: { balanceWei: P / 100n, budgetWei, granted, nonce: 1 } } });
  return { client, account, address: account.address };
}
const kinds = (r) => r.events.map((e) => e.kind);

test('agent: trims a padded gas limit, then stops at its own allowance (dry run sends nothing)', async () => {
  const w = world(P / 50n);
  const r = await runAgent({ ...w, calls: 5 });
  assert.ok(r.events.some((e) => e.decision === 'trim'), 'expected a trim decision');
  assert.equal(r.done, 3);
  assert.match(r.stopReason, /allowance/);
  assert.equal(w.client.sent.length, 0);
  assert.deepEqual(kinds(r).slice(-2), ['stop', 'done']);
});

test('agent: stops before the sponsor budget runs out', async () => {
  const w = world(150_000_000_000_000n); // ~2.3 reserves of 0.0000641724
  const r = await runAgent({ ...w, calls: 5, allowanceWei: P });
  assert.match(r.stopReason, /nearly gone/);
  assert.ok(r.done >= 1 && r.done < 5);
});

test(`agent: live mode is hard-capped at ${AGENT_LIVE_HARD_CAP} sponsored sends and proves each one`, async () => {
  const w = world(P / 50n);
  const r = await runAgent({ ...w, calls: 6, live: true, maxLiveSends: 99, allowanceWei: P });
  assert.equal(r.model.liveSends, AGENT_LIVE_HARD_CAP);
  assert.equal(w.client.sent.length, AGENT_LIVE_HARD_CAP);
  assert.match(r.stopReason, /live limit/);
  assert.equal(r.events.filter((e) => e.kind === 'proof' && e.whoPaid === 'sponsor').length, AGENT_LIVE_HARD_CAP);
  assert.equal(r.model.senderPaidWei, 0n);
});

test('agent: a decline without self-pay stops and sends nothing', async () => {
  const w = world(0n, false);
  const r = await runAgent({ ...w, calls: 3, live: true });
  assert.equal(r.done, 0);
  assert.match(r.stopReason, /declined/);
  assert.equal(w.client.sent.length, 0);
});

test('agent: with self-pay allowed it pays itself and proves it', async () => {
  const w = world(0n, false);
  const r = await runAgent({ ...w, calls: 2, live: true, allowSelfPay: true, allowanceWei: P / 100n });
  assert.equal(r.done, 2);
  assert.ok(r.model.senderPaidWei > 0n);
  assert.ok(r.events.some((e) => e.kind === 'proof' && e.whoPaid === 'sender'));
});

test('agent: live mode without an account refuses to start', async () => {
  const w = world(P / 50n);
  await assert.rejects(runAgent({ client: w.client, address: w.address, live: true }), /account/);
});
