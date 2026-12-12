#!/usr/bin/env node
// WhoPays local app server. Binds to 127.0.0.1 only. Reads .env on THIS machine, drives the engine,
// and serves a static UI. Keys never leave this process: the browser only gets public data, and every
// JSON response passes through the secret guard first.
//   npm run app                 live (reads A/B/C from .env)
//   npm run app -- --mock       offline simulation, no keys, no network
//   npm run app -- --agent-live allow the Agent panel to make up to 3 real sponsored sends from A
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEther } from 'viem';
import {
  createWhoPaysClient, preflight, send, prove, loadDotEnv, loadAccount, assertNoSecrets, toJson, CONTRACTS, ATLANTIC,
} from '../src/index.js';
import { runAgent, AGENT_LIVE_HARD_CAP } from '../src/agent.js';
import { createMockWorld, fixtureProof, fixtureHashes } from '../src/mockSetup.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const argv = process.argv.slice(2);
const has = (f) => argv.includes(`--${f}`);
const portArg = argv.indexOf('--port');
const PORT = portArg === -1 ? 5353 : Number(argv[portArg + 1]);
const HOST = '127.0.0.1';
const MOCK = has('mock');
const AGENT_LIVE = has('agent-live') && !MOCK;

const RUN = (n) => `0xa444f5e9${BigInt(n).toString(16).padStart(64, '0')}`;
const SCENARIOS = {
  right: { label: 'run(1), right-sized', data: RUN(1) },
  padded: { label: 'run(1), padded gas (300,000 @ 20 gwei)', data: RUN(1), gas: 300000n, maxFeePerGas: 20_000_000_000n },
  revert: { label: 'run(0), a call that reverts', data: RUN(0) },
};

// ---------- engine wiring ----------
let client;
const accounts = {};
if (MOCK) {
  const w = createMockWorld();
  client = w.client;
  Object.assign(accounts, w.accounts);
} else {
  loadDotEnv(path.join(process.cwd(), '.env'));
  client = createWhoPaysClient();
  for (const slot of ['A', 'B', 'C']) {
    try {
      accounts[slot] = loadAccount(slot);
    } catch (e) {
      console.log(`(account ${slot} unavailable: ${e.message})`);
    }
  }
}
const publicAccounts = () => Object.values(accounts).map((a) => ({ slot: a.slot, address: a.address, role: { A: 'Granted · 0.02 PROS budget', B: 'Granted · 0.01 PROS budget · keep clean', C: 'Never granted · 0 budget' }[a.slot] }));

const lastCheck = new Map(); // slot -> { verdict, scenario, at }
let busy = false;
let agentRunning = false;

// ---------- http helpers ----------
const json = (res, status, obj) => {
  let body;
  try {
    body = toJson(obj, 0);
    assertNoSecrets(body, 'send this response');
  } catch (e) {
    status = 500;
    body = JSON.stringify({ error: e.name === 'SecretLeakError' ? e.message : 'Could not serialise the response.' });
  }
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
};
const readBody = (req) =>
  new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 10_000) reject(new Error('body too large'));
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(new Error('invalid JSON'));
      }
    });
  });
const allowedHost = (h) => h === `${HOST}:${PORT}` || h === `localhost:${PORT}`;
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8', '.png': 'image/png' };
const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

function serveStatic(req, res, urlPath) {
  const rel = urlPath === '/' ? 'index.html' : decodeURIComponent(urlPath.slice(1));
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404, SECURITY_HEADERS);
    return res.end('Not found');
  }
  res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
  res.end(readFileSync(file));
}

const short = (v) => {
  // trim the verdict for the browser (no internal raw objects needed)
  const { senderState, ...rest } = v;
  return { ...rest, nonce: senderState?.pendingNonce };
};

