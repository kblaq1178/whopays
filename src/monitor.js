// monitorSponsor(): read-only health check for a sponsor's SponsorRegistry vault and the budgets it holds.
// It answers "will this sponsor still be able to pay, and for how long?" before anyone signs anything.
// No keys, no transactions: every number comes from eth_call / eth_getBlockByNumber on the configured RPC.
import { getAddress, hexToBigInt, isAddress } from 'viem';
import { challengeAbi, DEFAULTS, registryAbi } from './constants.js';
import { errorText } from './rpc.js';
import { ceilDiv, gwei, pct, pros, short } from './units.js';

export const MONITOR_STATUS = Object.freeze({ OK: 'OK', WARN: 'WARN', BLOCKED: 'BLOCKED' });
/** CLI exit codes: 0 OK, 2 WARN (thin margin, paused sponsor or low budget), 3 BLOCKED (the RPC would refuse sponsored txs). */
export const MONITOR_EXIT = Object.freeze({ OK: 0, WARN: 2, BLOCKED: 3 });

/**
 * Water level = max transactions per block × max gas per transaction × the payer's maxGasPrice.
 * The kit documents "about 200 PROS at a 10 gwei cap and about 400 PROS at a 20 gwei cap", i.e. 20 billion gas.
 * The exact block parameters belong to the chain team, so this is an estimate. Override it with the
 * waterLevelGas option or the WHOPAYS_WATER_LEVEL_GAS environment variable.
 */
export function waterLevelWei(maxGasPriceWei, waterLevelGas = DEFAULTS.waterLevelGas) {
  return BigInt(maxGasPriceWei ?? 0n) * BigInt(waterLevelGas);
}

export function resolveWaterLevelGas(opt) {
  if (opt !== undefined && opt !== null) return BigInt(opt);
  const env = (process.env.WHOPAYS_WATER_LEVEL_GAS || '').trim();
  return /^\d+$/.test(env) ? BigInt(env) : DEFAULTS.waterLevelGas;
}

/**
 * Pure: turns raw readings into a status. Unit-tested offline.
 * @param {object} r { lockedWei, maxGasPriceWei, pendingExitWei, waterLevelGas, warnMarginBps, accounts[] }
 */
export function assessPool(r) {
  const reasons = [];
  const warnings = [];
  const level = waterLevelWei(r.maxGasPriceWei, r.waterLevelGas ?? DEFAULTS.waterLevelGas);
  const locked = BigInt(r.lockedWei ?? 0n);
  const marginWei = locked - level;
  const marginBps = level > 0n ? (marginWei * 10000n) / level : null;
  const warnMarginBps = BigInt(r.warnMarginBps ?? DEFAULTS.poolWarnMarginBps);
  let status = MONITOR_STATUS.OK;
  const block = (t) => {
    status = MONITOR_STATUS.BLOCKED;
    reasons.push(t);
  };
  if (r.pendingExitWei && BigInt(r.pendingExitWei) > 0n) block('The sponsor has a pending withdrawal (exit), so the RPC refuses its sponsored transactions (TX_SPONSOR_WITHDRAW_PENDING).');
  if (locked === 0n) block('The sponsor has no locked balance in SponsorRegistry.');
  else if (level > 0n && locked < level) block(`Locked balance ${pros(locked)} is below the water level ${pros(level)}, so the RPC refuses its sponsored transactions (TX_SPONSOR_BELOW_WATER_LEVEL).`);
  if (!r.maxGasPriceWei || BigInt(r.maxGasPriceWei) === 0n) warnings.push('The sponsor has no gas-price cap set, so the water level cannot be computed.');
  if (status === MONITOR_STATUS.OK && marginBps !== null && marginBps < warnMarginBps) {
    status = MONITOR_STATUS.WARN;
    warnings.push(`Thin margin: only ${pros(marginWei)} (${pct(marginWei, level)}%) above the water level. A small drain, or a higher gas-price cap, would stop all sponsorship.`);
  }
  for (const a of r.accounts ?? []) {
    if (a.status !== 'LOW') continue;
    if (status === MONITOR_STATUS.OK) status = MONITOR_STATUS.WARN;
    warnings.push(`${a.label} has a low budget: about ${a.runwaySends} sends of this size left.`);
  }
  return { status, exitCode: MONITOR_EXIT[status], waterLevelWei: level, marginWei, marginBps, reasons, warnings };
}

/**
 * Read-only sponsor monitor.
 * @param {object} client  createWhoPaysClient() or createMockClient()
 * @param {object} [opts]  { sponsor, accounts: [{ label, address }], gasPerSend, warnMarginBps, waterLevelGas, lookbackBlocks, lowRunwaySends }
 */
