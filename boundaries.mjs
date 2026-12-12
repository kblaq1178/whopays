#!/usr/bin/env node
// WhoPays boundary verification: Boundary A (identity & call isolation), Boundary B (fee attribution &
// quota accounting) and the Account B control, each PREDICTED by WhoPays, then SENT, then PROVEN.
//
//   npm run boundaries                      preview: read-only, sends nothing (needs keys only to derive addresses)
//   npm run boundaries -- --broadcast       sends the 7 steps (about 0.00013 PROS of wallet gas across A and C, plus sponsor budget)
//   npm run boundaries -- --address-only --a 0x.. --b 0x.. --c 0x..    preview with public addresses, no keys at all
//   npm run boundaries -- --skip-gas-cap    leave out step a3 (gas limit above the sponsor's cap)
//   npm run boundaries -- --mock [--broadcast]   in-memory chain, no network (for trying it out)
//
// Keys: PRIVATE_KEY_A/B/C from .env, through WhoPays' safety loader. Never printed or written;
// every line goes through the secret guard. Env: PHAROS_RPC_URL, PHAROS_CHALLENGE_SPONSOR, PHAROS_REFERENCE_APP.
// Output: a real --broadcast writes evidence/whopays-boundaries-log.txt, evidence/whopays-boundaries.json,
// evidence/BOUNDARIES.md and the generated table in docs/FEE_ATTRIBUTION.md. Previews and --mock runs only write
// to the git-ignored reports/ folder (reports/whopays-boundaries-log.txt, reports/whopays-boundaries-preview.json,
// reports/mock/...), so they never overwrite committed evidence.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { getAddress, isAddress } from 'viem';
import { createWhoPaysClient, loadDotEnv, loadAccount, safeLog, safeWriteFile, safeAppendFile, toJson, pros, CONTRACTS } from './src/index.js';
import { createMockClient } from './src/mock.js';
import { runBoundaries, SLOTS } from './src/boundaries.js';
import { renderBoundariesMarkdown, renderAttributionBlock, replaceAttributionBlock } from './src/boundariesReport.js';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const argv = process.argv.slice(2);
const has = (f) => argv.includes(`--${f}`);
const val = (f) => {
  const i = argv.indexOf(`--${f}`);
  return i === -1 ? undefined : argv[i + 1];
};
const broadcast = has('broadcast');
const addressOnly = has('address-only');
const mock = has('mock');
// Real broadcasts write committed evidence; previews and mock runs stay in the git-ignored reports/ folder.
const realBroadcast = broadcast && !mock;
const outDir = path.resolve(val('out-dir') ?? (mock ? path.join('reports', 'mock') : '.'));
const reportsDir = val('out-dir') ? outDir : path.resolve('reports');
const LOG = realBroadcast || (mock && broadcast) ? path.join(outDir, 'evidence', 'whopays-boundaries-log.txt') : path.join(reportsDir, 'whopays-boundaries-log.txt');

loadDotEnv('.env');
if (addressOnly && broadcast) {
  console.error('Refusing: --address-only can only preview. Remove --broadcast, or use your keys in .env.');
  process.exit(1);
}
if (!addressOnly && !(existsSync('.gitignore') && /^\.env\s*$/m.test(readFileSync('.gitignore', 'utf8')))) {
  console.error('Refusing to run: .gitignore must contain a line ".env" so your keys can never be committed.');
  process.exit(1);
}
mkdirSync(path.dirname(LOG), { recursive: true });
safeWriteFile(LOG, '');
const say = (t = '') => {
  safeLog(t);
  safeAppendFile(LOG, `${t}\n`);
};

// ---------- who are A, B and C ----------
const actors = {};
for (const slot of SLOTS) {
  if (addressOnly) {
    const a = val(slot.toLowerCase()) ?? process.env[`WHOPAYS_ADDRESS_${slot}`];
    if (!a || !isAddress(a)) {
      console.error(`--address-only needs --${slot.toLowerCase()} <address> (or WHOPAYS_ADDRESS_${slot}).`);
      process.exit(1);
    }
    actors[slot] = { address: getAddress(a) };
  } else if (mock && !process.env[`PRIVATE_KEY_${slot}`]) {
    const account = privateKeyToAccount(generatePrivateKey()); // throwaway key for the in-memory chain
    actors[slot] = { address: account.address, account };
  } else {
    try {
      const { address, account } = loadAccount(slot);
      actors[slot] = { address, account };
    } catch (e) {
      console.error(`${e.message} Fill in PRIVATE_KEY_A, _B and _C in .env (copy .env.example), or preview with --address-only.`);
      process.exit(1);
    }
  }
}

