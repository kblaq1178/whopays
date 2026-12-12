// Thin JSON-RPC layer on viem's http transport. Raw `request` is used for every call that carries
// Pharos-only fields (payer, payerData) because viem's formatters drop them.
import { createPublicClient, decodeFunctionResult, encodeFunctionData, http, numberToHex } from 'viem';
import { ATLANTIC, CONTRACTS } from './constants.js';
import { pharosAtlantic } from './chain.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const envInt = (name, d) => (/^\d+$/.test(String(process.env[name] ?? '').trim()) ? Number(process.env[name]) : d);

/**
 * Creates the read client WhoPays uses. Never holds keys.
 * @param {{ rpcUrl?: string, minIntervalMs?: number, contracts?: object }} [opts]
 */
export function createWhoPaysClient(opts = {}) {
  const rpcUrl = (opts.rpcUrl || process.env.PHAROS_RPC_URL || ATLANTIC.defaultRpcUrl).trim();
  const isPublicRpc = rpcUrl.includes('atlantic.dplabs-internal.com');
  // Public RPC allows 500 requests / 5 min. Space calls out a little to stay well under it.
  const minIntervalMs = opts.minIntervalMs ?? (isPublicRpc ? 200 : 0);
  const publicClient = createPublicClient({
    chain: pharosAtlantic,
    transport: http(rpcUrl, { retryCount: opts.retryCount ?? envInt('WHOPAYS_RPC_RETRY_COUNT', 4), retryDelay: 800, timeout: opts.timeoutMs ?? envInt('WHOPAYS_RPC_TIMEOUT_MS', 20_000) }),
  });

  let last = 0;
  let queue = Promise.resolve();
  let calls = 0;
  const request = (method, params = []) => {
    const run = async () => {
      const wait = last + minIntervalMs - Date.now();
      if (wait > 0) await sleep(wait);
      last = Date.now();
      calls += 1;
      return publicClient.request({ method, params });
    };
    const p = queue.then(run, run);
    queue = p.catch(() => {});
    return p;
  };

  let chainChecked = null;
  const assertChain = async () => {
    chainChecked ??= request('eth_chainId').then((id) => {
      if (BigInt(id) !== BigInt(ATLANTIC.chainId)) {
        throw new Error(`RPC is on chain ${BigInt(id)}, expected Pharos Atlantic ${ATLANTIC.chainId}.`);
      }
      return true;
    });
    return chainChecked;
  };

  /** eth_call + ABI decode. `block` may be a number/bigint or a tag. */
  const readContract = async ({ address, abi, functionName, args = [], from, block = 'latest' }) => {
    const data = encodeFunctionData({ abi, functionName, args });
    const call = { to: address, data };
    if (from) call.from = from;
    const raw = await request('eth_call', [call, toBlockTag(block)]);
    return decodeFunctionResult({ abi, functionName, data: raw });
  };

  return {
    rpcUrl,
    isPublicRpc,
    publicClient,
    request,
    assertChain,
    readContract,
    contracts: { ...CONTRACTS, ...(opts.contracts || {}) },
    explorerTx: (hash) => `${ATLANTIC.explorerUrl}/tx/${hash}`,
    callCount: () => calls,
  };
}

export function toBlockTag(block) {
  if (block === undefined || block === null) return 'latest';
  if (typeof block === 'string') return block.startsWith('0x') || ['latest', 'pending', 'earliest', 'safe', 'finalized'].includes(block) ? block : numberToHex(BigInt(block));
  return numberToHex(BigInt(block));
}

/** Pulls a revert data hex out of a viem/RPC error, if present. */
export function revertDataOf(err) {
  let e = err;
  for (let i = 0; i < 6 && e; i++) {
    const d = e.data ?? e.cause?.data;
    if (typeof d === 'string' && d.startsWith('0x')) return d;
    if (d && typeof d.data === 'string' && d.data.startsWith('0x')) return d.data;
    e = e.cause;
  }
  const m = String(err?.details || err?.message || '').match(/0x[0-9a-fA-F]{8,}/);
  return m ? m[0] : null;
}

/** Short, secret-safe error text. Long hex runs are cut so nothing key-sized can leak. */
export function errorText(err) {
  const raw = String(err?.details || err?.shortMessage || err?.message || err);
  return raw.replace(/0x[0-9a-fA-F]{64,}/g, (m) => `${m.slice(0, 10)}…`).slice(0, 300);
}
