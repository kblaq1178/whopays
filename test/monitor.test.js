import './_offline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assessPool, monitorSponsor, renderMonitor, waterLevelWei, MONITOR_STATUS, MONITOR_EXIT } from '../src/monitor.js';
import { decideVerdict, sizeGas, VERDICT } from '../src/verdict.js';
import { preflight } from '../src/preflight.js';
import { createMockWorld } from '../src/mockSetup.js';
import { CONTRACTS } from '../src/constants.js';

const GWEI = 1_000_000_000n;
const PROS = 10n ** 18n;

test('waterLevelWei: 20 billion gas × cap (kit: ~200 PROS at 10 gwei, ~400 PROS at 20 gwei)', () => {
  assert.equal(waterLevelWei(10n * GWEI), 200n * PROS);
  assert.equal(waterLevelWei(20n * GWEI), 400n * PROS);
  assert.equal(waterLevelWei(20n * GWEI, 10_000_000_000n), 200n * PROS);
});

test('assessPool: OK, WARN on a thin margin, BLOCKED below the water level, on exit or with nothing locked', () => {
  const ok = assessPool({ lockedWei: 500n * PROS, maxGasPriceWei: 20n * GWEI, pendingExitWei: 0n });
  assert.equal(ok.status, MONITOR_STATUS.OK);
  assert.equal(ok.exitCode, 0);
  assert.equal(ok.marginWei, 100n * PROS);
  assert.equal(ok.marginBps, 2500n);

  const thin = assessPool({ lockedWei: 409_994_382_192_000_000_000n, maxGasPriceWei: 20n * GWEI, pendingExitWei: 0n });
  assert.equal(thin.status, MONITOR_STATUS.WARN);
  assert.equal(thin.exitCode, MONITOR_EXIT.WARN);
  assert.equal(thin.marginBps, 249n);
  assert.match(thin.warnings[0], /Thin margin/);
  assert.equal(assessPool({ lockedWei: 409n * PROS, maxGasPriceWei: 20n * GWEI, warnMarginBps: 100n }).status, MONITOR_STATUS.OK);

  const below = assessPool({ lockedWei: 399n * PROS, maxGasPriceWei: 20n * GWEI, pendingExitWei: 0n });
  assert.equal(below.status, MONITOR_STATUS.BLOCKED);
  assert.equal(below.exitCode, MONITOR_EXIT.BLOCKED);
  assert.match(below.reasons[0], /TX_SPONSOR_BELOW_WATER_LEVEL/);

  const exiting = assessPool({ lockedWei: 500n * PROS, maxGasPriceWei: 20n * GWEI, pendingExitWei: 1n });
  assert.equal(exiting.status, MONITOR_STATUS.BLOCKED);
  assert.match(exiting.reasons[0], /TX_SPONSOR_WITHDRAW_PENDING/);

  assert.equal(assessPool({ lockedWei: 0n, maxGasPriceWei: 20n * GWEI }).status, MONITOR_STATUS.BLOCKED);
  assert.equal(assessPool({ lockedWei: 500n * PROS, maxGasPriceWei: 20n * GWEI, accounts: [{ label: 'A', status: 'LOW', runwaySends: 3n }] }).status, MONITOR_STATUS.WARN);
});

test('monitorSponsor on the mock chain: locked vs water level, budgets with runway, C not granted', async () => {
  const { client, accounts } = createMockWorld({ latencyMs: 0 });
  const m = await monitorSponsor(client, { accounts: ['A', 'B', 'C'].map((s) => ({ label: s, address: accounts[s].address })), lookbackBlocks: 0n });
  assert.equal(m.sponsor, CONTRACTS.challengeSponsor);
  assert.equal(m.lockedWei, 410n * PROS);
  assert.equal(m.waterLevelWei, 400n * PROS);
  assert.equal(m.status, MONITOR_STATUS.WARN); // 2.5% margin < 5%
  assert.equal(m.referenceSend.reserveWei, 53477n * 1_200_000_000n);
  const [a, b, c] = m.accounts;
  assert.equal(a.runwaySends, 19_935_827_600_000_000n / (53477n * 1_200_000_000n));
  assert.equal(b.status, 'OK');
  assert.equal(c.status, 'NOT_GRANTED');
  assert.match(renderMonitor(m), /SPONSOR POOL: WARN/);
  assert.match(renderMonitor(m), /Water level: +400 PROS/);
});

