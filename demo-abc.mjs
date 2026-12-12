#!/usr/bin/env node
// WhoPays live demo for accounts A, B and C on Pharos Atlantic.
// Run on YOUR machine from the whopays folder:   node demo-abc.mjs
//
// Default spend: ONE sponsored run(1) from A (you pay 0 PROS; it uses ~0.00006 PROS of A's sponsor budget).
// Everything else is preflight only (read-only, free). Optional flags:
//   --send-b       also send B's clean control tx (sponsored, B pays 0)
//   --send-c       force-send C's 0x53 to prove the decline on-chain (C is charged ~0.00003 PROS)
//   --self-pay-c   let C pay a normal tx instead (self-pay fallback, ~0.00003 PROS from C)
//   --no-send      preflight only, send nothing at all
//
// Output: evidence/whopays-demo-log.txt and evidence/whopays-demo-results.json when it sends; with --no-send
// (read-only) it writes reports/whopays-demo-log.txt and reports/whopays-demo-results.json (git-ignored) instead.
// Private keys are read from .env only and are never printed or written. Every line is checked first.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import {
  createWhoPaysClient, preflight, send, prove, renderVerdict, loadDotEnv, loadAccount,
  safeLog, safeWriteFile, safeAppendFile, CONTRACTS, toJson, pros,
} from './src/index.js';

const args = new Set(process.argv.slice(2));
const OUT_DIR = args.has('--no-send') ? 'reports' : 'evidence';
mkdirSync(OUT_DIR, { recursive: true });
const LOG = `${OUT_DIR}/whopays-demo-log.txt`;
const RESULTS = `${OUT_DIR}/whopays-demo-results.json`;
const RUN = (n) => `0xa444f5e9${n.toString(16).padStart(64, '0')}`;
const WARMUP_TXS = [
  '0x5a4918b0bf017ce40f3988239530f17074b67564b0e8afc27047f587a69e8c7b',
  '0xceb85f7688e8df2a5d962f3806f30a5c5357d527d0c685f872032018b89028d2',
];

// ---------- safety checks before anything else ----------
loadDotEnv('.env');
if (existsSync('.gitignore') && !/^\.env$/m.test(readFileSync('.gitignore', 'utf8'))) {
  console.error('Refusing to run: .gitignore must contain a line ".env" so your keys can never be committed.');
  process.exit(1);
}
safeWriteFile(LOG, '');
const results = { startedAt: new Date().toISOString(), steps: [] };
const say = (text = '') => {
  safeLog(text);
  safeAppendFile(LOG, `${text}\n`);
};
const record = (step, data) => results.steps.push({ step, ...data });

const accounts = {};
for (const slot of ['A', 'B', 'C']) {
  try {
    accounts[slot] = loadAccount(slot);
  } catch (e) {
    accounts[slot] = null;
    say(`(skipping ${slot}: ${e.message})`);
  }
}

const client = createWhoPaysClient();
say('WhoPays demo — Know who pays before you send. Prove who paid after.');
say(`Network: Pharos Atlantic (688689) via ${client.isPublicRpc ? 'public RPC' : 'your custom RPC'} · ${new Date().toISOString()}`);
say(`Sponsor: ChallengeSponsor ${CONTRACTS.challengeSponsor} · Target: ReferenceApp ${CONTRACTS.referenceApp}`);
for (const s of ['A', 'B', 'C']) if (accounts[s]) say(`Account ${s}: ${accounts[s].address}`);
say('Mode: ' + (args.has('--no-send') ? 'preflight only (nothing sent)' : `send A${args.has('--send-b') ? ' + B' : ''}${args.has('--send-c') ? ' + C (forced decline)' : ''}${args.has('--self-pay-c') ? ' + C (self-pay)' : ''}`));

