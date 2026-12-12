#!/usr/bin/env node
// Read-only CLI. Needs no keys, sends nothing.
//   whopays prove <txHash> [--json]
//   whopays preflight <fromAddress> [--input 1] [--gas 60000] [--max-fee-gwei 1.2] [--payer <addr>|none] [--self-pay] [--json]
//   whopays monitor [sponsor] [--a 0x..] [--b 0x..] [--c 0x..] [--warn-margin 5] [--json] [--mock]
// Exit codes: 0 OK · 1 bad input or usage · 2 monitor WARN · 3 monitor BLOCKED · 4 RPC or network failure.
// Add --debug to see a stack trace on errors.
import { existsSync, readFileSync } from 'node:fs';
import { isAddress, parseGwei } from 'viem';
import { createWhoPaysClient, preflight, prove, renderVerdict, loadDotEnv, safeLog, toJson, CONTRACTS } from '../src/index.js';
import { monitorSponsor, renderMonitor } from '../src/monitor.js';
import { createMockWorld } from '../src/mockSetup.js';
import { EXIT, UsageError, isTxHash, reportCliError } from '../src/cliErrors.js';

const USAGE = `WhoPays: know who pays before you send, prove who paid after (Pharos Atlantic 0x53). Read-only: no keys, no transactions.

Usage:
  whopays prove <txHash> [--json]
      Who actually paid for a transaction, from the receipt and state at block N-1 vs N.
  whopays preflight <fromAddress> [--input 1] [--gas 60000] [--max-fee-gwei 1.2] [--payer <addr>|none] [--self-pay] [--json]
      Who would pay for ReferenceApp.run(input) before you sign: SPONSORED, YOU_PAY, WILL_FAIL, DECLINED or BLOCKED.
  whopays monitor [sponsorAddress] [--a 0x..] [--b 0x..] [--c 0x..] [--warn-margin 5] [--lookback 3000] [--json] [--mock]
      Sponsor pool health: locked balance vs water level, margin, pending exit, gas-price cap, budgets and runway.
      Without --a/--b/--c it uses the public A/B/C addresses recorded in evidence/whopays-boundaries.json.

Run it as "node bin/whopays.mjs ..." or "npx whopays ..." (after npm i github:kblaq1178/whopays).
Exit codes: 0 OK, 1 bad input or usage, 2 monitor WARN (thin margin or low budget), 3 monitor BLOCKED, 4 RPC or network failure.
Options: --debug prints a stack trace on errors. PHAROS_RPC_URL overrides the public RPC.`;

const argv = process.argv.slice(2);
const debug = argv.includes('--debug');
const has = (name) => argv.includes(`--${name}`);
const flag = (name) => {
  const i = argv.indexOf(`--${name}`);
  if (i === -1) return undefined;
  const v = argv[i + 1];
  if (v === undefined || v.startsWith('--')) throw new UsageError(`--${name} needs a value.`);
  return v;
};
const positionals = [];
const VALUE_FLAGS = new Set(['input', 'gas', 'max-fee-gwei', 'payer', 'to', 'data', 'a', 'b', 'c', 'warn-margin', 'lookback', 'water-level-gas']);
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith('--')) {
    if (VALUE_FLAGS.has(argv[i].slice(2))) i++;
    continue;
  }
  positionals.push(argv[i]);
}
const [cmd, subject] = positionals;