test('monitorSponsor: exiting sponsor and a pool below the water level are BLOCKED; a paused sponsor is WARN', async () => {
  const w1 = createMockWorld({ latencyMs: 0 });
  w1.client.state.withdrawal = 5n * PROS;
  assert.equal((await monitorSponsor(w1.client, { lookbackBlocks: 0n })).status, MONITOR_STATUS.BLOCKED);
  const w2 = createMockWorld({ latencyMs: 0 });
  w2.client.state.locked = 399n * PROS;
  const m2 = await monitorSponsor(w2.client, { lookbackBlocks: 0n });
  assert.equal(m2.status, MONITOR_STATUS.BLOCKED);
  assert.equal(m2.exitCode, 3);
  const w3 = createMockWorld({ latencyMs: 0 });
  w3.client.state.locked = 1000n * PROS;
  w3.client.state.paused = true;
  assert.equal((await monitorSponsor(w3.client, { lookbackBlocks: 0n })).status, MONITOR_STATUS.WARN);
});

test('preflight: BLOCKED below the water level (not only at zero), with a near-floor warning when sponsored', async () => {
  const { client, accounts } = createMockWorld({ latencyMs: 0 });
  const req = { from: accounts.A.address, to: CONTRACTS.referenceApp, data: '0xa444f5e9' + '1'.padStart(64, '0'), payer: CONTRACTS.challengeSponsor };
  const near = await preflight(client, req);
  assert.equal(near.verdict, VERDICT.SPONSORED);
  assert.ok(near.warnings.some((w) => w.code === 'POOL_NEAR_WATER_LEVEL'));
  client.state.locked = 399n * PROS;
  const v = await preflight(client, req);
  assert.equal(v.verdict, VERDICT.BLOCKED);
  assert.match(v.reasons.join(' '), /below its water level/);
  client.state.locked = 1000n * PROS;
  const fine = await preflight(client, req);
  assert.equal(fine.verdict, VERDICT.SPONSORED);
  assert.ok(!fine.warnings.some((w) => w.code === 'POOL_NEAR_WATER_LEVEL'));
});

test('decideVerdict: registry facts without a water level keep the old zero-only behaviour', () => {
  const gas = sizeGas({ estimatedSponsored: 44564n, estimatedPlain: 29022n, sponsorCap: 300000n });
  const facts = (registry) => ({
    sender: '0x28a1dEb4596ad7c1de1f8b8a7CC5b8c175Cf4BF8', payer: CONTRACTS.challengeSponsor, gas,
    fees: { baseFeeWei: GWEI, networkGasPriceWei: 10n * GWEI, maxFeePerGas: 1_200_000_000n, maxPriorityFeePerGas: 0n },
    target: { ok: true }, policy: { decision: 'Approved', approved: true, remainingWei: PROS / 50n }, willPayDryRun: { approved: true },
    registry, senderState: { latestNonce: 3n, pendingNonce: 3n, balanceWei: PROS / 50n }, options: {},
  });
  assert.equal(decideVerdict(facts({ lockedWei: 1n * PROS, maxGasPriceWei: 20n * GWEI, pendingExitWei: 0n })).verdict, VERDICT.SPONSORED);
  assert.equal(decideVerdict(facts({ lockedWei: 1n * PROS, maxGasPriceWei: 20n * GWEI, pendingExitWei: 0n, waterLevelWei: 400n * PROS })).verdict, VERDICT.BLOCKED);
});
