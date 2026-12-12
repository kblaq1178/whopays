// Friendly one-line errors for the CLI scripts. No stack traces unless --debug, and never a custom RPC URL
// (it may embed an API key). Exit codes: 1 = bad input or usage, 4 = RPC or network failure.
import { assertNoSecrets } from './safety.js';

export const EXIT = Object.freeze({ OK: 0, USAGE: 1, WARN: 2, BLOCKED: 3, RPC: 4 });

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

const HASH_RE = /^0x[0-9a-fA-F]{64}$/;
export const isTxHash = (h) => HASH_RE.test(String(h ?? ''));

function rpcLabel(client) {
  if (!client) return 'the RPC';
  if (client.mock) return 'the mock chain';
  return client.isPublicRpc ? 'the public RPC (atlantic.dplabs-internal.com)' : 'your custom RPC (URL hidden)';
}

function chainOf(err) {
  const out = [];
  for (let e = err, i = 0; e && i < 8; e = e.cause, i++) out.push(e);
  return out;
}

/** Maps any error to { message, exitCode }. */
export function friendlyError(err, client) {
  const chain = chainOf(err);
  const names = chain.map((e) => e?.name ?? '').join(' ');
  const text = chain.map((e) => String(e?.shortMessage ?? e?.message ?? '')).join(' | ');
  if (err?.name === 'UsageError') return { message: err.message, exitCode: EXIT.USAGE };
  if (err?.name === 'SecretLeakError') return { message: err.message, exitCode: EXIT.USAGE };
  if (/InvalidAddressError/.test(names)) {
    const m = text.match(/Address "([^"]{0,60})/);
    return { message: `Invalid address${m ? ` "${m[1]}"` : ''}: expected 0x followed by 40 hex characters.`, exitCode: EXIT.USAGE };
  }
  if (/expected Pharos Atlantic/.test(text)) return { message: `Wrong network: ${(text.match(/RPC is on chain \d+, expected Pharos Atlantic \d+/) ?? ['the RPC is not Pharos Atlantic'])[0]}. Check PHAROS_RPC_URL.`, exitCode: EXIT.RPC };
  if (/TimeoutError|timed out|took too long/i.test(names + text)) return { message: `Could not reach ${rpcLabel(client)}: the request timed out. Check your connection, or set PHAROS_RPC_URL to another Atlantic RPC.`, exitCode: EXIT.RPC };
  if (/HttpRequestError|fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|socket/i.test(names + text)) {
    const status = chain.find((e) => e?.status)?.status;
    return { message: `Could not reach ${rpcLabel(client)}${status ? ` (HTTP ${status})` : ''}. Check your connection, or set PHAROS_RPC_URL to another Atlantic RPC (the public one allows 500 requests per 5 minutes).`, exitCode: EXIT.RPC };
  }
  if (/RpcError|InvalidParams|LimitExceeded|RpcRequestError/.test(names)) {
    return { message: `${rpcLabel(client)} rejected the request: ${String(err.shortMessage ?? err.message).split('\n')[0].slice(0, 160)}`, exitCode: EXIT.RPC };
  }
  return { message: `Error: ${String(err?.shortMessage ?? err?.message ?? err).split('\n')[0].slice(0, 200)}`, exitCode: EXIT.USAGE };
}

/** Prints the friendly message (and the stack with --debug) to stderr and sets the exit code. */
export function reportCliError(err, { client, debug = false } = {}) {
  const { message, exitCode } = friendlyError(err, client);
  let line = `whopays: ${message}${debug ? '' : ' (add --debug for details)'}`;
  let stack = debug ? String(err?.stack ?? err) : '';
  // Never echo a custom RPC URL or a key, even in debug output.
  if (client && !client.isPublicRpc && client.rpcUrl && !client.mock) stack = stack.split(client.rpcUrl).join('<custom RPC URL hidden>');
  try {
    assertNoSecrets(line + stack, 'print this error');
  } catch {
    line = 'whopays: an error occurred, but its text contained a secret, so it was not printed.';
    stack = '';
  }
  process.stderr.write(`${line}\n${stack ? `${stack}\n` : ''}`);
  process.exitCode = exitCode;
  return exitCode;
}