let client = null;
async function main() {
  if (!cmd || cmd === 'help' || has('help') || argv.includes('-h')) {
    safeLog(USAGE);
    return EXIT.OK;
  }
  loadDotEnv('.env'); // only for PHAROS_RPC_URL; keys are never read here
  if (cmd === 'prove') {
    if (!subject) throw new UsageError('prove needs a transaction hash: whopays prove <txHash>');
    if (!isTxHash(subject)) throw new UsageError(`Invalid transaction hash "${subject.slice(0, 80)}": expected 0x followed by 64 hex characters.`);
    client = createWhoPaysClient();
    const p = await prove(client, subject);
    safeLog(has('json') ? toJson({ ...p, evidence: undefined }) : p.text);
    return EXIT.OK;
  }
  if (cmd === 'preflight') {
    if (!subject) throw new UsageError('preflight needs a sender address: whopays preflight <fromAddress>');
    if (!isAddress(subject)) throw new UsageError(`Invalid address "${subject.slice(0, 80)}": expected 0x followed by 40 hex characters.`);
    const inputText = flag('input') ?? '1';
    if (!/^\d+$/.test(inputText)) throw new UsageError(`--input must be a whole number, got "${inputText}".`);
    const payerFlag = flag('payer');
    if (payerFlag && payerFlag !== 'none' && !isAddress(payerFlag)) throw new UsageError(`Invalid --payer address "${payerFlag}".`);
    const gasText = flag('gas');
    if (gasText && !/^\d+$/.test(gasText)) throw new UsageError(`--gas must be a whole number, got "${gasText}".`);
    const toFlag = flag('to');
    if (toFlag && !isAddress(toFlag)) throw new UsageError(`Invalid --to address "${toFlag}".`);
    const feeText = flag('max-fee-gwei');
    if (feeText && !/^\d+(\.\d+)?$/.test(feeText)) throw new UsageError(`--max-fee-gwei must be a number, got "${feeText}".`);
    client = createWhoPaysClient();
    const v = await preflight(client, {
      from: subject,
      to: toFlag ?? CONTRACTS.referenceApp,
      data: flag('data') ?? `0xa444f5e9${BigInt(inputText).toString(16).padStart(64, '0')}`,
      payer: payerFlag === 'none' ? null : payerFlag ?? CONTRACTS.challengeSponsor,
      gas: gasText ? BigInt(gasText) : undefined,
      maxFeePerGas: feeText ? parseGwei(feeText) : undefined,
      selfPay: has('self-pay'),
    });
    safeLog(has('json') ? toJson(v) : renderVerdict(v));
    return EXIT.OK;
  }
  if (cmd === 'monitor') {
    if (subject && !isAddress(subject)) throw new UsageError(`Invalid sponsor address "${subject.slice(0, 80)}": expected 0x followed by 40 hex characters.`);
    const accounts = [];
    let source = 'flags';
    let mockAccounts = null;
    if (has('mock')) {
      const w = createMockWorld({ latencyMs: 0 });
      client = w.client;
      mockAccounts = w.accounts;
    } else {
      client = createWhoPaysClient();
    }
    for (const s of ['a', 'b', 'c']) {
      const v = flag(s);
      if (v === undefined) continue;
      if (!isAddress(v)) throw new UsageError(`Invalid --${s} address "${v.slice(0, 80)}".`);
      accounts.push({ label: s.toUpperCase(), address: v });
    }
    if (!accounts.length && mockAccounts) {
      source = 'mock accounts';
      for (const s of ['A', 'B', 'C']) accounts.push({ label: s, address: mockAccounts[s].address });
    } else if (!accounts.length && existsSync('evidence/whopays-boundaries.json')) {
      try {
        const ev = JSON.parse(readFileSync('evidence/whopays-boundaries.json', 'utf8'));
        for (const s of ['A', 'B', 'C']) if (ev.addresses?.[s] && isAddress(ev.addresses[s])) accounts.push({ label: s, address: ev.addresses[s] });
        source = 'evidence/whopays-boundaries.json';
      } catch {
        /* no default accounts */
      }
    }
    const warnText = flag('warn-margin');
    if (warnText && !/^\d+(\.\d+)?$/.test(warnText)) throw new UsageError(`--warn-margin is a percentage, got "${warnText}".`);
    const lookText = flag('lookback');
    if (lookText && !/^\d+$/.test(lookText)) throw new UsageError(`--lookback is a block count, got "${lookText}".`);
    const wlText = flag('water-level-gas');
    if (wlText && !/^\d+$/.test(wlText)) throw new UsageError(`--water-level-gas must be a whole number, got "${wlText}".`);
    const m = await monitorSponsor(client, {
      sponsor: subject,
      accounts,
      warnMarginBps: warnText ? BigInt(Math.round(Number(warnText) * 100)) : undefined,
      lookbackBlocks: lookText ? BigInt(lookText) : has('mock') ? 0n : undefined,
      waterLevelGas: wlText ? BigInt(wlText) : undefined,
    });
    m.accountsSource = accounts.length ? source : 'none';
    if (has('json')) safeLog(toJson(m));
    else safeLog(`${has('mock') ? 'MOCK chain (simulated, no network)\n' : ''}${renderMonitor(m)}${accounts.length ? `\nAccounts from ${source}.` : ''}`);
    return m.exitCode;
  }
  throw new UsageError(`Unknown command "${cmd}". Run "whopays --help" for usage.`);
}

try {
  process.exitCode = await main();
} catch (err) {
  reportCliError(err, { client, debug });
}
