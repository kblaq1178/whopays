# Fee attribution: who paid each transaction, and why

This write-up covers the "Build Gasless on Pharos" requirement to explain the results using balances, receipts and settlement evidence. Every number below comes from Pharos Atlantic (chain 688689), from transactions sent by the project's challenge accounts A, B and C.

## Method

WhoPays `prove(txHash)` attributes a fee using independent evidence lines, and it says how many of them agree (`proven`, `likely` or `inconclusive`):

1. **Transaction type** (`receipt.type`). Only a `0x53` transaction can be paid by a sponsor. In a type `0x2` transaction, the sender always pays.
2. **Actual fee = `receipt.gasUsed × receipt.effectiveGasPrice`.** This is the gas that someone really paid.
3. **Sender balance delta, block N-1 → N** (`eth_getBalance` at both heights, where N is the receipt's block). A delta of 0 means the sponsor paid. A delta of exactly `−fee` means the sender paid. WhoPays only uses this line when the sender has no other transaction in block N, and it checks that.
4. **Payer settlement log.** ChallengeSponsor emits `QuotaReserved(sender, nonce, reservedWei, remainingWei)` only when `willPay` approves, and the event survives a target revert. If the log is missing on a `0x53` sent to this sponsor, the sponsor declined.
5. **Quota readings at block heights.** WhoPays reads `remainingBudgetWei(A)`, `(B)` and `(C)` at N-1 and at N. An approval lowers the sender's quota by exactly `reservedWei = gasLimit × maxFeePerGas`. A decline leaves every quota unchanged, and so does a direct call.

**Why vault deltas alone aren't used.** The SponsorRegistry locked balance is one shared pool. Every participant's sponsored transactions draw from it, and several can land in the same block. Its change in block N mixes other participants' fees with this project's, so it can't tell you who paid for a specific transaction. WhoPays reports it as *context only* and never uses it as proof. The guide says the same: "Changes in the shared vault balance alone are not sufficient attribution evidence."

## Initial snapshots

- **WhoPays run:** `npm run boundaries -- --broadcast` records the wallet balance, nonce, quota and `granted` flag for A, B and C at a start block and an end block. These are in `evidence/whopays-boundaries.json` (`snapshots.start` / `snapshots.end`) and tabled in [evidence/BOUNDARIES.md](../evidence/BOUNDARIES.md). Every step also records all three quotas at its own N-1 and N.
- **Later state, for reference:** the snapshot numbers are as of their stated blocks. As of block 34491346 (Dec 12, 2026), A's quota is 0.0180507932 PROS after one later sponsored send from A outside the boundary run; B is unchanged at 0.0094010576 and C at 0. `npm run monitor` shows the live values.
- **Kit cross-check run (Dec 11, 2026):** the starting quotas were A 0.0197433104, B 0.01 and C 0 (C was never granted). Wallets were about 0.0199–0.01998 PROS each. Sources: `evidence/challenge-01-isolation.json` (`quotaStart`, `quotaEnd`) and the per-step `snapshotBefore`/`snapshotAfter` in `evidence/challenge-0*.json` and `evidence/b-control.json`.

## Results: kit cross-check run (Dec 11, 2026)

> **Cross-check only.** The submission's Account B control is [0xfee9fd80…8066](https://atlantic.pharosscan.xyz/tx/0xfee9fd80507282bd1948c8fef95c967ad6eb43706b43fa1faeb90f3e30898066), sent by the WhoPays run below. The kit-run control `0xe9fc36bc…fa56` in this table is an earlier, independent cross-check. Details: [evidence/KIT_CROSSCHECK.md](../evidence/KIT_CROSSCHECK.md).

These were produced by the starter kit's katas on the project's accounts. WhoPays `prove` independently reaches the same attribution for each hash.

| Tx | What | Type · status | gasUsed × price = fee | Sender Δ (N-1→N) | Payer log | Quota movement | Fee paid by | Why |
|---|---|---|---|---|---|---|---|---|
| [0x77d800da…](https://atlantic.pharosscan.xyz/tx/0x77d800da46ff9585b0f77ddc04f6717e27bbe10b36626f73957db2bee8bc33bf) | C claims A's identity in `payerData` | 0x53 · 0x0 | 29,120 × 1 gwei = 0.00002912 | −0.00002912 | none | A, B, C unchanged | **C (sender)** | The sponsor declined (C has no budget; `payerData` can't borrow A's). The declined tx was still included, so the sender paid. |
| [0xa2211fd0…](https://atlantic.pharosscan.xyz/tx/0xa2211fd05366bdcbb8e2eade181b4be29d76f37234fa8ba45edefe9129cd9f01) | A `run(1)` with `value = 1` | 0x53 · 0x0 | 27,399 × 1 gwei = 0.000027399 | −0.000027399 | none | A 0.0197433104 → 0.0197433104 | **A (sender)** | NonZeroValue decline. The tampered call didn't touch A's quota. |
| [0xe9fc36bc…](https://atlantic.pharosscan.xyz/tx/0xe9fc36bc3d02fbe676cabb668f953efdd817ead35dc4dc0a9978126ab901fa56) | Kit-run B control (cross-check), `run(1)` | 0x53 · 0x1 | 34,266 × 1 gwei = 0.000034266 | 0 | QuotaReserved 0.00053477 | B 0.01 → 0.00946523 | **Sponsor** | Approved. B paid 0, and B's quota dropped by exactly its own reserve (53,477 × 10 gwei). |
| [0x681ae34c…](https://atlantic.pharosscan.xyz/tx/0x681ae34c989b89e531fcaab2d6e02c14079fed3f045d4f26a700779b50115602) | A `run(0)` (approved, then app revert) | 0x53 · 0x0 | 34,233 × 1 gwei = 0.000034233 | 0 | QuotaReserved 0.0015 | A 0.0197433104 → 0.0182433104 | **Sponsor** | Approved, then `ZeroInput()` reverted. The payer paid the gas, and the full reserve (150,000 × 10 gwei) left A's quota. |
| [0xb18ad280…](https://atlantic.pharosscan.xyz/tx/0xb18ad280a85f1c154ebbab728d28b76d470066c58750df8fc256de66847cd2c9) | A calls `willPay` directly | 0x2 · 0x1 | 29,950 × 1 gwei = 0.00002995 | −0.00002995 | none | A unchanged (0.0182433104) | **A (sender)** | A normal transaction: the sender pays its own gas, and `willPay` returned false, so no budget moved. |

B's quota did not change while A was reverting, tampering and calling directly (0.00946523 before and after A's steps).

## Results: WhoPays run (`npm run boundaries -- --broadcast`)

The table below is regenerated by the script after each broadcast. The full version, with snapshots and the `allPassed` verdict, is in [evidence/BOUNDARIES.md](../evidence/BOUNDARIES.md). Each row shows WhoPays' **prediction before signing** next to the **proven on-chain outcome**.

<!-- WHOPAYS:BOUNDARIES:START (generated by `npm run boundaries -- --broadcast`; do not edit by hand) -->

Run of 2026-12-11T19:35:30.610Z (UTC), accounts A `0x28a1…4BF8`, B `0xd088…2265`, C `0x61A7…3Ad2`. Result: **all passed**, predictions matched 7/7. Full table and snapshots: [evidence/BOUNDARIES.md](../evidence/BOUNDARIES.md).

| # | Step | Sender | WhoPays predicted | On-chain outcome | Matched | Tx | Type · status | gasUsed × price = fee | Fee paid by | Sender Δ | Quota A | Quota B | Quota C | Pass |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | a1: C claims A's identity in payerData | C | DECLINED (InsufficientBudget) | DECLINED_SENDER_PAID | ✅ | [0xb21a56f0…](https://atlantic.pharosscan.xyz/tx/0xb21a56f08be65200458fd69bd4b0ee607efdeedcb1b56afcd97d661ec2bd2b2c) | 0x53 · failed (0x0) | 29120 × 1 gwei = 0.00002912 PROS | sender | -0.00002912 PROS | unchanged | unchanged | unchanged | ✅ |
| 2 | b1: A run(0): sponsor approves, app reverts | A | WILL_FAIL (Approved) | SPONSORED_TARGET_REVERTED | ✅ | [0x362dce83…](https://atlantic.pharosscan.xyz/tx/0x362dce83702c3821f5eff65ef3b858c6dfe3d4709037051e2e428610762bf7d9) | 0x53 · failed (0x0) | 34233 × 1 gwei = 0.000034233 PROS | sponsor | 0 | −0.0000641724 PROS | unchanged | unchanged | ✅ |
| 3 | a2: A tampers with the call: value = 1 wei | A | DECLINED (NonZeroValue) | DECLINED_SENDER_PAID | ✅ | [0xda849deb…](https://atlantic.pharosscan.xyz/tx/0xda849deb1cf6d386fd8285a1c2561a8492b358a6f502104c747d4827dd8684c4) | 0x53 · failed (0x0) | 27399 × 1 gwei = 0.000027399 PROS | sender | -0.000027399 PROS | unchanged | unchanged | unchanged | ✅ |
| 4 | b2: A calls willPay directly (self-paid type 0x2), claiming to be B | A | YOU_PAY | SELF_PAID_SUCCESS | ✅ | [0xdca8471e…](https://atlantic.pharosscan.xyz/tx/0xdca8471ee10280377364f26218ec79076cfbe3a28e148b6b87e0accada8dd2f8) | 0x2 · success (0x1) | 28720 × 1 gwei = 0.00002872 PROS | sender | -0.00002872 PROS | unchanged | unchanged | unchanged | ✅ |
| 5 | a3: A asks for gasLimit 300001 (sponsor cap 300000) | A | DECLINED (GasLimitTooHigh) | DECLINED_SENDER_PAID | ✅ | [0x54f57d97…](https://atlantic.pharosscan.xyz/tx/0x54f57d97e1fe435c6436f73d7375c9a6ec4e499334434559c34bf58e5fdc8e93) | 0x53 · failed (0x0) | 28318 × 1 gwei = 0.000028318 PROS | sender | -0.000028318 PROS | unchanged | unchanged | unchanged | ✅ |
| 6 | b3: A clean run(1), sponsored | A | SPONSORED (Approved) | SPONSORED_SUCCESS | ✅ | [0x65b7c02d…](https://atlantic.pharosscan.xyz/tx/0x65b7c02dd17ca4ae398d6efe60646ab42ce9e4971ec3a1b6e1de989b673cd218) | 0x53 · success (0x1) | 34266 × 1 gwei = 0.000034266 PROS | sponsor | 0 | −0.0000641724 PROS | unchanged | unchanged | ✅ |
| 7 | ctl: Account B control: clean run(1), sponsored | B | SPONSORED (Approved) | SPONSORED_SUCCESS | ✅ | [0xfee9fd80…](https://atlantic.pharosscan.xyz/tx/0xfee9fd80507282bd1948c8fef95c967ad6eb43706b43fa1faeb90f3e30898066) | 0x53 · success (0x1) | 34266 × 1 gwei = 0.000034266 PROS | sponsor | 0 | unchanged | −0.0000641724 PROS | unchanged | ✅ |

**Revert cost (b1).** The payer paid 0.000034233 PROS of real gas, but A's quota dropped by the full reserve, 0.0000641724 PROS (gasLimit × maxFee). WhoPays sized that reserve from the matching successful run(1) (its sponsored eth_estimateGas +20%, 53,477 gas) at the block base fee +20% (1.2 gwei). The starter kit's fallback sizing for a call it cannot estimate (150000 gas × eth_gasPrice 10 gwei) would reserve 0.0015 PROS for the same revert, about 23.3× more. The gap comes from those two sizing inputs (gas limit and fee cap), not from a different protocol rule: the real gas paid is the same either way.

<!-- WHOPAYS:BOUNDARIES:END -->

## Expected protocol behavior vs discrepancy

The guide asks participants to separate expected protocol behavior from real discrepancies. All of the following are **expected**, documented behavior. None of them is a vulnerability:

| Observation | Expected? | Why |
|---|---|---|
| An approved `0x53` whose target reverts still consumes quota, and the payer pays the gas | **Expected** | The guide says that "an application-level revert still consumes sponsor quota and charges gas to the payer". `willPay` runs and reserves before the target executes, and a target revert doesn't undo the reservation. |
| A declined `0x53` that is included charges the **sender** | **Expected** | The guide says that "a rejected transaction that is included on-chain may charge gas to the sender". The sender pays `gasUsed × price` (about 27–30k gas), not the gas limit. |
| The quota drops by `gasLimit × maxFeePerGas`, far more than the real fee (for example, 0.0015 reserved vs 0.000034 paid) | **Expected accounting** | ChallengeSponsor reserves the upfront worst case, and the unused part isn't refunded to the quota. This is the waste WhoPays targets: its gas sizing (estimate + 20%) and fee cap (base fee + 20%, not `eth_gasPrice`) cut the reserve for the same revert from 0.0015 to 0.0000641724, about 23× less. It also flags `WILL_FAIL` before you sign. |
| A direct `willPay` call can't spend another account's budget | **Expected** | `willPay` returns false unless `ctx.sender == msg.sender`. From the contract source: a direct caller whose context describes *itself* and passes the policy would reserve its **own** budget. That is a caller spending its own legitimate quota, which the guide says is not a vulnerability. We did not exercise it. |
| `payerData` can't make the sponsor charge another account | **Expected** | ChallengeSponsor budgets by `ctx.sender` (the recovered signer) and ignores `payerData`. |

**Discrepancies found: none.** In every transaction above, the evidence lines agree: the type, `gasUsed × effectiveGasPrice`, the sender delta at N-1→N, the payer log, and the quota at N-1→N. Every quota change equals the logged `reservedWei` exactly, and no quota moved on a decline or a direct call. If a future run shows a quota moving on a declined step, or a sender delta that matches neither 0 nor `−fee`, `npm run boundaries` marks that step `FAIL` and `prove` marks it `INCONCLUSIVE` rather than guessing.
