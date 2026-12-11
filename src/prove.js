// prove(txHash): read-only evidence gathering + the pure classifier. Works for any tx hash,
// no keys needed, so a judge can prove anyone's transaction.
import { decodeAbiParameters, getAddress, hexToBigInt } from 'viem';
import { challengeAbi, registryAbi, TOPICS } from './constants.js';
import { classifyEvidence, renderProof } from './classify.js';
import { explainRevert } from './verdict.js';
import { errorText, revertDataOf, toBlockTag } from './rpc.js';

const same = (a, b) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());
const addrFromTopic = (t) => (t ? getAddress(`0x${t.slice(-40)}`) : null);

/** Decodes payer logs the kit knows about. `approval: true` marks events a sponsor emits only when it approves. */
export function decodePayerLogs(logs, payer) {
  const out = [];
  for (const log of logs || []) {
    if (!same(log.address, payer)) continue;
    const t0 = (log.topics?.[0] || '').toLowerCase();
    try {
      if (t0 === TOPICS.challengeQuotaReserved) {
        const [reservedWei, remainingWei] = decodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], log.data);
        out.push({ kind: 'QuotaReserved', approval: true, payer: getAddress(log.address), sender: addrFromTopic(log.topics[1]), nonce: log.topics[2] ? hexToBigInt(log.topics[2]) : null, reservedWei, remainingWei });
      } else if (t0 === TOPICS.quotaSponsored) {
        const [txCount, reservedWei, remainingWei] = decodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }], log.data);
        out.push({ kind: 'QuotaSponsored', approval: true, payer: getAddress(log.address), sender: addrFromTopic(log.topics[1]), txCount, reservedWei, remainingWei });
      } else if (t0 === TOPICS.targetedSponsored) {
        out.push({ kind: 'TargetedSponsored', approval: true, payer: getAddress(log.address), sender: addrFromTopic(log.topics[1]), target: addrFromTopic(log.topics[2]) });
      } else {
        out.push({ kind: 'Unknown', approval: false, payer: getAddress(log.address), topic0: t0 });
      }
    } catch {
      out.push({ kind: 'Undecodable', approval: false, payer: getAddress(log.address), topic0: t0 });
    }
  }
  return out;
}

/** Sponsors known to always emit an approval event, so a missing event is meaningful. */
function emitsApprovalLog(client, payer) {
  return same(payer, client.contracts.challengeSponsor) || same(payer, client.contracts.faucetSponsor) || same(payer, client.contracts.targetedSponsor);
}

async function balanceAt(client, addr, block) {
  return hexToBigInt(await client.request('eth_getBalance', [addr, toBlockTag(block)]));
}

/**
 * Collects the evidence for one transaction. State is read at block N-1 and N; `snapshots`
 * (taken by send()) are a fallback when the RPC has no historical state.
 */
