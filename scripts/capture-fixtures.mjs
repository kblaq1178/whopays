// Dev-only, READ-ONLY: snapshots real Atlantic evidence for the offline classifier tests.
// Sends nothing and needs no keys. Usage: node scripts/capture-fixtures.mjs
import { writeFileSync } from 'node:fs';
import { createWhoPaysClient } from '../src/rpc.js';
import { gatherEvidence } from '../src/prove.js';

const CASES = [
  ['0x037a27fb1322e98987038b65841f3d0fb72d1e30ca9584310e393f78e8508687', 'SPONSORED_SUCCESS', 'ChallengeSponsor run(1) approved (public kata evidence, Einju)'],
  ['0x1be2dc50de7bcc75f60346de61daa65b8c2016fabd7ef600c858dc64564a7ac6', 'SPONSORED_TARGET_REVERTED', 'ChallengeSponsor run(0): approved then ZeroInput revert (public kata evidence, Einju)'],
  ['0x3c8c63cfa64b78d09cdbe66442f4ef358638b80eef5112817c794d263db808d4', 'DECLINED_SENDER_PAID', 'ChallengeSponsor decline for an ungranted account (public kata evidence, Einju)'],
  ['0x5551c2e10a0c4daa9368ada1c0b44f34414bf4de58affb11264588c1e2693043', 'SELF_PAID_SUCCESS', 'Normal type-2 tx (public kata evidence, Einju)'],
  ['0x5a4918b0bf017ce40f3988239530f17074b67564b0e8afc27047f587a69e8c7b', 'SPONSORED_SUCCESS', "Kehinde's warmup: FaucetSponsor approved"],
  ['0xceb85f7688e8df2a5d962f3806f30a5c5357d527d0c685f872032018b89028d2', 'DECLINED_SENDER_PAID', "Kehinde's warmup: TargetedSponsor declined, sender charged 33,124 gas"],
];

const c = createWhoPaysClient();
const out = [];
for (const [hash, expected, note] of CASES) {
  const evidence = await gatherEvidence(c, hash);
  out.push({ hash, expected, note, evidence });
  console.log('captured', hash.slice(0, 12), expected);
}
const ser = JSON.stringify({ capturedAt: new Date().toISOString(), rpc: c.rpcUrl, cases: out }, (_, v) => (typeof v === 'bigint' ? { $big: v.toString() } : v), 2);
writeFileSync('test/fixtures/evidence.json', ser + '\n');
console.log(`wrote ${out.length} cases, ${c.callCount()} RPC calls`);
