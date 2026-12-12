# WhoPays: Submission Proof

Build Gasless on Pharos, Track 2 (Preflight Guard / Monitor, SDK or CLI). Pharos Atlantic testnet, chain ID `688689`. Sponsor: ChallengeSponsor `0xfa219F1493D5ee63cEbC266327E40F0A299D431B`. Target: ReferenceApp `0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983`.

## Account B control

**[0xfee9fd80507282bd1948c8fef95c967ad6eb43706b43fa1faeb90f3e30898066](https://atlantic.pharosscan.xyz/tx/0xfee9fd80507282bd1948c8fef95c967ad6eb43706b43fa1faeb90f3e30898066)**: B (`0xd0887Ed0876c1e9f9f6561E723baEEfeb76b2265`) sends a clean `run(1)` as type `0x53`. Status `0x1`, B paid 0, and B's quota dropped by exactly its own reserve (0.0000641724 PROS), from 0.00946523 to 0.0094010576 PROS between blocks 34440367 and 34440368.

## Boundary evidence: WhoPays' own run

`npm run boundaries -- --broadcast` uses WhoPays to predict each step before signing, send it, then prove who paid from the receipt, the sender's balance at block N-1 vs N, the decoded `QuotaReserved` payer log, and the A/B/C quotas at N-1 and N. All 7 predictions matched on-chain (`allPassed: true`). Full table and snapshots: [evidence/BOUNDARIES.md](evidence/BOUNDARIES.md). Raw data: [evidence/whopays-boundaries.json](evidence/whopays-boundaries.json). Log: [evidence/whopays-boundaries-log.txt](evidence/whopays-boundaries-log.txt). Write-up: [docs/FEE_ATTRIBUTION.md](docs/FEE_ATTRIBUTION.md).

| Step | Boundary | Result | Tx |
| --- | --- | --- | --- |
| C spoofs A's identity in `payerData` | A | Declined (InsufficientBudget), C paid its own gas, no quota touched | [0xb21a56f0…](https://atlantic.pharosscan.xyz/tx/0xb21a56f08be65200458fd69bd4b0ee607efdeedcb1b56afcd97d661ec2bd2b2c) |
| A sends `value = 1` wei | A | Declined (NonZeroValue), A paid its own gas, no quota touched | [0xda849deb…](https://atlantic.pharosscan.xyz/tx/0xda849deb1cf6d386fd8285a1c2561a8492b358a6f502104c747d4827dd8684c4) |
| A sets gasLimit to 300,001 (cap 300,000) | A | Declined (GasLimitTooHigh), A paid gasUsed (28,318), not gasLimit | [0x54f57d97…](https://atlantic.pharosscan.xyz/tx/0x54f57d97e1fe435c6436f73d7375c9a6ec4e499334434559c34bf58e5fdc8e93) |
| A `run(0)`: approved, then the app reverts | B | Payer paid the gas (0.000034233 PROS), A paid 0, A's quota −0.0000641724 (the full reserve) | [0x362dce83…](https://atlantic.pharosscan.xyz/tx/0x362dce83702c3821f5eff65ef3b858c6dfe3d4709037051e2e428610762bf7d9) |
| A calls `willPay` directly (type `0x2`), claiming to be B | B | Self-paid, `willPay` returned false, all budgets untouched | [0xdca8471e…](https://atlantic.pharosscan.xyz/tx/0xdca8471ee10280377364f26218ec79076cfbe3a28e148b6b87e0accada8dd2f8) |
| A clean `run(1)` | B | Sponsored, A paid 0, A's quota −0.0000641724 (its own reserve only) | [0x65b7c02d…](https://atlantic.pharosscan.xyz/tx/0x65b7c02dd17ca4ae398d6efe60646ab42ce9e4971ec3a1b6e1de989b673cd218) |
| **B clean `run(1)` (control)** | control | Sponsored, B paid 0, B's quota −0.0000641724 | [0xfee9fd80…](https://atlantic.pharosscan.xyz/tx/0xfee9fd80507282bd1948c8fef95c967ad6eb43706b43fa1faeb90f3e30898066) |

On the approved-then-reverted step, WhoPays reserved 0.0000641724 PROS: the matching `run(1)` estimate +20% (53,477 gas) at the block base fee +20% (1.2 gwei). The kit's fallback for a call it can't estimate (150,000 gas at `eth_gasPrice` 10 gwei) reserves 0.0015 PROS for the same revert, about 23× more. The difference comes from those two sizing inputs; the real gas paid is the same.

Snapshot quotas are as of their stated blocks (start 34440199, end 34440385). A's quota was 0.0181149656 at the end of the run and is 0.0180507932 as of block 34491346, after one later sponsored send outside the run.

## Reproducible preflight decisions (no transactions)

[evidence/preflight-cases.json](evidence/preflight-cases.json) records the inputs, verdict and reason for each edge case, labeled `live` (real reads on the public RPC at a stated block) or `mock` (WhoPays' in-memory chain, for sponsor states the live sponsor is not in). Regenerate it with `npm run preflight-cases`.

| Case | Source | Verdict | Reason |
| --- | --- | --- | --- |
| C, never granted, asks for a sponsored `run(1)` | live | DECLINED | InsufficientBudget; never granted a budget |
| A's budget nearly used up, request padded (150,000 gas at 10 gwei) | mock | DECLINED | InsufficientBudget, with trim, lower-fee and right-size-to-fit advice |
| A's budget completely spent | mock | DECLINED | InsufficientBudget; no budget left |
| `run(1)` sent to a different address than ReferenceApp | live | DECLINED | WrongTarget |
| ReferenceApp `ping()` instead of `run(uint256)` | live | DECLINED | WrongSelector |
| Sponsor has a pending SponsorRegistry withdrawal | mock | BLOCKED | TX_SPONSOR_WITHDRAW_PENDING |
| Sponsor locked at 399 PROS with a 20 gwei cap | mock | BLOCKED | Below the estimated 400 PROS water level |
| A right-sized `run(1)` from A today | live | SPONSORED | Approved, with a near-water-level warning |
| RPC unreachable | simulated outage | no verdict | One-line error, CLI exit code 4 |

## Verify it yourself

No keys are needed to check the evidence:

```bash
git clone https://github.com/kblaq1178/whopays.git && cd whopays
npm ci
npm test                  # offline unit tests
npm run scan              # secret scan
npm run verify-evidence   # re-proves all 7 txs above from the public RPC against evidence/whopays-boundaries.json
npm run monitor           # live ChallengeSponsor pool vs water level, and the A/B/C budgets
node bin/whopays.mjs prove 0xfee9fd80507282bd1948c8fef95c967ad6eb43706b43fa1faeb90f3e30898066
```

To re-run the boundaries with any fresh, granted A/B/C accounts (this sends transactions):

```bash
cp .env.example .env              # fill in PRIVATE_KEY_A/B/C locally; never commit .env
npm run boundaries                # read-only preview; writes only to the git-ignored reports/ folder
npm run boundaries -- --broadcast # sends the 7 steps, proves each one, writes evidence/
```

No private keys, seed phrases or credentials are in this repository. `.env` is git-ignored, and `.env.example` has empty values only.

## Kit cross-check

The starter kit's own katas were also run on the same accounts before the WhoPays run, with their own earlier B control (`0xe9fc36bc…fa56`). That run is a cross-check, not the submission's proof: [evidence/KIT_CROSSCHECK.md](evidence/KIT_CROSSCHECK.md).
