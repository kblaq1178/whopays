// Pharos type 0x53 sponsored transaction codec on viem primitives.
// Mirrors the kit encoder (lib/sponsored_tx.js): 14 RLP fields, canonical minimal integers,
// r/s stripped of leading zero bytes, sender signs keccak256(0x53 || rlp(first 11 fields)).
import {
  concatHex,
  fromRlp,
  getAddress,
  hexToBigInt,
  keccak256,
  pad,
  recoverAddress,
  serializeTransaction,
  toRlp,
} from 'viem';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

/** Canonical minimal RLP integer: 0 -> '0x', no leading zero bytes. */
export function rlpUint(value) {
  const n = BigInt(value ?? 0);
  if (n < 0n) throw new Error(`Negative value cannot be RLP-encoded: ${value}`);
  if (n === 0n) return '0x';
  const hex = n.toString(16);
  return `0x${hex.length % 2 ? '0' : ''}${hex}`;
}

function rlpAddress(address) {
  if (!address) return '0x';
  return getAddress(address).toLowerCase();
}

function rlpAccessList(accessList = []) {
  return accessList.map(({ address, storageKeys }) => [
    rlpAddress(address),
    (storageKeys || []).map((k) => pad(k, { size: 32 })),
  ]);
}

/** Normalises the caller's fields. Accepts `gas` (viem style) or `gasLimit` (kit style). */
export function normalizeSponsoredFields(tx) {
  if (!tx.payer) throw new Error('A sponsored (0x53) transaction needs a payer address.');
  const payer = getAddress(tx.payer);
  if (payer === ZERO_ADDRESS) throw new Error('payer must not be the zero address');
  const gas = tx.gas ?? tx.gasLimit;
  if (gas === undefined || gas === null) throw new Error('gas (gasLimit) is required for a 0x53 transaction');
  return {
    chainId: BigInt(tx.chainId),
    nonce: BigInt(tx.nonce),
    maxPriorityFeePerGas: BigInt(tx.maxPriorityFeePerGas ?? 0n),
    maxFeePerGas: BigInt(tx.maxFeePerGas),
    gas: BigInt(gas),
    to: tx.to ? getAddress(tx.to) : null,
    value: BigInt(tx.value ?? 0n),
    data: tx.data ?? '0x',
    accessList: tx.accessList ?? [],
    payer,
    payerData: tx.payerData ?? '0x',
  };
}

function unsignedFieldList(f) {
  return [
    rlpUint(f.chainId),
    rlpUint(f.nonce),
    rlpUint(f.maxPriorityFeePerGas),
    rlpUint(f.maxFeePerGas),
    rlpUint(f.gas),
    rlpAddress(f.to),
    rlpUint(f.value),
    f.data,
    rlpAccessList(f.accessList),
    rlpAddress(f.payer),
    f.payerData,
  ];
}

/** keccak256(0x53 || rlp(first 11 fields)) — the digest the sender signs. */
export function sponsoredSigningHash(tx) {
  const f = normalizeSponsoredFields(tx);
  return keccak256(concatHex(['0x53', toRlp(unsignedFieldList(f))]));
}

/**
 * viem-compatible serializer. Without a signature it returns the signing preimage
 * (0x53 || rlp(11 fields)); with one it returns the full 14-field envelope.
 * Transactions without `payer` fall through to viem's normal serializer, so the same
 * function can back a viem chain definition.
 */
export function serializeSponsored(tx, signature) {
  if (!tx.payer) return serializeTransaction(tx, signature);
  const f = normalizeSponsoredFields(tx);
  const fields = unsignedFieldList(f);
  if (!signature) return concatHex(['0x53', toRlp(fields)]);
  const yParity =
    signature.yParity ?? (signature.v !== undefined ? (BigInt(signature.v) >= 27n ? Number(BigInt(signature.v) - 27n) : Number(signature.v)) : 0);
  return concatHex([
    '0x53',
    toRlp([...fields, rlpUint(yParity), rlpUint(hexToBigInt(signature.r)), rlpUint(hexToBigInt(signature.s))]),
  ]);
}

/** Signs a 0x53 transaction locally with a viem account. Nothing is broadcast here. */
export async function signSponsored(account, tx) {
  const raw = await account.signTransaction({ ...tx, type: 'eip1559' }, { serializer: serializeSponsored });
  return { raw, hash: keccak256(raw), sender: account.address };
}

const big = (h) => (h === '0x' ? 0n : hexToBigInt(h));

/** Decodes a signed 0x53 envelope and recovers the sender. */
export async function decodeSponsored(raw) {
  if (!raw || !raw.toLowerCase().startsWith('0x53')) throw new Error('Expected a 0x53-prefixed envelope');
  const fields = fromRlp(`0x${raw.slice(4)}`, 'hex');
  if (!Array.isArray(fields) || fields.length !== 14) {
    throw new Error(`Expected 14 RLP fields in 0x53 envelope, got ${fields?.length}`);
  }
  const digest = keccak256(concatHex(['0x53', toRlp(fields.slice(0, 11))]));
  const yParity = Number(big(fields[11]));
  const r = pad(fields[12] === '0x' ? '0x00' : fields[12], { size: 32 });
  const s = pad(fields[13] === '0x' ? '0x00' : fields[13], { size: 32 });
  const sender = await recoverAddress({ hash: digest, signature: { r, s, yParity } });
  const gas = big(fields[4]);
  const maxFeePerGas = big(fields[3]);
  return {
    type: '0x53',
    hash: keccak256(raw),
    chainId: big(fields[0]),
    nonce: big(fields[1]),
    maxPriorityFeePerGas: big(fields[2]),
    maxFeePerGas,
    gas,
    to: fields[5] === '0x' ? null : getAddress(fields[5]),
    value: big(fields[6]),
    data: fields[7],
    accessList: fields[8],
    payer: getAddress(fields[9]),
    payerData: fields[10],
    yParity,
    r: fields[12],
    s: fields[13],
    sender,
    upfrontReserveWei: gas * maxFeePerGas,
  };
}
