#!/usr/bin/env node
// WhoPays agent: node agent.mjs [--live] [--calls 5] [--allowance 0.0002] [--self-pay] [--mock]
// Default is a DRY RUN: it reads the chain but sends nothing. --live allows at most 3 sponsored
// sends from account A (PRIVATE_KEY_A in .env, never printed). --mock needs no keys and no network.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { parseEther } from 'viem';
import { createWhoPaysClient, loadDotEnv, loadAccount, safeLog, safeAppendFile, safeWriteFile, toJson } from './src/index.js';
import { runAgent, AGENT_LIVE_HARD_CAP } from './src/agent.js';
import { createMockWorld } from './src/mockSetup.js';

const argv = process.argv.slice(2);
const has = (f) => argv.includes(`--${f}`);
const val = (f, d) => {
  const i = argv.indexOf(`--${f}`);
  return i === -1 ? d : argv[i + 1];
};
loadDotEnv('.env');
const mock = has('mock');
const live = has('live');
// Only a real --live run is evidence (evidence/). Dry runs and --mock runs go to the git-ignored reports/ folder.
const OUT_DIR = live && !mock ? 'evidence' : 'reports';
mkdirSync(OUT_DIR, { recursive: true });
const LOG = path.join(OUT_DIR, 'whopays-agent-log.txt');
const RESULTS = path.join(OUT_DIR, 'whopays-agent-results.json');
let client;
let me;
if (mock) {
  const w = createMockWorld({ latencyMs: 0 });
  client = w.client;
  me = w.accounts.A;
} else {
  client = createWhoPaysClient();
  me = loadAccount('A');
}
safeWriteFile(LOG, '');
const out = (t) => {
  safeLog(t);
  safeAppendFile(LOG, `${t}\n`);
};
out(`WhoPays agent · ${mock ? 'MOCK chain (no network, throwaway account)' : 'Pharos Atlantic'} · ${live ? `LIVE (max ${AGENT_LIVE_HARD_CAP} sponsored sends)` : 'DRY RUN'} · ${new Date().toISOString()}`);
const tag = { start: 'GOAL ', think: 'THINK', check: 'CHECK', decide: 'DECIDE', send: 'SEND ', proof: 'PROOF', model: 'MODEL', stop: 'STOP ', done: 'DONE ' };
const result = await runAgent({
  client,
  address: me.address,
  account: me.account,
  live,
  calls: Number(val('calls', 5)),
  allowanceWei: parseEther(String(val('allowance', '0.0002'))),
  allowSelfPay: has('self-pay'),
  onEvent: (e) => out(`[${tag[e.kind] ?? e.kind}] ${e.text}${e.explorerUrl ? `\n        ${e.explorerUrl}` : ''}`),
});
safeWriteFile(RESULTS, toJson(result) + '\n');
out(`\nLog saved to ${LOG.replace(/\\/g, '/')}, results in ${RESULTS.replace(/\\/g, '/')}. Neither contains keys.`);
