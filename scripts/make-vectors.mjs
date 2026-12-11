// Dev-only: regenerates test/fixtures/vectors.json from the OFFICIAL starter-kit encoder
// (lib/sponsored_tx.js, ethers). Uses throwaway keys generated in memory; keys are never written.
// Usage: KIT_DIR=../pharos-sponsored-tx-challenge-starter-kit node scripts/make-vectors.mjs
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const KIT = path.resolve(process.env.KIT_DIR || '../pharos-sponsored-tx-challenge-starter-kit');
const kit = (await import(pathToFileURL(path.join(KIT, 'lib/sponsored_tx.js')))).default;
const { ethers } = await import(pathToFileURL(path.join(KIT, 'node_modules/ethers/lib.esm/index.js')));

const CS = '0xfa219F1493D5ee63cEbC266327E40F0A299D431B';
const APP = '0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983';
const run = (n) => '0xa444f5e9' + n.toString(16).padStart(64, '0');

const vectors = [];
let needR = true, needS = true, i = 0;
while (vectors.length < 24 || needR || needS) {
  i++;
  const w = ethers.Wallet.createRandom();
  const variant = i % 6;
  const fields = {
    chainId: 688689n,
    nonce: BigInt(i % 5 === 0 ? 0 : i * 7),
    maxPriorityFeePerGas: variant === 3 ? 1n : 0n,
    maxFeePerGas: variant === 1 ? 20_000_000_000n : 1_200_000_000n,
    gasLimit: BigInt(30000 + i * 13),
    to: APP,
    value: variant === 2 ? 1n : 0n,
    data: variant === 4 ? run(0) : run(i),
    accessList: variant === 5 ? [{ address: CS, storageKeys: ['0x01'] }] : [],
    payer: CS,
    payerData: variant === 3 ? '0xbeef' : '0x',
  };
  const signed = kit.signSponsoredTransaction(w, fields);
  const dec = kit.decodeSponsoredTransaction(signed.raw);
  const fieldsRlp = ethers.decodeRlp('0x' + signed.raw.slice(4));
  const rShort = fieldsRlp[12].length < 66;
  const sShort = fieldsRlp[13].length < 66;
  const keep = vectors.length < 24 || (needR && rShort) || (needS && sShort);
  if (!keep) continue;
  if (rShort) needR = false;
  if (sShort) needS = false;
  vectors.push({
    note: rShort ? 'r has a leading zero byte (must be stripped)' : sShort ? 's has a leading zero byte (must be stripped)' : `variant ${variant}`,
    fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, typeof v === 'bigint' ? v.toString() : v])),
    digest: kit.senderDigest(fields, ethers.getBytes(fields.payerData)),
    raw: signed.raw,
    hash: signed.hash,
    sender: dec.sender,
  });
}
const out = path.resolve('test/fixtures/vectors.json');
writeFileSync(out, JSON.stringify({ source: 'pharos-sponsored-tx-challenge-starter-kit lib/sponsored_tx.js', count: vectors.length, vectors }, null, 2) + '\n');
console.log(`wrote ${vectors.length} vectors to ${out} after ${i} tries`);
