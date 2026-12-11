// Key handling and the "never print a secret" guard.
// Keys are read from process.env only, validated, turned into a viem account, and never stored,
// returned, logged or written. Every line the demo/CLI prints or saves goes through assertNoSecrets().
import { existsSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { privateKeyToAccount } from 'viem/accounts';

export class SecretLeakError extends Error {
  constructor(where) {
    super(`Refusing to ${where}: the output contains a private key or other secret from your .env. Nothing was printed or written.`);
    this.name = 'SecretLeakError';
  }
}

/** Minimal .env loader (no dependency). Existing environment variables win. Values are never echoed. */
export function loadDotEnv(path = '.env') {
  if (!existsSync(path)) return false;
  for (const raw of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    if (process.env[key] === undefined) process.env[key] = val;
  }
  return true;
}

const KEY_RE = /^(0x)?[0-9a-fA-F]{64}$/;

/**
 * Builds a viem account from PRIVATE_KEY_<SLOT>. Returns only public information + the account.
 * Error messages name the variable, never its value.
 */
export function loadAccount(slot) {
  const name = `PRIVATE_KEY_${String(slot).toUpperCase()}`;
  const raw = (process.env[name] || '').trim();
  if (!raw) throw new Error(`${name} is empty or missing in .env.`);
  if (!KEY_RE.test(raw)) throw new Error(`${name} is not a 32-byte hex private key (check for typos or extra characters; do not paste it anywhere).`);
  const account = privateKeyToAccount(raw.startsWith('0x') ? raw : `0x${raw}`);
  return { slot: String(slot).toUpperCase(), envName: name, address: account.address, account };
}

/** Everything in the environment that must never appear in output. */
export function secretValues(env = process.env) {
  const out = new Set();
  for (const [k, v] of Object.entries(env)) {
    if (!v) continue;
    const val = String(v).trim();
    if (/PRIVATE_KEY|MNEMONIC|SEED|SECRET/i.test(k) && val.length >= 16) {
      out.add(val.toLowerCase().replace(/^0x/, ''));
    }
    // A custom RPC URL often embeds an API key.
    if (k === 'PHAROS_RPC_URL' && val && !val.includes('atlantic.dplabs-internal.com')) out.add(val.toLowerCase());
  }
  return [...out];
}

/** Throws SecretLeakError if `text` contains a configured secret or looks like a key assignment. */
export function assertNoSecrets(text, where = 'print this', env = process.env) {
  const s = String(text).toLowerCase();
  for (const secret of secretValues(env)) {
    if (secret && s.includes(secret)) throw new SecretLeakError(where);
  }
  if (/private[_ ]?key[_a-z]*\s*[=:]\s*"?(0x)?[0-9a-f]{64}/i.test(String(text))) throw new SecretLeakError(where);
  return true;
}

export function safeLog(...parts) {
  const text = parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2))).join(' ');
  assertNoSecrets(text, 'print this');
  console.log(text);
}

export function safeWriteFile(path, text) {
  assertNoSecrets(text, `write ${path}`);
  writeFileSync(path, text);
}

export function safeAppendFile(path, text) {
  assertNoSecrets(text, `write ${path}`);
  appendFileSync(path, text);
}
