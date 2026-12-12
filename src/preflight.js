// preflight(): gathers on-chain facts with read-only calls, then asks verdict.js what they mean.
// Nothing is signed or sent here.
import { getAddress, hexToBigInt } from 'viem';
import { ATLANTIC, challengeAbi, CHALLENGE_DECISIONS, registryAbi, sponsorAbi } from './constants.js';
import { errorText, revertDataOf } from './rpc.js';
import { decideVerdict, sizeFees, sizeGas } from './verdict.js';
import { resolveWaterLevelGas, waterLevelWei } from './monitor.js';

const capCache = new Map();
const same = (a, b) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());
const q = (n) => `0x${BigInt(n).toString(16)}`;

export function isChallengeSponsor(client, payer) {
  return same(payer, client.contracts.challengeSponsor);
}

/**
 * Before signing: will the sponsor pay, what will it cost, and is the gas limit wasting budget?
 * @param {object} client  from createWhoPaysClient()
 * @param {object} req     { from, to, data?, value?, payer?, payerData?, gas?, maxFeePerGas?, maxPriorityFeePerGas?, selfPay?, nonce? }
 *                          nonce: the nonce the caller intends to use. The higher of it and the RPC's
 *                          pending nonce is used, so back-to-back sends never collide even if the RPC lags.
 */
