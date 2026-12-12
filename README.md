# WhoPays

**Know who pays before you send. Prove who paid after.**

## Judge in 60 seconds (no keys)

Node.js 18 or newer. Nothing below needs a private key or sends a transaction.

```bash
git clone https://github.com/kblaq1178/whopays.git && cd whopays
npm ci
npm test                  # offline unit tests (network disabled inside the tests)
npm run scan              # secret scan: no keys, key assignments or PEM files in the repo
npm run verify-evidence   # re-proves all 7 boundary txs from the public RPC and compares them with evidence/whopays-boundaries.json
npm run app -- --mock     # the local app on a simulated chain: open http://127.0.0.1:5353
npm run monitor           # live sponsor pool health: locked balance vs water level, margin, budgets, runway
```

`npm run monitor` runs `node bin/whopays.mjs monitor` (or `npx whopays monitor` after installing). Exit codes for CI: 0 OK, 2 WARN (thin margin or low budget), 3 BLOCKED (the RPC would refuse sponsored transactions), 1 bad input, 4 RPC failure. On Dec 12, 2026 it reported **WARN**: ChallengeSponsor had 409.994 PROS locked against an estimated 400 PROS water level, a 2.49% margin.

Every result is also in the repo: [SUBMISSION_PROOF.md](SUBMISSION_PROOF.md), [evidence/BOUNDARIES.md](evidence/BOUNDARIES.md), [evidence/preflight-cases.json](evidence/preflight-cases.json) and [docs/FEE_ATTRIBUTION.md](docs/FEE_ATTRIBUTION.md).

`npm run preflight-cases` regenerates the edge-case file into the git-ignored `reports/` folder by default, so it never changes the tracked `evidence/preflight-cases.json`. Only `npm run preflight-cases -- --write-evidence` rewrites the tracked file; if that happens, `git checkout evidence/preflight-cases.json` restores it.