// ---------- client ----------
const sponsorOverride = (process.env.PHAROS_CHALLENGE_SPONSOR || '').trim();
const contracts = sponsorOverride && isAddress(sponsorOverride) ? { challengeSponsor: getAddress(sponsorOverride) } : {};
let client;
if (mock) {
  client = createMockClient({
    accounts: {
      [actors.A.address]: { balanceWei: 19_888_527_000_000_000n, budgetWei: 18_243_310_400_000_000n, granted: true, nonce: 10 },
      [actors.B.address]: { balanceWei: 19_979_000_000_000_000n, budgetWei: 9_465_230_000_000_000n, granted: true, nonce: 2 },
      [actors.C.address]: { balanceWei: 19_970_880_000_000_000n, budgetWei: 0n, granted: false, nonce: 2 },
    },
  });
} else {
  client = createWhoPaysClient({ contracts });
}

say('WhoPays boundaries — predict, send, prove (Pharos "Build Gasless" Boundary A, Boundary B, Account B control)');
say(`Mode: ${broadcast ? 'BROADCAST (sends transactions)' : addressOnly ? 'PREVIEW, address-only (no keys loaded, nothing sent)' : 'PREVIEW (read-only, nothing signed or sent)'}${mock ? ' · MOCK chain (no network)' : ''} · ${new Date().toISOString()}`);
say(`RPC: ${mock ? 'in-memory mock' : client.isPublicRpc ? 'public https://atlantic.dplabs-internal.com' : 'your custom RPC (URL hidden)'} · sponsor ${client.contracts.challengeSponsor}`);
for (const s of SLOTS) say(`Account ${s}: ${actors[s].address}`);

let report;
try {
  report = await runBoundaries({
    client,
    actors,
    broadcast,
    includeGasCap: !has('skip-gas-cap'),
    target: process.env.PHAROS_REFERENCE_APP?.trim() || CONTRACTS.referenceApp,
    timeoutMs: mock ? 2_000 : 120_000,
    say,
  });
} catch (e) {
  if (e.name === 'SecretLeakError') throw e;
  say(`\n!! stopped: ${String(e.shortMessage || e.message).slice(0, 300)}`);
  process.exit(1);
}

// ---------- summary ----------
const t = report.estimatedCost;
say('\n' + '='.repeat(70));
say(`Snapshots: start block ${report.snapshots.start.block}, end block ${report.snapshots.end.block}`);
for (const s of SLOTS) {
  const a = report.snapshots.start.accounts[s];
  const b = report.snapshots.end.accounts[s];
  say(`  ${s}: wallet ${pros(a.balanceWei)} → ${pros(b.balanceWei)} · quota ${a.quotaWei === null ? 'n/a' : pros(a.quotaWei)} → ${b.quotaWei === null ? 'n/a' : pros(b.quotaWei)} · granted ${a.granted}`);
}
say(`Estimated cost of the plan (from the predictions):`);
for (const s of SLOTS) say(`  ${s}: sponsor budget ${pros(t.budgetWei[s])} · wallet ~${pros(t.walletWei[s])} (worst case ${pros(t.walletMaxWei[s])})`);
say(`  total: budget ${pros(t.budgetWei.A + t.budgetWei.B + t.budgetWei.C)} · wallet ~${pros(t.walletWei.A + t.walletWei.B + t.walletWei.C)} (worst case ${pros(t.walletMaxWei.A + t.walletMaxWei.B + t.walletMaxWei.C)})`);
say(`Verdict: ${toJson(report.verdict)}`);
say(`RPC calls used: ${report.rpcCalls ?? 'n/a'}`);

if (broadcast) {
  const evDir = path.join(outDir, 'evidence');
  mkdirSync(evDir, { recursive: true });
  safeWriteFile(path.join(evDir, 'whopays-boundaries.json'), `${toJson(report)}\n`);
  safeWriteFile(path.join(evDir, 'BOUNDARIES.md'), renderBoundariesMarkdown(report));
  const docPath = path.join(outDir, 'docs', 'FEE_ATTRIBUTION.md');
  if (existsSync(docPath)) safeWriteFile(docPath, replaceAttributionBlock(readFileSync(docPath, 'utf8'), renderAttributionBlock(report)));
  const rel = (x) => path.relative(process.cwd(), x).replace(/\\/g, '/');
  say(`\nWrote ${rel(path.join(evDir, 'whopays-boundaries.json'))}, ${rel(path.join(evDir, 'BOUNDARIES.md'))}${existsSync(docPath) ? ` and the generated table in ${rel(docPath)}` : ''}.`);
  if (!report.verdict.allPassed) process.exitCode = 1;
} else {
  mkdirSync(reportsDir, { recursive: true });
  const previewPath = path.join(reportsDir, 'whopays-boundaries-preview.json');
  safeWriteFile(previewPath, `${toJson(report)}\n`);
  say(`\nPreview only: nothing was signed or sent. Wrote ${path.relative(process.cwd(), previewPath)} (git-ignored). Run with --broadcast to send.`);
}
say(`Log: ${path.relative(process.cwd(), LOG)} (it contains no keys).`);