export async function monitorSponsor(client, opts = {}) {
  await client.assertChain();
  const sponsor = getAddress(opts.sponsor ?? client.contracts.challengeSponsor);
  const reg = client.contracts.sponsorRegistry;
  const waterLevelGas = resolveWaterLevelGas(opts.waterLevelGas);
  const head = await client.request('eth_getBlockByNumber', ['latest', false]);
  const blockNumber = hexToBigInt(head.number);
  const baseFeeWei = head.baseFeePerGas ? hexToBigInt(head.baseFeePerGas) : hexToBigInt(await client.request('eth_gasPrice', []));
  const at = blockNumber; // every read is pinned to the same block

  const lockedWei = await client.readContract({ address: reg, abi: registryAbi, functionName: 'lockedBalanceOf', args: [sponsor], block: at });
  const maxGasPriceWei = await client.readContract({ address: reg, abi: registryAbi, functionName: 'maxGasPriceOf', args: [sponsor], block: at });
  const [pendingExitWei, exitReadyBlock] = await client.readContract({ address: reg, abi: registryAbi, functionName: 'withdrawalOf', args: [sponsor], block: at });

  // Reference send for runway: a right-sized run(1) (44,564 sponsored estimate +20%) at base fee +20%.
  const gasPerSend = BigInt(opts.gasPerSend ?? DEFAULTS.monitorGasPerSend);
  const feeCap = ceilDiv(baseFeeWei * DEFAULTS.feeHeadroomBps, 10000n);
  const reservePerSendWei = gasPerSend * feeCap;
  const kitReservePerSendWei = DEFAULTS.fallbackGasLimit * 10_000_000_000n; // kit style: 150,000 gas × 10 gwei eth_gasPrice
  const actualFeePerSendWei = DEFAULTS.measuredSponsoredGasUsed * baseFeeWei;

  let paused = null;
  try {
    paused = await client.readContract({ address: sponsor, abi: challengeAbi, functionName: 'paused', block: at });
  } catch {
    /* not a ChallengeSponsor-style contract */
  }

  const lowRunway = BigInt(opts.lowRunwaySends ?? DEFAULTS.lowRunwaySends);
  const accounts = [];
  for (const acc of opts.accounts ?? []) {
    if (!acc?.address || !isAddress(acc.address)) continue;
    const address = getAddress(acc.address);
    const row = { label: acc.label ?? short(address), address, remainingWei: null, granted: null, runwaySends: null, kitRunwaySends: null, status: 'UNKNOWN' };
    try {
      row.remainingWei = await client.readContract({ address: sponsor, abi: challengeAbi, functionName: 'remainingBudgetWei', args: [address], block: at });
      try {
        row.granted = await client.readContract({ address: sponsor, abi: challengeAbi, functionName: 'granted', args: [address], block: at });
      } catch {
        /* optional */
      }
      row.runwaySends = reservePerSendWei > 0n ? row.remainingWei / reservePerSendWei : null;
      row.kitRunwaySends = row.remainingWei / kitReservePerSendWei;
      if (row.remainingWei === 0n) row.status = row.granted === false ? 'NOT_GRANTED' : 'EMPTY';
      else row.status = row.runwaySends !== null && row.runwaySends < lowRunway ? 'LOW' : 'OK';
    } catch (err) {
      row.error = `budget not readable on this sponsor (${errorText(err).slice(0, 120)})`;
    }
    accounts.push(row);
  }

  // Drain rate: locked balance now vs lookbackBlocks ago (needs historical state; skipped if the RPC can't serve it).
  let trend = null;
  const lookback = BigInt(opts.lookbackBlocks ?? DEFAULTS.monitorLookbackBlocks);
  if (lookback > 0n && blockNumber > lookback) {
    try {
      const past = blockNumber - lookback;
      const pastBlock = await client.request('eth_getBlockByNumber', [`0x${past.toString(16)}`, false]);
      const pastLocked = await client.readContract({ address: reg, abi: registryAbi, functionName: 'lockedBalanceOf', args: [sponsor], block: past });
      const seconds = head.timestamp && pastBlock?.timestamp ? Number(hexToBigInt(head.timestamp) - hexToBigInt(pastBlock.timestamp)) : null;
      const drainWei = pastLocked - lockedWei;
      trend = { fromBlock: past, toBlock: blockNumber, seconds, pastLockedWei: pastLocked, drainWei };
      if (seconds && seconds > 0 && drainWei > 0n) {
        trend.drainWeiPerHour = (drainWei * 3600n) / BigInt(seconds);
        const margin = lockedWei - waterLevelWei(maxGasPriceWei, waterLevelGas);
        trend.hoursToWaterLevel = margin > 0n && trend.drainWeiPerHour > 0n ? Number((margin * 100n) / trend.drainWeiPerHour) / 100 : 0;
      }
    } catch (err) {
      trend = { unavailable: errorText(err).slice(0, 120) };
    }
  }

  const assessed = assessPool({ lockedWei, maxGasPriceWei, pendingExitWei, waterLevelGas, warnMarginBps: opts.warnMarginBps, accounts });
  if (paused === true) {
    assessed.warnings.push('ChallengeSponsor is paused: willPay declines everything, and those txs land as sender-paid declines.');
    if (assessed.status === MONITOR_STATUS.OK) {
      assessed.status = MONITOR_STATUS.WARN;
      assessed.exitCode = MONITOR_EXIT.WARN;
    }
  }
  const poolHeadroomSends = assessed.marginWei > 0n && actualFeePerSendWei > 0n ? assessed.marginWei / actualFeePerSendWei : 0n;
  return {
    tool: 'whopays monitor',
    status: assessed.status,
    exitCode: assessed.exitCode,
    atBlock: blockNumber,
    sponsor,
    registry: reg,
    lockedWei,
    maxGasPriceWei,
    waterLevelGas,
    waterLevelWei: assessed.waterLevelWei,
    waterLevelBasis: `estimate: max txs per block × max gas per tx × maxGasPrice, taken as ${waterLevelGas} gas (kit docs: ~200 PROS at 10 gwei, ~400 PROS at 20 gwei)`,
    marginWei: assessed.marginWei,
    marginBps: assessed.marginBps,
    pendingExitWei,
    exitReadyBlock,
    paused,
    baseFeeWei,
    referenceSend: { gasLimit: gasPerSend, maxFeePerGas: feeCap, reserveWei: reservePerSendWei, kitStyleReserveWei: kitReservePerSendWei, expectedFeeWei: actualFeePerSendWei },
    poolHeadroomSends,
    trend,
    accounts,
    reasons: assessed.reasons,
    warnings: assessed.warnings,
    note: 'Read-only, no keys. The water level is an estimate from the kit docs; the exact value depends on the chain block parameters.',
  };
}