> **Submission summary: Build Gasless on Pharos, Track 2 (Preflight Guard / Monitor SDK or CLI)**
> - **What we built:** a viem-based SDK, CLI, local app and agent that predicts who will pay for a Pharos `0x53` transaction before you sign (`preflight`, five verdicts), sends only when that's safe (`send`), proves who actually paid from receipts and state (`prove`), and watches the sponsor's SponsorRegistry pool against its water level (`monitor`).
> - **Boundary verification:** `npm run boundaries` covers Boundary A (identity and call isolation), Boundary B (fee attribution and quota accounting) and the Account B control. WhoPays predicts each step, sends it, then proves it, using any fresh A/B/C accounts. Results: [evidence/BOUNDARIES.md](evidence/BOUNDARIES.md) and [evidence/whopays-boundaries.json](evidence/whopays-boundaries.json).
> - **Fee attribution write-up:** [docs/FEE_ATTRIBUTION.md](docs/FEE_ATTRIBUTION.md), which also separates expected protocol behavior from discrepancies.
> - **Account B control:** [0xfee9fd80…8066](https://atlantic.pharosscan.xyz/tx/0xfee9fd80507282bd1948c8fef95c967ad6eb43706b43fa1faeb90f3e30898066), from the WhoPays run.
> - **Edge cases without transactions:** [evidence/preflight-cases.json](evidence/preflight-cases.json) records inputs, verdict and reason for C with no grant, quota exhaustion, wrong target, wrong selector, a sponsor exiting or below its water level, and an RPC outage (`npm run preflight-cases`).
> - **Cross-check:** the starter kit's own katas were also run on the same accounts, with their own earlier B control. See [evidence/KIT_CROSSCHECK.md](evidence/KIT_CROSSCHECK.md).

WhoPays is a small Node package for Pharos Atlantic gasless (type `0x53`) transactions, built on viem. It answers the one question that matters on Pharos, where a sponsor that says no still leaves *you* with a charged, failed transaction: **who is going to pay for this, and who actually paid?**

- **`preflight()`**: before you sign, one of five verdicts in plain words: `SPONSORED`, `YOU_PAY`, `WILL_FAIL`, `DECLINED` or `BLOCKED`. It also gives your remaining sponsor budget, the upfront reservation, how many more sends the budget covers, and what a padded gas limit or fee cap is wasting.
- **`send()`**: sends the `0x53` only when the sponsor will pay. If it won't, nothing goes out unless you opt in to **self-pay** (a normal transaction you pay for) or `force` the sponsored transaction to prove a boundary. A spend guardrail is on by default.
- **`monitorSponsor()` / `whopays monitor`**: the sponsor's locked balance against its water level, the margin, any pending exit, the gas-price cap, and each account's budget with a runway estimate. CI-friendly exit codes.
- **`prove(txHash)`**: a receipt that says who paid, classified as one of 7 outcomes, with independent evidence lines, the padding waste and an explorer link. It works for any hash and needs no keys.

Built for the Pharos **Build Gasless on Pharos** developer challenge (Track 2: Preflight Guard / Monitor SDK or CLI). It ships as three parts on one engine: the package, a local web app (`npm run app`) and a budget-aware agent (`npm run agent`).

**Terminal output, captured on Dec 12, 2026 (read-only, no keys):**

![whopays monitor: live sponsor pool, WARN with a 2.49% margin above the estimated water level](docs/img/terminal-monitor.png)

![npm run verify-evidence: all 7 boundary transactions re-proven from the public RPC, all match](docs/img/terminal-verify-evidence.png)

![whopays preflight for account C: DECLINED, never granted a budget; and a friendly error for an invalid transaction hash](docs/img/terminal-preflight-c-declined.png)

## What it adds on top of the starter kit

The official kit ships a basic preflight guard (`tracks/02-preflight-guard`) and `./lab inspect`. WhoPays reuses the kit's verified constants and `0x53` encoding rules (and is tested byte-for-byte against the kit encoder), and adds:

| | Kit | WhoPays |
|---|---|---|
| Sponsor decision before signing | ChallengeSponsor `checkPayment` inside the kata steps | `checkPayment` **plus** a generic `willPay` dry run from the real sender. Designed for any ISponsor; validated on-chain against ChallengeSponsor. If the two disagree, WhoPays treats it as a decline |
| Approve-then-revert (wastes sponsor budget) | Guard blocks a failed simulation | Says so in words, with the exact budget that **would** burn (`approveThenRevert`, `quotaBurnIfSentWei`) and the decoded revert reason (e.g. `ZeroInput()`) |
| Gas and fee sizing | `+20%` on the estimate; fee floor from `eth_gasPrice` (10 gwei on Atlantic) | Fee cap from the **block base fee** (1 gwei) +20%. Flags padded gas limits and fee caps and shows the PROS each one wastes per send |
| Budget awareness | Budget readings | Remaining budget, budget after this send, **runway** (sends left), and a warning when one transaction takes more than 25% of what's left |
| Pre-inclusion rejections and pool health | Guard refuses when `lockedBalanceOf(payer)` is under a fixed 0.5 PROS watermark | Predicts `BLOCKED` for: sender not activated, fee above the sponsor's gas-price cap, sponsor exiting, and a locked balance **below the water level** (gas-price cap × an estimated 20 billion gas, from the kit's "~200 PROS at 10 gwei, ~400 PROS at 20 gwei"; override with `WHOPAYS_WATER_LEVEL_GAS`). Warns within 5% of it. `whopays monitor` reports the margin and the drain trend |
| When the sponsor says no | Track 3 TODO: "add quota-exhausted fallback UX" | `DECLINED` gives the decline cost up front and a self-pay quote; `send({ selfPay: true })` sends a normal transaction instead |
| Who paid | `inspect` with pre/post snapshots | `prove()` on **any** hash with no snapshots. It reads balance and budget at block N-1 vs N, decodes payer logs, checks for other same-block transactions that would mix the balance delta, counts agreeing evidence lines (`proven` / `likely` / `inconclusive`), and reports **padding waste** (budget charged vs real gas cost) |
| Secrets | `proof-pack` scan | Every printed or written line goes through a key check that **refuses** to output a key. `npm run scan` compares every file against your real `.env` values without printing them |

