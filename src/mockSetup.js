// Shared mock-mode setup for the app and the agent: throwaway in-memory accounts (keys never leave
// this process and are discarded on exit) seeded with the same budgets as the real A/B/C.
import { readFileSync } from 'node:fs';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { createMockClient } from './mock.js';
import { classifyEvidence, renderProof } from './classify.js';

export function createMockWorld({ latencyMs = 90 } = {}) {
  const make = () => privateKeyToAccount(generatePrivateKey());
  const A = make();
  const B = make();
  const C = make();
  const client = createMockClient({
    latencyMs,
    accounts: {
      [A.address]: { balanceWei: 19_945_876_000_000_000n, budgetWei: 19_935_827_600_000_000n, granted: true, nonce: 4 },
      [B.address]: { balanceWei: 10_000_000_000_000_000n, budgetWei: 10_000_000_000_000_000n, granted: true, nonce: 1 },
      [C.address]: { balanceWei: 10_000_000_000_000_000n, budgetWei: 0n, granted: false, nonce: 1 },
    },
  });
  return {
    client,
    accounts: {
      A: { slot: 'A', address: A.address, account: A },
      B: { slot: 'B', address: B.address, account: B },
      C: { slot: 'C', address: C.address, account: C },
    },
  };
}

const reviveBig = (json) => JSON.parse(json, (_, v) => (v && typeof v === 'object' && '$big' in v ? BigInt(v.$big) : v));
let fixtures = null;
/** Real Atlantic evidence captured read-only (test/fixtures/evidence.json), for keyless proofs in mock mode. */
export function fixtureProof(hash) {
  fixtures ??= reviveBig(readFileSync(new URL('../test/fixtures/evidence.json', import.meta.url), 'utf8')).cases;
  const c = fixtures.find((x) => x.hash.toLowerCase() === String(hash).toLowerCase());
  if (!c) return null;
  const p = classifyEvidence(c.evidence);
  return { ...p, text: renderProof(p), fixtureNote: c.note };
}
export function fixtureHashes() {
  fixtures ??= reviveBig(readFileSync(new URL('../test/fixtures/evidence.json', import.meta.url), 'utf8')).cases;
  return fixtures.map((c) => ({ hash: c.hash, note: c.note, expected: c.expected }));
}