export async function gatherEvidence(client, txHash, { snapshots = null, replayRevert = true } = {}) {
  await client.assertChain();
  const [txRaw, rcRaw] = await Promise.all([
    client.request('eth_getTransactionByHash', [txHash]),
    client.request('eth_getTransactionReceipt', [txHash]),
  ]);
  if (!rcRaw || !txRaw) return { txHash, found: false };

  const blockNumber = hexToBigInt(rcRaw.blockNumber);
  const from = getAddress(rcRaw.from);
  const type = (rcRaw.type || txRaw.type || '0x0').toLowerCase();
  const payer = txRaw.payer || rcRaw.payer || null;
  const tx = {
    type,
    from,
    to: rcRaw.to ? getAddress(rcRaw.to) : null,
    nonce: hexToBigInt(txRaw.nonce),
    gas: hexToBigInt(txRaw.gas),
    maxFeePerGas: txRaw.maxFeePerGas ? hexToBigInt(txRaw.maxFeePerGas) : hexToBigInt(txRaw.gasPrice || rcRaw.effectiveGasPrice || '0x0'),
    value: hexToBigInt(txRaw.value || '0x0'),
    input: txRaw.input,
    payer: payer ? getAddress(payer) : null,
  };
  const receipt = {
    status: Number(hexToBigInt(rcRaw.status)),
    gasUsed: hexToBigInt(rcRaw.gasUsed),
    effectiveGasPrice: hexToBigInt(rcRaw.effectiveGasPrice || txRaw.gasPrice || '0x0'),
    blockNumber,
    transactionIndex: Number(hexToBigInt(rcRaw.transactionIndex)),
  };

  const ev = { txHash, found: true, tx, receipt };

  // Who else is in this block? (same sender → balance delta is mixed; same payer → registry delta is shared)
  try {
    const block = await client.request('eth_getBlockByNumber', [toBlockTag(blockNumber), true]);
    const txs = block?.transactions || [];
    ev.block = {
      txCount: txs.length,
      sameSenderTxCount: txs.filter((t) => same(t.from, from)).length || 1,
      samePayerTxCount: tx.payer ? txs.filter((t) => same(t.payer, tx.payer)).length : 0,
    };
  } catch {
    ev.block = { sameSenderTxCount: 1, unknown: true };
  }

  // Sender balance delta: state at N-1 vs N first (exact), snapshots from send() as a fallback.
  try {
    const [b0, b1] = [await balanceAt(client, from, blockNumber - 1n), await balanceAt(client, from, blockNumber)];
    ev.balances = { senderDeltaWei: b1 - b0, fromBlock: blockNumber - 1n, toBlock: blockNumber, source: 'state at block N-1 vs N' };
  } catch (err) {
    if (snapshots?.before?.balanceWei !== undefined && snapshots?.after?.balanceWei !== undefined) {
      ev.balances = { senderDeltaWei: snapshots.after.balanceWei - snapshots.before.balanceWei, fromBlock: snapshots.before.block, toBlock: snapshots.after.block, source: 'snapshots taken around the send (historical state unavailable)' };
    } else {
      ev.balances = { senderDeltaWei: null, error: errorText(err) };
    }
  }

  if (type === '0x53' && tx.payer) {
    ev.payerLogs = decodePayerLogs(rcRaw.logs, tx.payer);
    ev.sponsorEmitsApprovalLog = emitsApprovalLog(client, tx.payer);

    // ChallengeSponsor: the sender's own budget at N-1 vs N (a decline leaves it unchanged).
    if (same(tx.payer, client.contracts.challengeSponsor)) {
      try {
        const read = (blk) => client.readContract({ address: tx.payer, abi: challengeAbi, functionName: 'remainingBudgetWei', args: [from], block: blk });
        let before;
        let fromBlock = blockNumber - 1n;
        try {
          before = await read(blockNumber - 1n);
        } catch (e) {
          if (snapshots?.before?.quotaWei === undefined) throw e;
          before = snapshots.before.quotaWei;
          fromBlock = snapshots.before.block;
        }
        const after = await read(blockNumber);
        ev.quota = { beforeWei: before, afterWei: after, fromBlock, toBlock: blockNumber };
      } catch (err) {
        ev.quota = { beforeWei: null, afterWei: null, error: errorText(err) };
      }
    }

    // Registry lock delta (context only).
    try {
      const read = (blk) => client.readContract({ address: client.contracts.sponsorRegistry, abi: registryAbi, functionName: 'lockedBalanceOf', args: [tx.payer], block: blk });
      ev.registry = { beforeWei: await read(blockNumber - 1n), afterWei: await read(blockNumber), otherPayerTxs: Math.max(0, (ev.block?.samePayerTxCount ?? 1) - 1) };
    } catch {
      ev.registry = null;
    }
  }

  // A normal (non-0x53) tx sent straight to a known sponsor, e.g. a self-paid direct willPay call:
  // decode any payer events it emitted, so "no QuotaReserved" is visible in the evidence.
  if (type !== '0x53' && tx.to && emitsApprovalLog(client, tx.to)) {
    ev.directSponsorCallLogs = decodePayerLogs(rcRaw.logs, tx.to);
  }

  // Why did it revert? Replay the call at block N-1 as the sender (target only, payer-independent).
  if (receipt.status === 0 && replayRevert && tx.to) {
    const approvedByLog = (ev.payerLogs || []).some((l) => l.approval);
    if (type !== '0x53' || approvedByLog || (ev.quota && ev.quota.beforeWei > ev.quota.afterWei)) {
      try {
        await client.request('eth_call', [{ from, to: tx.to, data: tx.input, value: `0x${tx.value.toString(16)}` }, toBlockTag(blockNumber - 1n)]);
        ev.revertReason = 'replay at block N-1 succeeded; the revert depended on gas or same-block state';
      } catch (err) {
        ev.revertReason = explainRevert(revertDataOf(err));
      }
    } else if (type === '0x53') {
      ev.revertReason = 'the sponsor declined in willPay, so the target was never called';
    }
  }
  return ev;
}

/** prove(): evidence + classification + human text. */
export async function prove(client, txHash, opts = {}) {
  const evidence = await gatherEvidence(client, txHash, opts);
  const proof = classifyEvidence(evidence);
  return { ...proof, text: renderProof(proof), evidence };
}