Real example (`prove` on the kit-run cross-check transaction `0x681ae34c…`): ChallengeSponsor approved `run(0)`, the call reverted, and **0.0015 PROS of budget was reserved for a transaction whose gas cost 0.000034 PROS. 97.7% of the reservation was padding** (150,000 gas × 10 gwei). WhoPays catches the revert before signing, and its sizing (the matching estimate +20% at base fee +20%) reserved 0.0000641724 PROS for the same kind of revert in our own run.

## Verdicts (`preflight`): five

| Verdict | Who pays | Meaning |
|---|---|---|
| `SPONSORED` | sponsor | The sponsor approves these exact fields. Includes budget left, runway and waste warnings |
| `YOU_PAY` | you | No sponsor, or the sponsor said no and you opted in to self-pay. Includes a fee quote |
| `WILL_FAIL` | sponsor or you, for nothing | Your call would revert. If the sponsor would approve, the budget burn is shown |
| `DECLINED` | you, if you send anyway | The sponsor won't pay. Shows the reason (e.g. never granted, gas cap) and the decline cost |
| `BLOCKED` | nobody | The RPC would refuse it before inclusion (not activated, fee cap, sponsor exiting) |

A preview is not a guarantee. Only the decision at execution counts, and another transaction in the same block can use up a tight budget first.

## Outcomes (`prove`)

| Outcome | Who paid | Key evidence |
|---|---|---|
| `SPONSORED_SUCCESS` | sponsor | 0x53, status 1, sender balance unchanged, approval log |
| `SPONSORED_TARGET_REVERTED` | sponsor (for nothing) | status 0, `QuotaReserved` present, budget reduced, sender unchanged |
| `DECLINED_SENDER_PAID` | sender | status 0, no approval log, budget unchanged, sender down exactly `gasUsed × effectiveGasPrice` |
| `SELF_PAID_SUCCESS` / `SELF_PAID_REVERTED` | sender | normal transaction type |
| `NOT_FOUND` | nobody yet | no receipt (pending, dropped, or rejected before inclusion) |
| `INCONCLUSIVE` | unclear | evidence missing or contradictory. WhoPays refuses to guess |

Following the kit's rule 3, the shared SponsorRegistry balance change is shown as **context only**, never as proof. `receipt.payer` is treated as the *declared* payer, not as proof of who paid.

## Setup

You need Node.js 18 or newer and git. Commands are for Windows PowerShell; on macOS/Linux use `cp` instead of `Copy-Item`.

```powershell
git clone https://github.com/kblaq1178/whopays.git
cd whopays
npm ci

# Your own testnet A/B/C keys go in .env, which is git-ignored and never printed or written by WhoPays.
Copy-Item .env.example .env
notepad .env        # fill in PRIVATE_KEY_A, PRIVATE_KEY_B, PRIVATE_KEY_C (optional: PHAROS_RPC_URL)

# Offline tests (network disabled, no keys used)
npm test

# Live demo on Atlantic (sends ONE sponsored tx from A; you pay 0 PROS)
node demo-abc.mjs

# The app: open http://127.0.0.1:5353 in your browser after this starts
npm run app

# The agent (dry run first, then live with at most 3 sponsored sends)
npm run agent
npm run agent -- --live
```

## Reproduce the boundaries (`npm run boundaries`)

One script runs both required boundaries and the Account B control. It runs through WhoPays' own engine: for every step, `preflight` predicts the verdict **before signing**, `send` sends the transaction, and `prove` attributes the fee from the receipt, the sender's balance at block N-1 vs N, the decoded `QuotaReserved` payer log, and A/B/C quota readings at N-1 and N. It derives addresses from your keys, so it works with any fresh A/B/C accounts, and it reads the sponsor's target, selector and gas cap from the contract.

```powershell
npm run boundaries                    # 1) PREVIEW: read-only, signs and sends nothing; writes only to the git-ignored reports/ folder
npm run boundaries -- --broadcast     # 2) sends the 7 steps, proves each one, writes the evidence files
```

