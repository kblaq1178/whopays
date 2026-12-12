import './_offline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { friendlyError, isTxHash, EXIT } from '../src/cliErrors.js';

// Child processes get no network: RPC-failure cases point at a local port that refuses connections.
const env = { ...process.env, PHAROS_RPC_URL: 'http://127.0.0.1:9', WHOPAYS_RPC_RETRY_COUNT: '0', WHOPAYS_RPC_TIMEOUT_MS: '3000' };
const cli = (...args) => spawnSync(process.execPath, ['bin/whopays.mjs', ...args], { env, encoding: 'utf8' });
const noStack = (s) => !/\n\s+at .+:\d+:\d+/.test(s) && !/node:internal/.test(s);

test('CLI: --help and no arguments print usage and exit 0', () => {
  for (const args of [['--help'], ['help'], ['-h'], []]) {
    const r = cli(...args);
    assert.equal(r.status, 0, args.join(' '));
    assert.match(r.stdout, /Usage:/);
    assert.match(r.stdout, /monitor/);
  }
});

test('CLI: a bad address is one clear line, exit 1, no stack trace', () => {
  for (const args of [['preflight', '0x123'], ['monitor', 'nothex'], ['monitor', '--a', '0xabc'], ['preflight', '0x28a1dEb4596ad7c1de1f8b8a7CC5b8c175Cf4BF8', '--payer', 'bob']]) {
    const r = cli(...args);
    assert.equal(r.status, EXIT.USAGE, args.join(' '));
    assert.match(r.stderr, /^whopays: Invalid .*address/);
    assert.equal(r.stderr.trim().split('\n').length, 1);
    assert.ok(noStack(r.stderr));
  }
});

test('CLI: a bad tx hash is one clear line, exit 1; an unknown command too', () => {
  const r = cli('prove', '0x1234');
  assert.equal(r.status, EXIT.USAGE);
  assert.match(r.stderr, /Invalid transaction hash/);
  assert.ok(noStack(r.stderr));
  const u = cli('frobnicate');
  assert.equal(u.status, EXIT.USAGE);
  assert.match(u.stderr, /Unknown command/);
  const m = cli('prove');
  assert.equal(m.status, EXIT.USAGE);
});

test('CLI: an unreachable RPC is one clear line, exit 4, no stack trace and no custom RPC URL', () => {
  const hash = '0x' + 'ab'.repeat(32);
  for (const args of [['prove', hash], ['preflight', '0x28a1dEb4596ad7c1de1f8b8a7CC5b8c175Cf4BF8'], ['monitor']]) {
    const r = cli(...args);
    assert.equal(r.status, EXIT.RPC, args.join(' ') + r.stderr);
    assert.match(r.stderr, /^whopays: Could not reach your custom RPC \(URL hidden\)/);
    assert.ok(!r.stderr.includes('127.0.0.1'), 'custom RPC URL leaked');
    assert.ok(noStack(r.stderr));
  }
});

test('CLI: --debug adds a stack trace but still hides the custom RPC URL', () => {
  const r = cli('prove', '0x' + 'ab'.repeat(32), '--debug');
  assert.equal(r.status, EXIT.RPC);
  assert.match(r.stderr, /\n\s+at /);
  assert.ok(!r.stderr.includes('127.0.0.1:9'));
});

test('CLI: monitor --mock reports the pool and exits 2 (WARN: 2.5% margin); --json is machine-readable', () => {
  const r = cli('monitor', '--mock');
  assert.equal(r.status, EXIT.WARN, r.stderr);
  assert.match(r.stdout, /SPONSOR POOL: WARN/);
  assert.match(r.stdout, /Water level: +400 PROS/);
  const j = cli('monitor', '--mock', '--json');
  assert.equal(j.status, EXIT.WARN);
  const m = JSON.parse(j.stdout);
  assert.equal(m.status, 'WARN');
  assert.equal(m.exitCode, 2);
  assert.equal(m.waterLevelWei, String(400n * 10n ** 18n));
  assert.equal(m.accounts.length, 3);
});

test('friendlyError maps viem errors to messages and exit codes', () => {
  const addr = Object.assign(new Error('Address "0x12" is invalid.'), { name: 'InvalidAddressError', shortMessage: 'Address "0x12" is invalid.' });
  assert.deepEqual(friendlyError(addr), { message: 'Invalid address "0x12": expected 0x followed by 40 hex characters.', exitCode: 1 });
  const http = Object.assign(new Error('HTTP request failed.'), { name: 'HttpRequestError', status: 503 });
  const f = friendlyError(http, { isPublicRpc: true });
  assert.equal(f.exitCode, 4);
  assert.match(f.message, /public RPC .*HTTP 503/);
  const chain = new Error('RPC is on chain 1, expected Pharos Atlantic 688689.');
  assert.match(friendlyError(chain).message, /^Wrong network/);
  assert.equal(isTxHash('0x' + 'a'.repeat(64)), true);
  assert.equal(isTxHash('0x' + 'a'.repeat(63)), false);
});
