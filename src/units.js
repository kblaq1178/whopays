import { formatEther, formatGwei } from 'viem';

export const pros = (wei) => (wei === null || wei === undefined ? 'unknown' : `${trim(formatEther(BigInt(wei)))} PROS`);
export const gwei = (wei) => (wei === null || wei === undefined ? 'unknown' : `${trim(formatGwei(BigInt(wei)))} gwei`);
export const short = (addr) => (addr ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : 'none');
export const ceilDiv = (a, b) => (a + b - 1n) / b;
export const pct = (part, whole) => (whole > 0n ? Number((part * 10000n) / whole) / 100 : 0);
function trim(s) {
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}

/** JSON.stringify that turns bigint into strings. */
export const toJson = (obj, space = 2) =>
  JSON.stringify(obj, (_, v) => (typeof v === 'bigint' ? v.toString() : v), space);
