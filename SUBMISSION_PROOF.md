# Submission Boundary & Fee Attribution Proof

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