| # | Step | Boundary | WhoPays predicts | Expected on-chain |
|---|---|---|---|---|
| 1 | `a1` C sends A's valid `run(1)` with `payerData = abi.encode(A, 1)` (identity spoof) | A | `DECLINED` (InsufficientBudget) | Declined, C pays its own gas, A/B/C quotas unchanged |
| 2 | `b1` A `run(0)`: sponsor approves, app reverts (gas sized like the matching `run(1)`) | B | `WILL_FAIL` | Payer pays the gas, A pays 0, A's quota drops by the full reserve |
| 3 | `a2` A `run(1)` with `value = 1` | A | `DECLINED` (NonZeroValue) | Declined, A pays its own gas, quotas unchanged |
| 4 | `b2` A calls `willPay` directly in a normal type `0x2` tx, with a context claiming to be B | B | `YOU_PAY` | A pays, `willPay` returns false, no quota moves |
| 5 | `a3` A `run(1)` with gasLimit = cap + 1 (300,001) | A | `DECLINED` (GasLimitTooHigh) | Declined, A pays gasUsed (not gasLimit), quotas unchanged |
| 6 | `b3` A clean `run(1)` | B | `SPONSORED` | A pays 0, A's quota drops by its own reserve only |
| 7 | `ctl` **Account B control**: B clean `run(1)` | control | `SPONSORED` | B pays 0, B's quota drops by its own reserve only |

Cost of one broadcast at a 1 gwei base fee: about 0.0001 PROS of A's wallet and 0.00003 of C's wallet (for the three forced declines and the self-paid call), plus 0.00013 of A's sponsor budget and 0.000064 of B's. Step `a3` carries a 300,001 gas limit, so its worst case is 0.00036 PROS, but a decline only charges the gas it used (about 30k). To leave it out, use `--skip-gas-cap`.

Outputs: a real `--broadcast` writes `evidence/whopays-boundaries-log.txt` (human-readable), `evidence/whopays-boundaries.json` (inputs, prediction, tx hash, receipt, fee bearer, balance delta, payer logs, quotas before and after), `evidence/BOUNDARIES.md` (a table showing whether each prediction matched the on-chain outcome, plus the `allPassed` verdict) and the generated table in `docs/FEE_ATTRIBUTION.md`. A preview, an `--address-only` run or a `--mock` run only writes to the git-ignored `reports/` folder, so it never overwrites committed evidence. `npm run verify-evidence` re-checks the committed evidence against the chain with no keys.

Safety: the script refuses to run unless `.gitignore` contains `.env`, and it never prints keys. Each step only sends if the preflight verdict is the one it planned for. A receipt timeout is reported as inconclusive and the run stops with no automatic resend: run `node bin/whopays.mjs prove <hash>` before you retry. Nonces are tracked per account, so back-to-back sends don't collide. To preview without any keys: `npm run boundaries -- --address-only --a 0x… --b 0x… --c 0x…`. Env overrides: `PHAROS_RPC_URL`, `PHAROS_CHALLENGE_SPONSOR`, `PHAROS_REFERENCE_APP`.

**Kit cross-check.** The same accounts were also put through the official starter kit's katas before the WhoPays run, with their own earlier B control. That run is labeled as a cross-check in [evidence/KIT_CROSSCHECK.md](evidence/KIT_CROSSCHECK.md), with the raw kit output in `evidence/challenge-0*.json`, `evidence/b-control.json` and `evidence/boundary-summary.json`. The submission's proof and Account B control come from the WhoPays run above.

Demo options:

