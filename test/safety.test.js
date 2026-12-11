import './_offline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { generatePrivateKey } from 'viem/accounts';
import { assertNoSecrets, loadAccount, safeWriteFile, SecretLeakError } from '../src/safety.js';
import { errorText } from '../src/rpc.js';

// Throwaway keys generated in memory for this test run only.
const KEY = generatePrivateKey();

test('refuses to print a configured private key (with or without 0x, any case)', () => {
  const env = { PRIVATE_KEY_A: KEY };
  assert.throws(() => assertNoSecrets(`oops ${KEY}`, 'print', env), SecretLeakError);
  assert.throws(() => assertNoSecrets(`oops ${KEY.slice(2)}`, 'print', env), SecretLeakError);
  assert.throws(() => assertNoSecrets(`oops ${KEY.toUpperCase()}`, 'print', env), SecretLeakError);
});

test('refuses key-looking assignments even if not configured', () => {
  assert.throws(() => assertNoSecrets(`PRIVATE_KEY_B=${generatePrivateKey()}`, 'print', {}), SecretLeakError);
});

test('allows normal output: tx hashes, addresses, numbers', () => {
  const env = { PRIVATE_KEY_A: KEY };
  assert.ok(assertNoSecrets('tx 0x037a27fb1322e98987038b65841f3d0fb72d1e30ca9584310e393f78e8508687 from 0x28a1dEb4596ad7c1de1f8b8a7CC5b8c175Cf4BF8', 'print', env));
});

test('a custom RPC URL (may hold an API key) is treated as secret', () => {
  const env = { PHAROS_RPC_URL: 'https://api.zan.top/node/v1/pharos/atlantic/abc123secret' };
  assert.throws(() => assertNoSecrets('using https://api.zan.top/node/v1/pharos/atlantic/abc123secret', 'print', env), SecretLeakError);
});

test('safeWriteFile refuses and writes nothing when output contains a key', () => {
  process.env.PRIVATE_KEY_TESTSLOT = KEY;
  const dir = mkdtempSync(path.join(tmpdir(), 'whopays-'));
  const file = path.join(dir, 'log.txt');
  try {
    assert.throws(() => safeWriteFile(file, `leak ${KEY}`), SecretLeakError);
    assert.equal(existsSync(file), false);
  } finally {
    delete process.env.PRIVATE_KEY_TESTSLOT;
  }
});

test('loadAccount never exposes the key: not in the returned object, not in errors', () => {
  process.env.PRIVATE_KEY_TESTSLOT = KEY;
  try {
    const acc = loadAccount('testslot');
    const dump = JSON.stringify(acc, (_, v) => (typeof v === 'bigint' ? v.toString() : typeof v === 'function' ? undefined : v));
    assert.ok(!dump.toLowerCase().includes(KEY.slice(2).toLowerCase()));
    assert.match(acc.address, /^0x[0-9a-fA-F]{40}$/);
  } finally {
    delete process.env.PRIVATE_KEY_TESTSLOT;
  }
  process.env.PRIVATE_KEY_TESTSLOT = `${KEY}zz`;
  try {
    assert.throws(() => loadAccount('testslot'), (e) => !e.message.includes(KEY.slice(2)) && /PRIVATE_KEY_TESTSLOT/.test(e.message));
  } finally {
    delete process.env.PRIVATE_KEY_TESTSLOT;
  }
});

test('RPC error text cuts long hex runs so key-sized data never leaks through errors', () => {
  const t = errorText(new Error(`bad ${KEY}`));
  assert.ok(!t.includes(KEY.slice(2)));
});