/** Human-readable monitor report. */
export function renderMonitor(m) {
  const out = [];
  const pctText = m.marginBps === null ? 'n/a' : `${(Number(m.marginBps) / 100).toFixed(2)}%`;
  out.push(`SPONSOR POOL: ${m.status}  (exit code ${m.exitCode})`);
  out.push(`Sponsor ${m.sponsor} · SponsorRegistry ${short(m.registry)} · block ${m.atBlock} · base fee ${gwei(m.baseFeeWei)}`);
  out.push(`Locked balance: ${pros(m.lockedWei)}`);
  out.push(`Water level:    ${pros(m.waterLevelWei)} (gas-price cap ${gwei(m.maxGasPriceWei)} × ${m.waterLevelGas} gas, estimate)`);
  out.push(`Margin:         ${pros(m.marginWei)} (${pctText} above the water level), about ${m.poolHeadroomSends} sponsored run(1) sends of real gas`);
  out.push(`Pending exit:   ${m.pendingExitWei > 0n ? `${pros(m.pendingExitWei)} (ready at block ${m.exitReadyBlock})` : 'none'}${m.paused === null ? '' : ` · paused: ${m.paused}`}`);
  if (m.trend && !m.trend.unavailable) {
    const hrs = m.trend.seconds ? (m.trend.seconds / 3600).toFixed(2) : '?';
    const d = m.trend.drainWei;
    const moved = d > 0n ? `${pros(d)} drained` : d < 0n ? `${pros(-d)} added` : 'no change';
    const h = m.trend.hoursToWaterLevel;
    const eta = h === undefined ? '' : h > 48 ? `, so about ${Math.round(h / 24).toLocaleString('en-US')} days to the water level at that rate` : `, so about ${h} h to the water level at that rate`;
    out.push(`Trend:          ${moved} over the last ${m.trend.toBlock - m.trend.fromBlock} blocks (~${hrs} h)${eta}`);
  } else if (m.trend?.unavailable) {
    out.push(`Trend:          unavailable (${m.trend.unavailable})`);
  }
  if (m.accounts.length) {
    out.push(`Budgets, with runway at ${m.referenceSend.gasLimit} gas × ${gwei(m.referenceSend.maxFeePerGas)} = ${pros(m.referenceSend.reserveWei)} per send (kit-style 150000 gas × 10 gwei in brackets):`);
    for (const a of m.accounts) {
      if (a.error) {
        out.push(`  ${a.label.padEnd(2)} ${a.address}  ${a.error}`);
        continue;
      }
      out.push(`  ${a.label.padEnd(2)} ${a.address}  ${pros(a.remainingWei).padEnd(19)} ~${a.runwaySends} sends (${a.kitRunwaySends})  ${a.status}`);
    }
  }
  for (const r of m.reasons) out.push(`  • ${r}`);
  for (const w of m.warnings) out.push(`  ⚠ ${w}`);
  out.push(m.note);
  return out.join('\n');
}