// ---------- API ----------
async function api(req, res, url) {
  if (url.pathname === '/api/state' && req.method === 'GET') {
    let block = null;
    let baseFeeWei = null;
    try {
      const b = await client.request('eth_getBlockByNumber', ['latest', false]);
      block = BigInt(b.number);
      baseFeeWei = b.baseFeePerGas ? BigInt(b.baseFeePerGas) : null;
    } catch {
      /* offline */
    }
    return json(res, 200, {
      mock: MOCK, agentLive: AGENT_LIVE, agentLiveCap: AGENT_LIVE_HARD_CAP, chainId: ATLANTIC.chainId, explorer: ATLANTIC.explorerUrl,
      rpc: MOCK ? 'mock' : client.isPublicRpc ? 'public RPC' : 'custom RPC', block, baseFeeWei,
      sponsor: CONTRACTS.challengeSponsor, target: CONTRACTS.referenceApp, accounts: publicAccounts(),
      scenarios: Object.fromEntries(Object.entries(SCENARIOS).map(([k, v]) => [k, v.label])),
      samples: MOCK ? fixtureHashes() : [
        { hash: '0x582ae47afd1cb2e9e178d46df7a7aae9dec0df0d3b48244ce31d66cb5e4ab081', note: 'First WhoPays send (A run(1), Dec 11)' },
        { hash: '0xceb85f7688e8df2a5d962f3806f30a5c5357d527d0c685f872032018b89028d2', note: 'Warmup decline (TargetedSponsor)' },
        { hash: '0x1be2dc50de7bcc75f60346de61daa65b8c2016fabd7ef600c858dc64564a7ac6', note: 'Approve-then-revert (public)' },
      ],
    });
  }
  if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
  // CSRF / rebinding guard: same-origin JSON only.
  const origin = req.headers.origin;
  if (origin && origin !== `http://${HOST}:${PORT}` && origin !== `http://localhost:${PORT}`) return json(res, 403, { error: 'Cross-origin request refused.' });
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) return json(res, 415, { error: 'JSON only.' });
  const body = await readBody(req);

  if (url.pathname === '/api/check') {
    const acct = accounts[body.slot];
    const sc = SCENARIOS[body.scenario] ?? SCENARIOS.right;
    if (!acct) return json(res, 400, { error: `Account ${body.slot} is not configured.` });
    const v = await preflight(client, { from: acct.address, to: CONTRACTS.referenceApp, payer: CONTRACTS.challengeSponsor, data: sc.data, gas: sc.gas, maxFeePerGas: sc.maxFeePerGas });
    lastCheck.set(acct.slot, { verdict: v.verdict, scenario: body.scenario ?? 'right', at: Date.now() });
    return json(res, 200, { slot: acct.slot, scenario: body.scenario ?? 'right', verdict: short(v) });
  }

  if (url.pathname === '/api/send') {
    const acct = accounts[body.slot];
    if (!acct) return json(res, 400, { error: `Account ${body.slot} is not configured.` });
    const scenario = body.scenario ?? 'right';
    const sc = SCENARIOS[scenario] ?? SCENARIOS.right;
    const lc = lastCheck.get(acct.slot);
    if (!lc || lc.scenario !== scenario || Date.now() - lc.at > 120_000) return json(res, 409, { error: 'Run Check first (within the last 2 minutes, same scenario). Send only fires after a preflight.' });
    const mode = body.mode ?? 'sponsored';
    if (mode === 'sponsored' && lc.verdict !== 'SPONSORED') return json(res, 409, { error: `Send is only allowed on SPONSORED. Last check said ${lc.verdict}.` });
    if (mode === 'self-pay' && body.confirm !== 'PAY_MYSELF') return json(res, 409, { error: 'Self-pay needs the explicit "Pay myself" confirmation.' });
    if (mode === 'force' && body.confirm !== 'CHARGE_ME') return json(res, 409, { error: 'A forced send needs the danger confirmation.' });
    if (!['sponsored', 'self-pay', 'force'].includes(mode)) return json(res, 400, { error: 'Unknown mode.' });
    if (busy) return json(res, 429, { error: 'Another send is in progress.' });
    busy = true;
    try {
      const r = await send(client, acct.account, {
        to: CONTRACTS.referenceApp, payer: CONTRACTS.challengeSponsor, data: sc.data, gas: sc.gas, maxFeePerGas: sc.maxFeePerGas,
        selfPay: mode === 'self-pay', force: mode === 'force',
      });
      lastCheck.delete(acct.slot);
      const { preflight: pf, proof, ...rest } = r;
      return json(res, 200, { slot: acct.slot, mode, ...rest, verdict: short(pf), proof: proof ? { ...proof, evidence: undefined } : null });
    } finally {
      busy = false;
    }
  }

  if (url.pathname === '/api/prove') {
    const hash = String(body.hash || '').trim();
    if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) return json(res, 400, { error: 'That is not a transaction hash (0x + 64 hex characters).' });
    if (MOCK) {
      const fx = fixtureProof(hash);
      if (fx) return json(res, 200, { proof: fx, source: 'real Atlantic evidence captured read-only (fixture)' });
    }
    const p = await prove(client, hash);
    return json(res, 200, { proof: { ...p, evidence: undefined }, source: MOCK ? 'mock chain' : 'Atlantic RPC' });
  }
  return json(res, 404, { error: 'Unknown endpoint.' });
}

