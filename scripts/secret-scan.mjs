#!/usr/bin/env node
// Secret scan for the WhoPays folder (or any folder): node scripts/secret-scan.mjs [dir] [--no-env-allowed]
// FAILS if: your real keys from .env appear in any other file, a key-looking assignment is found,
// a PEM private key is found, or (with --no-env-allowed) any .env file exists in the tree.
// 64-hex values that are tx hashes / digests / topics are listed by context but do not fail.
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';

const dir = path.resolve(process.argv.find((a, i) => i >= 2 && !a.startsWith('--')) || '.');
const noEnvAllowed = process.argv.includes('--no-env-allowed');
const SKIP = new Set(['node_modules', '.git']);
const problems = [];
const hexSeen = new Map();

// Real key values from .env (if present) — compared, never printed.
const realSecrets = [];
const envPath = path.join(dir, '.env');
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]*(PRIVATE_KEY|MNEMONIC|SEED|SECRET)[A-Z0-9_]*)\s*=\s*["']?([^"'\s]+)/i);
    if (m && m[3].length >= 16) realSecrets.push({ name: m[1], value: m[3].toLowerCase().replace(/^0x/, '') });
  }
}

function walk(d) {
  for (const name of readdirSync(d)) {
    if (SKIP.has(name)) continue;
    const p = path.join(d, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p);
    else scan(p, name);
  }
}

function scan(p, name) {
  const rel = path.relative(dir, p);
  if (/^\.env($|\.)/.test(name) && name !== '.env.example') {
    if (noEnvAllowed) problems.push(`${rel}: a .env file must not be shipped`);
    return; // the real .env is allowed to hold keys locally, never scanned for output
  }
  if (statSync(p).size > 5_000_000) return;
  const text = readFileSync(p, 'utf8');
  const lower = text.toLowerCase();
  for (const s of realSecrets) if (lower.includes(s.value)) problems.push(`${rel}: contains the value of ${s.name} from your .env`);
  if (/-----BEGIN (EC |RSA |OPENSSH )?PRIVATE KEY-----/.test(text)) problems.push(`${rel}: PEM private key`);
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    if (/(private[_-]?key|secret|mnemonic|seed)[\w"']*\s*[:=]\s*["']?(0x)?[0-9a-f]{64}(?![0-9a-f])/i.test(line)) problems.push(`${rel}:${i + 1}: key-looking assignment`);
    for (const m of line.matchAll(/(?<![0-9a-fA-F])(0x)?[0-9a-fA-F]{64}(?![0-9a-fA-F])/g)) {
      const ctx = (line.slice(0, m.index).match(/"?([A-Za-z_][\w]*)"?\s*[:=]\s*["']?$/) || [])[1] || (/tx\//.test(line.slice(Math.max(0, m.index - 4), m.index)) ? 'explorer link' : 'text');
      hexSeen.set(ctx, (hexSeen.get(ctx) || 0) + 1);
    }
  });
}

walk(dir);
console.log(`Secret scan of ${dir}`);
console.log(`  real .env secrets compared: ${realSecrets.length} (values not shown)`);
console.log(`  64-hex values by context (expected: hashes, digests, topics): ${[...hexSeen].map(([k, v]) => `${k}×${v}`).join(', ') || 'none'}`);
if (problems.length) {
  console.log('FAIL:');
  for (const p of problems) console.log(`  - ${p}`);
  process.exit(1);
}
console.log('PASS: no private keys, key assignments, PEM keys' + (noEnvAllowed ? ' or .env files' : '') + ' found.');