| Command | What it does | Your cost |
|---|---|---|
| `node demo-abc.mjs --no-send` | Preflight only for A, B, C. Nothing is sent | 0 |
| `node demo-abc.mjs` | A: sends one sponsored `run(1)`, then proves it. A: shows `run(0)` caught before it burns budget. B: budget and waste check. C: decline seen in advance | 0 PROS (uses ~0.00006 PROS of A's sponsor budget) |
| `... --send-b` | Also sends B's clean control transaction (sponsored) | 0 PROS |
| `... --send-c` | Force-sends C's `0x53` to prove the decline on-chain | ~0.00003 PROS from C |
| `... --self-pay-c` | C pays a normal transaction instead (self-pay fallback) | ~0.00003 PROS from C |

When it sends, the demo writes `evidence/whopays-demo-log.txt` and `evidence/whopays-demo-results.json`; with `--no-send` it writes them to the git-ignored `reports/` folder. Neither file contains keys: every line is checked before it is printed or saved.

Read-only tools (no keys needed):

```powershell
node bin/whopays.mjs monitor                       # sponsor pool health (or: npm run monitor)
node bin/whopays.mjs monitor --json                # machine-readable, same exit codes
npm run verify-evidence                            # re-prove the 7 committed boundary txs
npm run preflight-cases                            # write reports/preflight-cases.json (keyless, no txs; tracked file untouched)
npm run preflight-cases -- --write-evidence        # rewrite the tracked evidence/preflight-cases.json (timestamps and blocks change)
node bin/whopays.mjs prove 0xceb85f7688e8df2a5d962f3806f30a5c5357d527d0c685f872032018b89028d2
node bin/whopays.mjs preflight 0xYourAddress --input 0
npm run boundaries -- --address-only --a 0x… --b 0x… --c 0x…
npm run scan
```

## The app (`npm run app`)

![WhoPays hero](docs/screenshots/01-hero.png)

![Short UI tour](docs/whopays-ui-demo.gif)

A local web app on top of the same engine. It runs on **your PC only** (bound to `127.0.0.1`). The server reads `.env`, signs and sends; the browser only ever gets public data (addresses, verdicts, proofs).

| | |
|---|---|
| ![Accounts](docs/screenshots/02-accounts.png) | ![Receipt](docs/screenshots/04-receipt-real-fixture.png) |
| ![Agent](docs/screenshots/05-agent.png) | ![Force-decline confirm](docs/screenshots/06-force-decline-modal.png) |

*(Screenshots are from `--mock` mode: a simulated chain with throwaway keys. The receipt above is the real Atlantic tx `0x582ae47a…b081`, proved from captured evidence.)*

- **Accounts.** A, B and C each get a live verdict badge (SPONSORED / YOU PAY / WILL FAIL / DECLINED / BLOCKED), a ring showing the real remaining sponsor budget (the faint slice is what this send would reserve), and how many sends of this size are left. Each card shows one verdict and three key numbers; long advice sits behind **Details**. A declined or failing card flips to a black card.
- **Check, then Send.** Send unlocks only after a Check (within 2 minutes, same call) and only on SPONSORED. *Pay myself* needs a confirm. *Force decline* sits behind a black danger dialog where you must type `CHARGE ME`.
- **Padded gas toggle.** Switches to 300,000 gas at 20 gwei so you can watch the waste warning and the trim advice appear.
- **Receipt.** After a send, or for any hash you paste, it shows who paid, every evidence line with its weight, the padding %, and a Pharosscan link. Proving a hash needs no keys.
- **Agent.** Runs the agent below and streams its reasoning live (Server-Sent Events).

```powershell
npm run app                    # live on Atlantic, uses A/B/C from your .env. Open http://127.0.0.1:5353
npm run app -- --mock          # simulated chain, no keys and no network (safe to demo anywhere)
npm run app -- --agent-live    # also lets the Agent panel make real sponsored sends from A (max 3 per run)
npm run app -- --port 5400     # different port
```

Stop it with `Ctrl+C`. Sends in the live app are real Atlantic transactions: sponsored ones cost you 0 PROS; *Pay myself* and *Force decline* cost a few hundred-thousandths of a PROS from that account.

## The agent (`npm run agent`)

"Activate once, run gasless after", with an agent that checks before it signs. Goal: call `run(1)` N times. Each loop it does **preflight → decide → send → prove → update its budget model**, and explains every decision in plain words:

- **Trim:** it starts with a naive 150,000 gas limit (like many tools), sees the waste advice, and trims to the measured need before sending. If the padded limit is the only reason for a budget decline, it trims and asks again.
- **Send sponsored** only on SPONSORED, then proves who paid. If the proof doesn't say "sponsor", it stops.
- **Self-pay** only if you allow it (`--self-pay`).
- **Stop** before it would exceed its own allowance (default 0.0002 PROS), before the sponsor budget would be nearly gone, on WILL FAIL or BLOCKED, on a decline without self-pay, or at the live cap.

```powershell
npm run agent                                  # dry run on Atlantic: reads only, nothing is sent
npm run agent -- --live                        # real: at most 3 sponsored sends from A (you pay 0)
npm run agent -- --calls 3 --allowance 0.0001  # change the goal and the agent's allowance
npm run agent -- --mock                        # fully offline simulation
```

A `--live` run writes `evidence/whopays-agent-log.txt` and `evidence/whopays-agent-results.json`; dry runs and `--mock` runs write the same files to the git-ignored `reports/` folder. Both are checked for secrets before saving.

## Monitor (`whopays monitor`)

```powershell
npm run monitor                                   # ChallengeSponsor, A/B/C from evidence/whopays-boundaries.json
node bin/whopays.mjs monitor 0xSponsor --a 0x… --b 0x… --c 0x…
node bin/whopays.mjs monitor --warn-margin 10     # WARN below a 10% margin (default 5%)
node bin/whopays.mjs monitor --json               # for CI; exit codes 0 OK, 2 WARN, 3 BLOCKED, 1 bad input, 4 RPC failure
node bin/whopays.mjs monitor --mock               # simulated chain, no network
```

It reads, at one pinned block: `lockedBalanceOf`, `maxGasPriceOf` and `withdrawalOf` on SponsorRegistry, `paused` and each account's `remainingBudgetWei` / `granted` on the sponsor, and the locked balance about 3,000 blocks earlier for a drain trend. The water level is **an estimate**: the protocol defines it as max transactions per block × max gas per transaction × the payer's gas-price cap, and the kit documents about 200 PROS at 10 gwei and 400 PROS at 20 gwei, so WhoPays uses 20 billion gas. Set `WHOPAYS_WATER_LEVEL_GAS` (or `--water-level-gas`) if the chain team publishes different block parameters. Runway is the number of right-sized `run(1)` sends (53,477 gas at base fee +20%) each budget still covers, with the kit-style 150,000 gas × 10 gwei figure beside it.

Live output (Dec 12, 2026, trimmed):

```text
SPONSOR POOL: WARN  (exit code 2)
Locked balance: 409.994382192 PROS
Water level:    400 PROS (gas-price cap 20 gwei × 20000000000 gas, estimate)
Margin:         9.994382192 PROS (2.49% above the water level), about 291670 sponsored run(1) sends of real gas
  A  0x28a1dEb4596ad7c1de1f8b8a7CC5b8c175Cf4BF8  0.0180507932 PROS   ~281 sends (12)  OK
  B  0xd0887Ed0876c1e9f9f6561E723baEEfeb76b2265  0.0094010576 PROS   ~146 sends (6)  OK
  C  0x61A7050b50E84D25f26d70aBB13a7F1875013Ad2  0 PROS              ~0 sends (0)  NOT_GRANTED
```

## API

Install it in another project straight from GitHub (it is not on npm):

```powershell
npm i github:kblaq1178/whopays
```

```js
import { createWhoPaysClient, preflight, send, prove, monitorSponsor, loadAccount, CONTRACTS } from 'whopays';

const client = createWhoPaysClient();               // PHAROS_RPC_URL overrides the public RPC
const req = { to: CONTRACTS.referenceApp, data: '0xa444f5e9…01', payer: CONTRACTS.challengeSponsor };

const v = await preflight(client, { ...req, from: '0xYourAddress' });
// v.verdict, v.headline, v.reserveWei, v.remainingWei, v.runwaySends, v.advice, v.warnings, v.selfPayQuote

const { account } = loadAccount('A');               // reads PRIVATE_KEY_A from process.env, never prints it
const r = await send(client, account, { ...req, selfPay: true });
// r.status: SENT | NOT_SENT | REJECTED_BEFORE_INCLUSION | TIMEOUT ; r.proof.outcome / r.proof.whoPaid

const p = await prove(client, r.txHash);
console.log(p.text);                                 // human receipt; p is also JSON-ready

const m = await monitorSponsor(client, { accounts: [{ label: 'A', address: '0xYourAddress' }] });
// m.status: OK | WARN | BLOCKED ; m.lockedWei, m.waterLevelWei, m.marginWei, m.pendingExitWei, m.accounts[i].runwaySends
```

Also exported: `pharosAtlantic` (a viem chain that serializes `0x53` when a request has `payer`), the pure `decideVerdict()` / `classifyEvidence()` functions, and the codec (`serializeSponsored`, `sponsoredSigningHash`, `decodeSponsored`).

## Tests

`npm test` runs offline (network access is disabled inside the tests):
- **Codec:** 25 golden vectors produced by the official kit encoder, including r and s leading-zero cases. Digest, decode and re-serialization are byte-identical, and fresh-key round trips recover the sender.
- **Verdicts:** every verdict path, gas and fee sizing, waste and runway warnings, and conservative handling when previews disagree.
- **Proofs:** 7 real Atlantic transactions captured read-only (sponsored success, approve-then-revert, decline, self-paid, two warmup transactions from the project wallet and the first WhoPays send). Also contradiction, mixed-block and missing-evidence cases.
- **Send:** path selection against an in-memory fake chain (sponsored, refuse, opt-in self-pay, force, guardrail, RPC refusal).
- **Secrets:** output refusal, key-free errors and the `.env` comparison.
- **Mock chain end to end:** preflight → send → prove for sponsored, declined, forced-decline, self-pay and revert paths.
- **Agent:** trimming, allowance stop, low-budget stop, the 3-send live cap, decline stop, self-pay.
- **Boundaries:** plan building (actors, spoof payerData, tampered fields), prediction ↔ outcome matching, per-step checks (a decline that moves any quota fails; a timeout never passes), the no-send preview, a full predict → send → prove run on the in-memory chain, the surprise-verdict guard, and a CLI run with real-format keys in the environment that checks no key reaches stdout or any written file.
- **Monitor:** water level math, OK / WARN / BLOCKED (thin margin, below the water level, exiting, nothing locked, paused, low budget), runway, and preflight returning `BLOCKED` below the water level.
- **CLI:** `--help` exits 0; a bad address, a bad hash, an unknown command and an unreachable RPC each print one clear line with the right exit code and no stack trace (`--debug` adds one), and a custom RPC URL is never printed.
- **Evidence:** the committed evidence uses the canonical B control, and the verify-evidence comparison catches any changed field or quota reading.
- **App server:** started for real in `--mock` mode; checks Host/Origin rejection, the Check-before-Send rule, SPONSORED-only sends, typed confirms, keyless prove, SSE, and that live agent mode stays off unless enabled.

## Security

- Keys come only from `process.env` (loaded from your local `.env`). They are never stored on returned objects, logged or written.
- `safeLog` / `safeWriteFile` refuse to output anything containing a configured key, a custom RPC URL (it may hold an API key) or a key-looking assignment.
- `.env` is in `.gitignore`. `.env.example` has empty values only.
- The app server listens on `127.0.0.1` only, rejects any other `Host` header and cross-origin requests, requires JSON bodies, and sends a strict Content-Security-Policy (no inline scripts, no CDNs; fonts are self-hosted). Every JSON response and agent event passes the secret guard before it leaves the process. Keys never reach the browser.
- The agent is a dry run unless you pass `--live`, and is hard-capped at 3 sponsored sends per run. The app's Agent panel can only go live if the server was started with `--agent-live`.
- No private keys, seed phrases or credentials belong in the submission. Run `npm run scan` before pushing.

## Network facts used (from the starter kit)

Chain `688689` · RPC `https://atlantic.dplabs-internal.com` (500 req / 5 min) · ChallengeSponsor `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` (cap 300,000 gas per tx, reserves `gasLimit × maxFeePerGas`) · ReferenceApp `0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983` (`run(0)` reverts `ZeroInput()`) · SponsorRegistry `0x6971878d08a820dcd2ac83a879752788ade4f6c5`.

**Which sponsor?** The Notion campaign page lists `0x78e4F60a08118F57b63f063bAC296cC38a4adA66` as the "Core challenge sponsor". That address is the kit's TargetedSponsor, which the kit describes as not used for the A/B/C quota exercises. The kit's A/B/C quota exercise uses ChallengeSponsor `0xfa219F1493D5ee63cEbC266327E40F0A299D431B`, and that is the sponsor WhoPays' boundary run targets.

Credit: the `0x53` encoding rules, constants and fee-attribution rules come from [code-tsao/pharos-sponsored-tx-challenge-starter-kit](https://github.com/code-tsao/pharos-sponsored-tx-challenge-starter-kit).

MIT licensed.