export async function preflight(client, req) {
  await client.assertChain();
  const sender = getAddress(req.from);
  const to = getAddress(req.to);
  const data = req.data ?? '0x';
  const value = BigInt(req.value ?? 0n);
  const payer = req.payer ? getAddress(req.payer) : null;
  const payerData = req.payerData ?? '0x';
  const challenge = payer ? isChallengeSponsor(client, payer) : false;

  const [latestNonceHex, pendingNonceHex, balanceHex, block, gasPriceHex] = await Promise.all([
    client.request('eth_getTransactionCount', [sender, 'latest']),
    client.request('eth_getTransactionCount', [sender, 'pending']),
    client.request('eth_getBalance', [sender, 'latest']),
    client.request('eth_getBlockByNumber', ['latest', false]),
    client.request('eth_gasPrice', []),
  ]);
  const senderState = {
    latestNonce: hexToBigInt(latestNonceHex),
    pendingNonce: hexToBigInt(pendingNonceHex),
    balanceWei: hexToBigInt(balanceHex),
  };
  const nonce = req.nonce !== undefined && req.nonce !== null && BigInt(req.nonce) > senderState.pendingNonce ? BigInt(req.nonce) : senderState.pendingNonce;
  const blockNumber = hexToBigInt(block.number);
  const baseFeeWei = block.baseFeePerGas ? hexToBigInt(block.baseFeePerGas) : hexToBigInt(gasPriceHex);

  // Sponsor registry health: the three things the RPC checks before inclusion.
  let registry = null;
  if (payer) {
    registry = {};
    try {
      registry.lockedWei = await client.readContract({ address: client.contracts.sponsorRegistry, abi: registryAbi, functionName: 'lockedBalanceOf', args: [payer] });
      registry.maxGasPriceWei = await client.readContract({ address: client.contracts.sponsorRegistry, abi: registryAbi, functionName: 'maxGasPriceOf', args: [payer] });
      const [amount] = await client.readContract({ address: client.contracts.sponsorRegistry, abi: registryAbi, functionName: 'withdrawalOf', args: [payer] });
      registry.pendingExitWei = amount;
      registry.waterLevelWei = waterLevelWei(registry.maxGasPriceWei, resolveWaterLevelGas(req.waterLevelGas));
    } catch (err) {
      registry = { error: errorText(err) };
    }
  }

  let sponsorCap = null;
  if (challenge) {
    const key = payer.toLowerCase();
    if (!capCache.has(key)) {
      try {
        capCache.set(key, await client.readContract({ address: payer, abi: challengeAbi, functionName: 'maxGasLimitPerTx' }));
      } catch {
        capCache.set(key, null);
      }
    }
    sponsorCap = capCache.get(key);
  }

  // Fees: caller's choice, else base fee +20% (clamped to the sponsor's cap).
  const suggestedFees = sizeFees({ baseFeeWei, payerMaxGasPriceWei: registry?.maxGasPriceWei ?? null });
  const maxFeePerGas = req.maxFeePerGas !== undefined ? BigInt(req.maxFeePerGas) : suggestedFees.maxFeePerGas;
  const maxPriorityFeePerGas = req.maxPriorityFeePerGas !== undefined ? BigInt(req.maxPriorityFeePerGas) : suggestedFees.maxPriorityFeePerGas;

  // 1) Does the target call itself succeed? Plain eth_call from the real sender (payer-independent).
  const target = { ok: true, revertData: null };
  try {
    await client.request('eth_call', [{ from: sender, to, data, value: q(value) }, 'latest']);
  } catch (err) {
    target.ok = false;
    target.revertData = revertDataOf(err);
    target.error = errorText(err);
  }

  // 2) Gas estimates: plain (for a self-pay quote) and sponsored (includes willPay).
  let estimatedPlain = null;
  let estimatedSponsored = null;
  if (target.ok) {
    try {
      estimatedPlain = hexToBigInt(await client.request('eth_estimateGas', [{ from: sender, to, data, value: q(value) }, 'latest']));
    } catch {
      /* leave null */
    }
    if (payer) {
      try {
        estimatedSponsored = hexToBigInt(
          await client.request('eth_estimateGas', [
            {
              from: sender, to, data, value: q(value), payer, payerData,
              maxFeePerGas: q(maxFeePerGas), maxPriorityFeePerGas: q(maxPriorityFeePerGas),
              // Capped sponsors decline the node's default estimation ceiling, so pass the cap (kit does too).
              gas: q(sponsorCap ?? 500000n),
            },
            'latest',
          ])
        );
      } catch {
        /* sponsor likely declines; leave null */
      }
    }
  }
  const gas = sizeGas({ requested: req.gas !== undefined ? BigInt(req.gas) : null, estimatedSponsored, estimatedPlain, sponsorCap });

  // 3) Sponsor decision for the exact fields that will be signed.
  const effectivePriority = maxFeePerGas > baseFeeWei ? minBig(maxPriorityFeePerGas, maxFeePerGas - baseFeeWei) : 0n;
  const ctx = {
    chainId: BigInt(ATLANTIC.chainId),
    sender,
    nonce,
    gasLimit: gas.chosen,
    maxFeePerGas,
    effectivePriorityFeePerGas: effectivePriority,
    calls: [{ to, value, data }],
    payerData,
  };
  let policy = null;
  let willPayDryRun = null;
  if (payer) {
    if (challenge) {
      try {
        const [decision, reserveWei, remainingWei] = await client.readContract({ address: payer, abi: challengeAbi, functionName: 'checkPayment', args: [ctx] });
        let granted = null;
        try {
          granted = await client.readContract({ address: payer, abi: challengeAbi, functionName: 'granted', args: [sender] });
        } catch {
          /* optional */
        }
        const name = CHALLENGE_DECISIONS[Number(decision)] ?? `Unknown(${decision})`;
        policy = { source: 'ChallengeSponsor.checkPayment', decision: name, approved: Number(decision) === 0, reserveWei, remainingWei, granted, atBlock: blockNumber };
      } catch (err) {
        policy = { source: 'ChallengeSponsor.checkPayment', approved: null, error: errorText(err) };
      }
    }
    // Generic: works for ANY ISponsor. Run willPay with eth_call as the real sender (msg.sender == ctx.sender).
    try {
      const ok = await client.readContract({ address: payer, abi: sponsorAbi, functionName: 'willPay', args: [ctx], from: sender });
      willPayDryRun = { source: 'willPay eth_call from sender', approved: ok === true };
    } catch (err) {
      willPayDryRun = { source: 'willPay eth_call from sender', approved: false, reverted: true, error: errorText(err) };
    }
  }

  const facts = {
    sender,
    payer,
    gas,
    fees: { baseFeeWei, networkGasPriceWei: hexToBigInt(gasPriceHex), maxFeePerGas, maxPriorityFeePerGas },
    target,
    policy,
    willPayDryRun,
    registry,
    senderState,
    options: { selfPay: Boolean(req.selfPay) },
  };
  const verdict = decideVerdict(facts);
  return {
    ...verdict,
    atBlock: blockNumber,
    senderState,
    tx: {
      chainId: ATLANTIC.chainId,
      nonce,
      to,
      value,
      data,
      gas: gas.chosen,
      maxFeePerGas,
      maxPriorityFeePerGas,
      payer,
      payerData,
    },
  };
}

function minBig(a, b) {
  return a < b ? a : b;
}
