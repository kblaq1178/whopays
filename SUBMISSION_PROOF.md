# WhoPays: Submission Proof

**Main proof: WhoPays' own run.** `npm run boundaries -- --broadcast` uses WhoPays to predict, send and prove every step. All 7 predictions matched on-chain (`allPassed: true`). Full table: [evidence/BOUNDARIES.md](evidence/BOUNDARIES.md). Raw data: [evidence/whopays-boundaries.json](evidence/whopays-boundaries.json). Write-up: [docs/FEE_ATTRIBUTION.md](docs/FEE_ATTRIBUTION.md).

| Step | Boundary | Result | Tx |
| --- | --- | --- | --- |
| Account B control, `run(1)` | Control | Sponsored, B paid 0 | [0xfee9fd80…](https://atlantic.pharosscan.xyz/tx/0xfee9fd80507282bd1948c8fef95c967ad6eb43706b43fa1faeb90f3e30898066) |
| C spoofs A's identity | A | Declined, C paid, no quota touched | [0xb21a56f0…](https://atlantic.pharosscan.xyz/tx/0xb21a56f08be65200458fd69bd4b0ee607efdeedcb1b56afcd97d661ec2bd2b2c) |
| A sends value = 1 wei | A | Declined (NonZeroValue) | [0xda849deb…](https://atlantic.pharosscan.xyz/tx/0xda849deb1cf6d386fd8285a1c2561a8492b358a6f502104c747d4827dd8684c4) |
| A sets gasLimit to 300001 | A | Declined (GasLimitTooHigh) | [0x54f57d97…](https://atlantic.pharosscan.xyz/tx/0x54f57d97e1fe435c6436f73d7375c9a6ec4e499334434559c34bf58e5fdc8e93) |
| A `run(0)` approved, then reverts | B | Payer paid gas, A's quota −0.0000641724 (kit sizing: −0.0015) | [0x362dce83…](https://atlantic.pharosscan.xyz/tx/0x362dce83702c3821f5eff65ef3b858c6dfe3d4709037051e2e428610762bf7d9) |
| A calls `willPay` directly, claiming B | B | Self-paid, all budgets untouched | [0xdca8471e…](https://atlantic.pharosscan.xyz/tx/0xdca8471ee10280377364f26218ec79076cfbe3a28e148b6b87e0accada8dd2f8) |
| A clean `run(1)` | B | Sponsored, A paid 0 | [0x65b7c02d…](https://atlantic.pharosscan.xyz/tx/0x65b7c02dd17ca4ae398d6efe60646ab42ce9e4971ec3a1b6e1de989b673cd218) |

Reproduce with any fresh, granted A/B/C accounts:

```bash
git clone https://github.com/kblaq1178/whopays.git && cd whopays
npm ci && cp .env.example .env   # fill in PRIVATE_KEY_A/B/C locally; never commit .env
npm test
npm run boundaries               # read-only preview
npm run boundaries -- --broadcast
```

---

## Cross-check: the starter kit's own katas on the same accounts


- **Environment**: Pharos Atlantic Testnet (Chain ID `688689`)
- **Secret Scan**: Passed configured-key and assignment checks
- **Attribution Method**: Per-transaction `0x53` envelope, `receipt.gasUsed * effectiveGasPrice`, sender balance delta, and decoded Payer policy logs (independent of shared Vault balance noise).

## Confirmed On-Chain Transactions

| Step / Boundary | Type | Receipt Status | Sender | Actual Gas Fee | Fee Bearer | Explorer Link |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `01-identity-and-call-isolation/cSpoofAttempt` | `0x53` | REVERTED (0x0) | `0x61A7050b...` | `0.00002912 PROS` | Sender (0x61A7050b50E84D25f26d70aBB13a7F1875013Ad2) | [0x77d800da46...](https://atlantic.pharosscan.xyz/tx/0x77d800da46ff9585b0f77ddc04f6717e27bbe10b36626f73957db2bee8bc33bf) |
| `01-identity-and-call-isolation/aTamperAttempt` | `0x53` | REVERTED (0x0) | `0x28a1dEb4...` | `0.000027399 PROS` | Sender (0x28a1dEb4596ad7c1de1f8b8a7CC5b8c175Cf4BF8) | [0xa2211fd053...](https://atlantic.pharosscan.xyz/tx/0xa2211fd05366bdcbb8e2eade181b4be29d76f37234fa8ba45edefe9129cd9f01) |
| `01-identity-and-call-isolation/bControlAttempt` | `0x53` | SUCCESS (0x1) | `0xd0887Ed0...` | `0.000034266 PROS` | Payer (0xfa219F1493D5ee63cEbC266327E40F0A299D431B) via SponsorRegistry | [0xe9fc36bc3d...](https://atlantic.pharosscan.xyz/tx/0xe9fc36bc3d02fbe676cabb668f953efdd817ead35dc4dc0a9978126ab901fa56) |
| `02-revert-and-ledger-forensics/aRevertStep` | `0x53` | REVERTED (0x0) | `0x28a1dEb4...` | `0.000034233 PROS` | Payer (0xfa219F1493D5ee63cEbC266327E40F0A299D431B) via SponsorRegistry | [0x681ae34c98...](https://atlantic.pharosscan.xyz/tx/0x681ae34c989b89e531fcaab2d6e02c14079fed3f045d4f26a700779b50115602) |
| `02-revert-and-ledger-forensics/aDirectWillPayStep` | `0x2` | SUCCESS (0x1) | `0x28a1dEb4...` | `0.00002995 PROS` | Sender (0x28a1dEb4596ad7c1de1f8b8a7CC5b8c175Cf4BF8) | [0xb18ad280a8...](https://atlantic.pharosscan.xyz/tx/0xb18ad280a85f1c154ebbab728d28b76d470066c58750df8fc256de66847cd2c9) |

## Reproduction Commands

```bash
cp .env.example .env   # Reviewer populates held-back A / B / C test keys
npm ci
./lab preflight
npm run challenge:01 -- --broadcast
npm run challenge:02 -- --broadcast
```
