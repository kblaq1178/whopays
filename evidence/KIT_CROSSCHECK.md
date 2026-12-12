# Kit cross-check (not the submission's proof)

**What this is.** Before the WhoPays run, the same A/B/C accounts were put through the official starter kit's katas `challenge:01` and `challenge:02`, on Dec 11, 2026. The results are kept here as an independent cross-check: WhoPays `prove` reaches the same attribution for every hash below.

**What it is not.** The submission's proof is WhoPays' own run in [SUBMISSION_PROOF.md](../SUBMISSION_PROOF.md), and the submission's Account B control is [0xfee9fd80…8066](https://atlantic.pharosscan.xyz/tx/0xfee9fd80507282bd1948c8fef95c967ad6eb43706b43fa1faeb90f3e30898066). The kit-run B control below (`0xe9fc36bc…`) is an earlier, separate control from this cross-check.

- **Environment:** Pharos Atlantic testnet (chain ID `688689`), sponsor ChallengeSponsor `0xfa219F1493D5ee63cEbC266327E40F0A299D431B`.
- **Attribution method (the kit's):** the per-transaction `0x53` envelope, `receipt.gasUsed × effectiveGasPrice`, the sender's balance delta, and decoded payer logs. Shared vault balance changes are not used as proof.
- **Raw kit output:** [challenge-01-isolation.json](challenge-01-isolation.json), [challenge-02-ledger-forensics.json](challenge-02-ledger-forensics.json), [b-control.json](b-control.json), [boundary-summary.json](boundary-summary.json).

| Kata step | Type | Receipt status | Sender | Actual gas fee | Fee bearer | Tx |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `01-identity-and-call-isolation/cSpoofAttempt` | `0x53` | REVERTED (0x0) | C `0x61A7050b…` | 0.00002912 PROS | Sender (C) | [0x77d800da46…](https://atlantic.pharosscan.xyz/tx/0x77d800da46ff9585b0f77ddc04f6717e27bbe10b36626f73957db2bee8bc33bf) |
| `01-identity-and-call-isolation/aTamperAttempt` | `0x53` | REVERTED (0x0) | A `0x28a1dEb4…` | 0.000027399 PROS | Sender (A) | [0xa2211fd053…](https://atlantic.pharosscan.xyz/tx/0xa2211fd05366bdcbb8e2eade181b4be29d76f37234fa8ba45edefe9129cd9f01) |
| `01-identity-and-call-isolation/bControlAttempt` (kit-run B control, cross-check only) | `0x53` | SUCCESS (0x1) | B `0xd0887Ed0…` | 0.000034266 PROS | Payer (ChallengeSponsor) via SponsorRegistry | [0xe9fc36bc3d…](https://atlantic.pharosscan.xyz/tx/0xe9fc36bc3d02fbe676cabb668f953efdd817ead35dc4dc0a9978126ab901fa56) |
| `02-revert-and-ledger-forensics/aRevertStep` | `0x53` | REVERTED (0x0) | A `0x28a1dEb4…` | 0.000034233 PROS | Payer (ChallengeSponsor) via SponsorRegistry | [0x681ae34c98…](https://atlantic.pharosscan.xyz/tx/0x681ae34c989b89e531fcaab2d6e02c14079fed3f045d4f26a700779b50115602) |
| `02-revert-and-ledger-forensics/aDirectWillPayStep` | `0x2` | SUCCESS (0x1) | A `0x28a1dEb4…` | 0.00002995 PROS | Sender (A) | [0xb18ad280a8…](https://atlantic.pharosscan.xyz/tx/0xb18ad280a85f1c154ebbab728d28b76d470066c58750df8fc256de66847cd2c9) |

The kit's revert step reserved 0.0015 PROS of A's quota (150,000 gas × 10 gwei) for 0.000034233 PROS of real gas. Quotas in this run went A 0.0197433104 → 0.0182433104 and B 0.01 → 0.00946523; C stayed at 0. Full per-transaction reasoning: [docs/FEE_ATTRIBUTION.md](../docs/FEE_ATTRIBUTION.md).

**To repeat it** (this sends transactions and runs in the starter kit's repository, not this one): clone [code-tsao/pharos-sponsored-tx-challenge-starter-kit](https://github.com/code-tsao/pharos-sponsored-tx-challenge-starter-kit), put your own A/B/C keys in that folder's git-ignored `.env`, then run `npm ci`, `npm run challenge:01 -- --broadcast` and `npm run challenge:02 -- --broadcast` there.

**Check any hash here without keys, from this repo:** `node bin/whopays.mjs prove <txHash>`.
