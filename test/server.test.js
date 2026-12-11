// Starts the real app server in --mock mode (no keys, no network) and checks the API's guard rails.
import './_offline.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';

const PORT = 20000 + Math.floor(Math.random() * 20000);
let proc;
function req(method, path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path, headers: { ...(data ? { 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
      let s = '';
      res.on('data', (c) => (s += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: s, json: (() => { try { return JSON.parse(s); } catch { return null; } })() }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

test.before(async () => {
  proc = spawn(process.execPath, ['app/server.mjs', '--mock', '--port', String(PORT)], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve, reject) => {
    proc.stdout.on('data', (d) => String(d).includes('http://127.0.0.1') && resolve());
    proc.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
});
test.after(() => proc?.kill());

test('server: serves the UI with a strict CSP and no inline script', async () => {
  const r = await req('GET', '/');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-security-policy'], /default-src 'self'/);
  assert.doesNotMatch(r.text, /<script>(?!\s*<\/script>)/);
  const t = await req('GET', '/../package.json');
  assert.notEqual(t.status, 200);
});

test('server: state is public data only, in mock mode', async () => {
  const r = await req('GET', '/api/state');
  assert.equal(r.status, 200);
  assert.equal(r.json.mock, true);
  assert.equal(r.json.agentLive, false);
  assert.equal(r.json.accounts.length, 3);
  assert.doesNotMatch(r.text, /privateKey|PRIVATE_KEY/i);
});

test('server: rejects foreign Host and cross-origin requests', async () => {
  assert.equal((await req('GET', '/api/state', undefined, { host: 'evil.example' })).status, 403);
  assert.equal((await req('POST', '/api/check', { slot: 'A', scenario: 'right' }, { origin: 'http://evil.example' })).status, 403);
});

test('server: send needs a fresh check, a SPONSORED verdict, and explicit confirms', async () => {
  let r = await req('POST', '/api/send', { slot: 'A', scenario: 'right', mode: 'sponsored' });
  assert.equal(r.status, 409, 'no check yet');
  r = await req('POST', '/api/check', { slot: 'C', scenario: 'right' });
  assert.equal(r.json.verdict.verdict, 'DECLINED');
  r = await req('POST', '/api/send', { slot: 'C', scenario: 'right', mode: 'sponsored' });
  assert.equal(r.status, 409, 'sponsored send on a DECLINED verdict');
  r = await req('POST', '/api/send', { slot: 'C', scenario: 'right', mode: 'force' });
  assert.ok(r.status >= 400, 'force without the typed confirm');
  r = await req('POST', '/api/send', { slot: 'C', scenario: 'right', mode: 'self-pay' });
  assert.ok(r.status >= 400, 'self-pay without confirm');
  r = await req('POST', '/api/check', { slot: 'A', scenario: 'right' });
  r = await req('POST', '/api/send', { slot: 'A', scenario: 'padded', mode: 'sponsored' });
  assert.equal(r.status, 409, 'scenario must match the check');
  r = await req('POST', '/api/send', { slot: 'A', scenario: 'right', mode: 'sponsored' });
  assert.equal(r.status, 200);
  assert.equal(r.json.proof.outcome, 'SPONSORED_SUCCESS');
});

test('server: prove works keyless for a real captured hash, and validates input', async () => {
  const r = await req('POST', '/api/prove', { hash: '0x582ae47afd1cb2e9e178d46df7a7aae9dec0df0d3b48244ce31d66cb5e4ab081' });
  assert.equal(r.status, 200);
  assert.equal(r.json.proof.whoPaid, 'sponsor');
  assert.equal((await req('POST', '/api/prove', { hash: 'nope' })).status, 400);
});

test('server: agent streams over SSE and refuses live mode unless started with --agent-live', async () => {
  const live = await req('GET', '/api/agent?calls=1&live=1');
  assert.match(live.text, /Live agent sends are off/);
  assert.doesNotMatch(live.text, /"kind":"send"/);
  const r = await req('GET', '/api/agent?calls=2');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /text\/event-stream/);
  assert.match(r.text, /"kind":"done"/);
});