// Agent stream (Server-Sent Events). GET /api/agent?calls=5&live=0&allowance=0.0002
async function agentStream(req, res, url) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', ...SECURITY_HEADERS });
  const write = (ev) => {
    const data = toJson(ev, 0);
    try {
      assertNoSecrets(data, 'stream this event');
      res.write(`data: ${data}\n\n`);
    } catch {
      res.write(`data: ${JSON.stringify({ kind: 'error', text: 'An event was withheld by the secret guard.' })}\n\n`);
    }
  };
  if (agentRunning) {
    write({ kind: 'error', text: 'The agent is already running.' });
    return res.end();
  }
  const live = url.searchParams.get('live') === '1';
  if (live && !AGENT_LIVE) {
    write({ kind: 'error', text: 'Live agent sends are off. Restart with: npm run app -- --agent-live' });
    return res.end();
  }
  const A = accounts.A;
  if (!A) {
    write({ kind: 'error', text: 'Account A is not configured.' });
    return res.end();
  }
  agentRunning = true;
  try {
    await runAgent({
      client, address: A.address, account: A.account, live,
      calls: Math.max(1, Math.min(20, Number(url.searchParams.get('calls') || 5))),
      allowanceWei: parseEther(String(url.searchParams.get('allowance') || '0.0002')),
      allowSelfPay: url.searchParams.get('selfPay') === '1',
      onEvent: write,
    });
  } catch (e) {
    write({ kind: 'error', text: String(e.shortMessage || e.message).slice(0, 300) });
  } finally {
    agentRunning = false;
    res.end();
  }
}

const server = http.createServer(async (req, res) => {
  try {
    if (!allowedHost(req.headers.host)) {
      res.writeHead(403);
      return res.end('Host not allowed');
    }
    const url = new URL(req.url, `http://${HOST}:${PORT}`);
    if (url.pathname === '/api/agent' && req.method === 'GET') return await agentStream(req, res, url);
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    return serveStatic(req, res, url.pathname);
  } catch (e) {
    return json(res, 500, { error: String(e.shortMessage || e.message).replace(/0x[0-9a-fA-F]{64,}/g, '[hex]').slice(0, 300) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`WhoPays app → http://${HOST}:${PORT}  (${MOCK ? 'MOCK: no keys, no network' : `live on Pharos Atlantic; accounts: ${Object.keys(accounts).join(', ') || 'none'}`})`);
  console.log('Bound to 127.0.0.1 only. Keys stay in this process. Press Ctrl+C to stop.');
});
