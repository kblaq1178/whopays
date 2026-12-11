import './_offline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fromRlp, keccak256 } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { decodeSponsored, rlpUint, serializeSponsored, signSponsored, sponsoredSigningHash } from '../src/encode.js';

const { vectors } = JSON.parse(readFileSync(new URL('./fixtures/vectors.json', import.meta.url)));
const fieldsOf = (v) => ({ ...v.fields, chainId: BigInt(v.fields.chainId), nonce: BigInt(v.fields.nonce), maxPriorityFeePerGas: BigInt(v.fields.maxPriorityFeePerGas), maxFeePerGas: BigInt(v.fields.maxFeePerGas), gasLimit: BigInt(v.fields.gasLimit), value: BigInt(v.fields.value) });

test('rlpUint is canonical (0 -> 0x, no leading zeros)', () => {
  assert.equal(rlpUint(0), '0x');
  assert.equal(rlpUint(1), '0x01');
  assert.equal(rlpUint(256n), '0x0100');
  assert.throws(() => rlpUint(-1));
});

test(`signing digest matches the official kit encoder on ${vectors.length} vectors`, () => {
  for (const v of vectors) assert.equal(sponsoredSigningHash(fieldsOf(v)), v.digest, v.note);
});

test('decode recovers the kit-signed sender, hash and 14 fields', async () => {
  for (const v of vectors) {
    const d = await decodeSponsored(v.raw);
    assert.equal(d.sender, v.sender, v.note);
    assert.equal(d.hash, v.hash);
    assert.equal(d.payer.toLowerCase(), v.fields.payer.toLowerCase());
    assert.equal(d.upfrontReserveWei, BigInt(v.fields.gasLimit) * BigInt(v.fields.maxFeePerGas));
    assert.equal(fromRlp(`0x${v.raw.slice(4)}`, 'hex').length, 14);
  }
});

test('re-serialising with the same signature is byte-identical to the kit (incl. r/s leading-zero cases)', async () => {
  const special = vectors.filter((v) => v.note.includes('leading zero'));
  assert.ok(special.length >= 2, 'vectors include r and s leading-zero cases');
  for (const v of vectors) {
    const d = await decodeSponsored(v.raw);
    const raw = serializeSponsored(fieldsOf(v), { r: d.r, s: d.s, yParity: d.yParity });
    assert.equal(raw, v.raw, v.note);
  }
});

test('fresh-key round trip: sign locally, decode, recover the same sender', async () => {
  for (let i = 0; i < 20; i++) {
    const account = privateKeyToAccount(generatePrivateKey());
    const tx = { chainId: 688689, nonce: i, maxPriorityFeePerGas: 0n, maxFeePerGas: 1_200_000_000n, gas: 53_477n, to: '0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983', value: 0n, data: '0xa444f5e90000000000000000000000000000000000000000000000000000000000000001', payer: '0xfa219F1493D5ee63cEbC266327E40F0A299D431B', payerData: '0x' };
    const s = await signSponsored(account, tx);
    assert.ok(s.raw.startsWith('0x53'));
    assert.equal(s.hash, keccak256(s.raw));
    const d = await decodeSponsored(s.raw);
    assert.equal(d.sender, account.address);
    assert.equal(d.gas, 53_477n);
  }
});

test('transactions without a payer fall through to the normal viem serializer', () => {
  const raw = serializeSponsored({ type: 'eip1559', chainId: 688689, nonce: 1, gas: 21000n, maxFeePerGas: 1n, maxPriorityFeePerGas: 0n, to: '0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983', value: 0n });
  assert.ok(raw.startsWith('0x02'));
});

test('rejects a zero-address payer and a missing gas limit', () => {
  assert.throws(() => sponsoredSigningHash({ chainId: 1, nonce: 0, maxFeePerGas: 1n, gas: 1n, to: null, payer: '0x0000000000000000000000000000000000000000' }), /zero address/);
  assert.throws(() => sponsoredSigningHash({ chainId: 1, nonce: 0, maxFeePerGas: 1n, to: null, payer: '0xfa219F1493D5ee63cEbC266327E40F0A299D431B' }), /gas/);
});