const section = (t) => say(`\n${'='.repeat(70)}\n${t}\n${'='.repeat(70)}`);
const guard = async (label, fn) => {
  try {
    await fn();
  } catch (e) {
    if (e.name === 'SecretLeakError') throw e;
    say(`!! ${label} failed: ${String(e.shortMessage || e.message).slice(0, 300)}`);
    record(label, { error: String(e.shortMessage || e.message).slice(0, 300) });
  }
};
// Prints the section heading FIRST, so send()'s live progress lines land under the right heading.
const sendStep = async (label, account, req) => {
  say(`\n[${label}]`);
  reportSend(label, await send(client, account, req));
};
const reportSend = (label, r) => {
  say(`send status: ${r.status}${r.path ? ` via ${r.path}` : ''}`);
  if (r.reason) say(`reason: ${r.reason}`);
  if (r.txHash) say(`tx: ${client.explorerTx(r.txHash)}`);
  if (r.proof) say(`\n${r.proof.text}`);
  record(label, { status: r.status, path: r.path, txHash: r.txHash ?? null, verdict: r.preflight?.verdict, outcome: r.proof?.outcome ?? null, whoPaid: r.proof?.whoPaid ?? null, explorerUrl: r.txHash ? client.explorerTx(r.txHash) : null });
};
const reportPreflight = (label, v) => {
  say(`\n[${label}]\n${renderVerdict(v)}`);
  record(label, { verdict: v.verdict, whoPays: v.whoPays, headline: v.headline, reserveWei: v.reserveWei, remainingWei: v.remainingWei ?? null, warnings: v.warnings.map((w) => w.code), advice: v.advice.map((a) => a.code) });
};
const base = { to: CONTRACTS.referenceApp, payer: CONTRACTS.challengeSponsor, onStep: (m) => say(`  … ${m}`) };

// ---------- A: sponsored success, plus the approve-then-revert trap caught in advance ----------
if (accounts.A) {
  const A = accounts.A;
  section('A — sponsored success, and a failing call caught BEFORE it burns budget');
  await guard('A run(0) preflight', async () => {
    reportPreflight('A · run(0) preflight (the call would revert)', await preflight(client, { ...base, from: A.address, data: RUN(0) }));
  });
  if (args.has('--no-send')) {
    await guard('A run(1) preflight', async () => reportPreflight('A · run(1) preflight', await preflight(client, { ...base, from: A.address, data: RUN(1) })));
  } else {
    await guard('A run(1) send', async () => sendStep('A · run(1) sponsored send', A.account, { ...base, data: RUN(1) }));
  }
}

// ---------- B: budget awareness (kept clean: preflight only unless --send-b) ----------
if (accounts.B) {
  const B = accounts.B;
  section('B — how much budget is left, and what a padded gas limit would waste');
  await guard('B right-sized preflight', async () => reportPreflight('B · run(1) right-sized', await preflight(client, { ...base, from: B.address, data: RUN(1) })));
  await guard('B padded preflight', async () =>
    reportPreflight('B · run(1) with a padded gas limit (300,000 gas at 20 gwei, like many tools default to)', await preflight(client, { ...base, from: B.address, data: RUN(1), gas: 300000n, maxFeePerGas: 20_000_000_000n })));
  if (args.has('--send-b') && !args.has('--no-send')) {
    await guard('B control send', async () => sendStep('B · run(1) clean control', B.account, { ...base, data: RUN(1) }));
  }
}

// ---------- C: the decline, seen in advance ----------
if (accounts.C) {
  const C = accounts.C;
  section('C — the sponsor will say no, and WhoPays says so before you pay for it');
  await guard('C preflight', async () => reportPreflight('C · run(1) preflight', await preflight(client, { ...base, from: C.address, data: RUN(1) })));
  if (!args.has('--no-send') && args.has('--send-c')) {
    await guard('C forced send', async () => sendStep('C · run(1) forced 0x53 (proves the decline on-chain)', C.account, { ...base, data: RUN(1), force: true }));
  }
  if (!args.has('--no-send') && args.has('--self-pay-c')) {
    await guard('C self-pay', async () => sendStep('C · run(1) with self-pay fallback', C.account, { ...base, data: RUN(1), selfPay: true }));
  }
}

// ---------- History: prove your two warmup transactions (read-only) ----------
section('Your warmup transactions, proven after the fact (read-only)');
for (const h of WARMUP_TXS) {
  await guard(`prove ${h.slice(0, 10)}`, async () => {
    const p = await prove(client, h);
    say(`\n${p.text}`);
    record(`prove warmup ${h.slice(0, 10)}`, { outcome: p.outcome, whoPaid: p.whoPaid, explorerUrl: p.explorerUrl });
  });
}

// ---------- Summary ----------
section('Summary');
for (const s of results.steps) {
  say(`- ${s.step}: ${s.error ? `ERROR ${s.error}` : [s.verdict, s.status, s.outcome, s.whoPaid && `who paid: ${s.whoPaid}`].filter(Boolean).join(' · ')}${s.explorerUrl ? ` · ${s.explorerUrl}` : ''}`);
}
say(`\nRPC calls used: ${client.callCount()}. Paste ${LOG} back into the chat (it contains no keys).`);
results.finishedAt = new Date().toISOString();
safeWriteFile(RESULTS, toJson(results) + '\n');
