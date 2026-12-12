// An in-memory simulation of the Atlantic pieces WhoPays touches (ChallengeSponsor, ReferenceApp,
// SponsorRegistry, balances, blocks, receipts). Used by `npm run app -- --mock`, the agent's
// `--mock` mode and the offline tests. It never touches the network and uses no real keys.
// Numbers are taken from real Atlantic reads (base fee 1 gwei, eth_gasPrice 10 gwei,
// run(1) sponsored estimate 44,564 gas, approved run(1) used 34,266 gas, decline 29,108 gas).
import { decodeFunctionData, encodeAbiParameters, getAddress, keccak256, pad, parseTransaction, recoverTransactionAddress, toHex } from 'viem';
import { challengeAbi, CHALLENGE_DECISIONS, CONTRACTS, registryAbi, sponsorAbi, TOPICS } from './constants.js';
import { decodeSponsored } from './encode.js';

const GWEI = 1_000_000_000n;
const hex = (n) => toHex(BigInt(n));
const low = (a) => String(a).toLowerCase();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {{ accounts: Record<string,{ balanceWei: bigint, budgetWei: bigint, granted: boolean, nonce?: number }>, latencyMs?: number }} opts
 */
export function createMockClient({ accounts = {}, latencyMs = 0, startBlock = 34_431_900n } = {}) {
  const CS = low(CONTRACTS.challengeSponsor);
  const APP = low(CONTRACTS.referenceApp);
  let block = startBlock;
  // state history: block -> snapshot
  const snap = () => ({
    balances: new Map(Object.entries(state.balances)),
    budgets: new Map(Object.entries(state.budgets)),
    locked: state.locked,
  });
  const state = { balances: {}, budgets: {}, granted: {}, nonces: {}, locked: 410n * 10n ** 18n, maxGasPrice: 20n * GWEI, withdrawal: 0n, paused: false };
  for (const [addr, a] of Object.entries(accounts)) {
    const k = low(addr);
    state.balances[k] = a.balanceWei;
    state.budgets[k] = a.budgetWei;
    state.granted[k] = a.granted;
    state.nonces[k] = BigInt(a.nonce ?? 3);
  }
  const history = new Map([[block, snap()]]);
  const blocksTxs = new Map(); // block -> [tx]
  const txs = new Map(); // hash -> { tx, receipt }
  const sent = [];

  const at = (tag) => {
    if (tag === undefined || tag === 'latest' || tag === 'pending') return snap();
    const n = BigInt(tag);
    if (n >= block) return snap(); // the head block reflects the live state (lets tests change it in place)
    let best = null;
    for (const [b, s] of history) if (b <= n && (best === null || b > best)) best = b;
    return history.get(best ?? startBlock);
  };

  function evaluate(ctx) {
    const sender = low(ctx.sender);
    const available = state.budgets[sender] ?? 0n;
    if (BigInt(ctx.chainId) !== 688689n) return [2, 0n, available];
    if (ctx.calls.length !== 1) return [4, 0n, available];
    const c = ctx.calls[0];
    if (low(c.to) !== APP) return [5, 0n, available];
    if (BigInt(c.value) !== 0n) return [6, 0n, available];
    if (!String(c.data).toLowerCase().startsWith('0xa444f5e9')) return [7, 0n, available];
    if (BigInt(ctx.gasLimit) > 300000n) return [8, 0n, available];
    const reserve = BigInt(ctx.gasLimit) * BigInt(ctx.maxFeePerGas);
    if (available === 0n || available < reserve) return [9, reserve, available];
    return [0, reserve, available];
  }
  const runInput = (data) => (String(data).toLowerCase().startsWith('0xa444f5e9') ? BigInt(`0x${data.slice(10) || '0'}`) : null);
  // ReferenceApp.run is non-payable, so a call that carries value reverts too.
  const reverts = (to, data, value = 0) => low(to) === APP && (runInput(data) === 0n || BigInt(value ?? 0) !== 0n);
  const revertErr = () => Object.assign(new Error('execution reverted'), { data: '0xaf458c07', details: 'execution reverted' });

  function mine(entry) {
    block += 1n;
    history.set(block, snap());
    blocksTxs.set(block, [entry.tx]);
    entry.receipt.blockNumber = hex(block);
    entry.tx.blockNumber = hex(block);
    txs.set(entry.tx.hash, entry);
  }

  async function sendRaw(raw) {
    sent.push(raw);
    const hash = keccak256(raw);
    if (raw.toLowerCase().startsWith('0x53')) {
      const d = await decodeSponsored(raw);
      const sender = low(d.sender);
      if ((state.nonces[sender] ?? 0n) === 0n && (state.balances[sender] ?? 0n) === 0n) throw new Error('account not found (not activated)');
      state.nonces[sender] = (state.nonces[sender] ?? 0n) + 1n;
      const isCS = low(d.payer) === CS;
      const [decision, reserve] = isCS ? evaluate({ chainId: d.chainId, sender: d.sender, gasLimit: d.gas, maxFeePerGas: d.maxFeePerGas, calls: [{ to: d.to, value: d.value, data: d.data }] }) : [9, 0n];
      const effective = d.maxFeePerGas < GWEI ? d.maxFeePerGas : GWEI;
      const logs = [];
      let status = 1;
      let gasUsed;
      if (decision === 0) {
        state.budgets[sender] -= reserve;
        logs.push({ address: getAddress(d.payer), topics: [TOPICS.challengeQuotaReserved, pad(d.sender), pad(hex(d.nonce))], data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [reserve, state.budgets[sender]]) });
        const fail = reverts(d.to, d.data);
        gasUsed = fail ? 34233n : 34266n;
        status = fail ? 0 : 1;
        state.locked -= gasUsed * effective;
        state.balances[sender] -= d.value * (fail ? 0n : 1n);
      } else {
        gasUsed = 29108n;
        status = 0;
        state.balances[sender] -= gasUsed * effective;
      }
      mine({
        tx: { hash, type: '0x53', from: getAddress(d.sender), to: d.to, nonce: hex(d.nonce), gas: hex(d.gas), maxFeePerGas: hex(d.maxFeePerGas), value: hex(d.value), input: d.data, payer: getAddress(d.payer) },
        receipt: { transactionHash: hash, type: '0x53', status: hex(status), gasUsed: hex(gasUsed), effectiveGasPrice: hex(effective), from: getAddress(d.sender), to: d.to, transactionIndex: '0x0', logs, payer: getAddress(d.payer) },
      });
      return hash;
    }
    const t = parseTransaction(raw);
    const from = await recoverTransactionAddress({ serializedTransaction: raw });
    const sender = low(from);
    state.nonces[sender] = (state.nonces[sender] ?? 0n) + 1n;
    const effective = t.maxFeePerGas < GWEI ? t.maxFeePerGas : GWEI;
    const fail = reverts(t.to, t.data);
    const gasUsed = fail ? 22000n : 29938n;
    state.balances[sender] -= gasUsed * effective + (fail ? 0n : (t.value ?? 0n));
    mine({
      tx: { hash, type: '0x2', from, to: t.to, nonce: hex(t.nonce), gas: hex(t.gas), maxFeePerGas: hex(t.maxFeePerGas), value: hex(t.value ?? 0n), input: t.data ?? '0x' },
      receipt: { transactionHash: hash, type: '0x2', status: fail ? '0x0' : '0x1', gasUsed: hex(gasUsed), effectiveGasPrice: hex(effective), from, to: t.to, transactionIndex: '0x0', logs: [] },
    });
    return hash;
  }

  let calls = 0;
  const request = async (method, params = []) => {
    calls += 1;
    if (latencyMs) await sleep(latencyMs);
    switch (method) {
      case 'eth_chainId': return hex(688689);
      case 'eth_blockNumber': return hex(block);
      case 'eth_gasPrice': return hex(10n * GWEI);
      case 'eth_getTransactionCount': return hex(state.nonces[low(params[0])] ?? 0n);
      case 'eth_getBalance': return hex(at(params[1]).balances.get(low(params[0])) ?? 0n);
      case 'eth_getBlockByNumber': {
        const n = params[0] === 'latest' ? block : BigInt(params[0]);
        return { number: hex(n), timestamp: hex(1_765_000_000n + (n - startBlock)), baseFeePerGas: hex(GWEI), transactions: params[1] ? blocksTxs.get(n) ?? [] : (blocksTxs.get(n) ?? []).map((t) => t.hash) };
      }
      case 'eth_call': {
        const c = params[0];
        if (reverts(c.to, c.data, c.value)) throw revertErr();
        if (low(c.to) === CS) return encodeAbiParameters([{ type: 'bool' }], [false]); // direct willPay from a stranger: false
        return '0x';
      }
      case 'eth_estimateGas': {
        const c = params[0];
        if (reverts(c.to, c.data, c.value)) throw revertErr();
        if (c.payer) {
          if (low(c.payer) !== CS) throw new Error('execution reverted');
          const [d] = evaluate({ chainId: 688689n, sender: c.from, gasLimit: BigInt(c.gas ?? 300000), maxFeePerGas: BigInt(c.maxFeePerGas ?? GWEI), calls: [{ to: c.to, value: BigInt(c.value ?? 0), data: c.data }] });
          if (d !== 0 && d !== 9) throw new Error('execution reverted');
          if ((state.budgets[low(c.from)] ?? 0n) === 0n) throw new Error('execution reverted');
          return hex(44564);
        }
        return hex(29022);
      }
      case 'eth_sendRawTransaction': return sendRaw(params[0]);
      case 'eth_getTransactionReceipt': return txs.get(params[0])?.receipt ?? null;
      case 'eth_getTransactionByHash': return txs.get(params[0])?.tx ?? null;
      default: throw new Error(`mock: unsupported ${method}`);
    }
  };

  const readContract = async ({ address, functionName, args = [], block: tag, from }) => {
    calls += 1;
    if (latencyMs) await sleep(latencyMs / 2);
    const a = low(address);
    if (a === low(CONTRACTS.sponsorRegistry)) {
      if (functionName === 'lockedBalanceOf') return low(args[0]) === CS ? at(tag).locked : 0n;
      if (functionName === 'maxGasPriceOf') return low(args[0]) === CS ? state.maxGasPrice : 0n;
      if (functionName === 'withdrawalOf') return low(args[0]) === CS && state.withdrawal > 0n ? [state.withdrawal, block + 256n] : [0n, 0n];
    }
    if (a === CS) {
      switch (functionName) {
        case 'maxGasLimitPerTx': return 300000n;
        case 'granted': return Boolean(state.granted[low(args[0])]);
        case 'remainingBudgetWei': return at(tag).budgets.get(low(args[0])) ?? 0n;
        case 'checkPayment': return evaluate(args[0]);
        case 'allowedTarget': return getAddress(CONTRACTS.referenceApp);
        case 'allowedSelector': return '0xa444f5e9';
        case 'paused': return state.paused;
        case 'willPay': return (!from || low(from) === low(args[0].sender)) && evaluate(args[0])[0] === 0; // ctx.sender must be msg.sender
        default: break;
      }
    }
    throw new Error(`mock: unsupported read ${functionName} on ${address}`);
  };

  return {
    mock: true,
    rpcUrl: 'mock://atlantic',
    isPublicRpc: false,
    request,
    readContract,
    assertChain: async () => true,
    contracts: { ...CONTRACTS },
    explorerTx: (h) => `https://atlantic.pharosscan.xyz/tx/${h}`,
    callCount: () => calls,
    sent,
    state,
    _abis: { challengeAbi, registryAbi, sponsorAbi, CHALLENGE_DECISIONS, decodeFunctionData },
  };
}
