#!/usr/bin/env node
// npm run verify-evidence [-- --json] [-- --file evidence/whopays-boundaries.json] [-- --debug]
// Re-proves every boundary transaction recorded in evidence/whopays-boundaries.json from the chain, with no keys,
// and compares outcome, who paid, type, status, gas, fee, budget charged and the A/B/C quotas at block N-1 and N.
// Exit codes: 0 everything matches · 1 a mismatch or a bad evidence file · 4 RPC or network failure.
import { existsSync, readFileSync } from 'node:fs';
import { createWhoPaysClient, safeLog, toJson } from '../src/index.js';
import { verifyEvidence } from '../src/verifyEvidence.js';
import { EXIT, UsageError, reportCliError } from '../src/cliErrors.js';

const argv = process.argv.slice(2);
const i = argv.indexOf('--file');
const file = i === -1 ? 'evidence/whopays-boundaries.json' : argv[i + 1];
const json = argv.includes('--json');
let client = null;

try {
  if (!file || !existsSync(file)) throw new UsageError(`Evidence file not found: ${file}`);
  let evidence;
  try {
    evidence = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new UsageError(`${file} is not valid JSON.`);
  }
  if (!evidence.broadcast) throw new UsageError(`${file} is a preview, not a broadcast run: there are no transactions to verify.`);
  client = createWhoPaysClient();
  if (!json) {
    safeLog(`WhoPays verify-evidence: re-proving ${file} from the chain (no keys, read-only)`);
    safeLog(`RPC: ${client.isPublicRpc ? 'public https://atlantic.dplabs-internal.com' : 'your custom RPC (URL hidden)'} · evidence generated ${evidence.generatedAt}\n`);
  }
  const res = await verifyEvidence(client, evidence, {
    onStep: (r) => {
      if (json) return;
      safeLog(`${r.ok ? 'MATCH   ' : 'MISMATCH'} ${r.id.padEnd(3)} (${r.boundary}) ${r.txHash.slice(0, 12)}… ${r.outcome}, paid by ${r.whoPaid} · ${r.checks.filter((c) => c.ok).length}/${r.checks.length} checks`);
      for (const c of r.checks.filter((x) => !x.ok)) safeLog(`           ✗ ${c.name}: recorded ${c.recorded}, chain now ${c.now}`);
    },
  });
  if (json) safeLog(toJson(res));
  else {
    safeLog(`\nAccount B control: ${res.bControl.txHash} · canonical: ${res.bControl.isCanonical ? 'yes' : 'NO'} · sent by B: ${res.bControl.senderIsB ? 'yes' : 'NO'}`);
    safeLog(`Steps matched: ${res.matched} · recorded verdict allPassed: ${res.recordedVerdict?.allPassed}`);
    safeLog(res.allMatched ? 'RESULT: ALL EVIDENCE MATCHES THE CHAIN' : 'RESULT: MISMATCH (see the lines marked ✗ above)');
  }
  process.exitCode = res.allMatched ? EXIT.OK : EXIT.USAGE;
} catch (err) {
  reportCliError(err, { client, debug: argv.includes('--debug') });
}
