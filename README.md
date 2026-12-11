# WhoPays

**Know who pays before you send. Prove who paid after.**

WhoPays is a small Node package for Pharos Atlantic gasless (type `0x53`) transactions, built on viem. It answers the one question that matters on Pharos, where a sponsor that says no still leaves *you* with a charged, failed transaction: **who is going to pay for this, and who actually paid?**

- **`preflight()`**: before you sign, a verdict in plain words: `SPONSORED`, `YOU_PAY`, `WILL_FAIL`, `DECLINED` or `BLOCKED`. It also gives your remaining sponsor budget, the upfront reservation, how many more sends the budget covers, and what a padded gas limit or fee cap is wasting.
- **`send()`**: sends the `0x53` only when the sponsor will pay. If it won't, nothing goes out unless you opt in to **self-pay** (a normal transaction you pay for) or `force` the sponsored transaction to prove a boundary. A spend guardrail is on by default.
- **`prove(txHash)`**: a receipt that says who paid, classified as one of 7 outcomes, with independent evidence lines, the padding waste and an explorer link. It works for any hash and needs no keys.

Built for the Pharos **Sponsored Transaction Quota Protection Challenge** (Track 2: preflight SDK). It ships as three parts on one engine: the package, a local web app (`npm run app`) and a budget-aware agent (`npm run agent`).

## What it adds on top of the starter kit

The official kit ships a basic preflight guard (`tracks/02-preflight-guard`) and `./lab inspect`. WhoPays reuses the kit's verified constants and `0x53` encoding rules (and is tested byte-for-byte against the kit encoder), and adds:

| | Kit | WhoPays |
|---|---|---|
| Sponsor decision before signing | ChallengeSponsor `checkPayment` inside the kata steps | `checkPayment` **plus** a generic `willPay` dry run from the real sender, so it works with **any** ISponsor. If the two disagree, WhoPays treats it as a decline |
| Approve-then-revert (wastes sponsor budget) | Guard blocks a failed simulation | Says so in words, with the exact budget that **would** burn (`approveThenRevert`, `quotaBurnIfSentWei`) and the decoded revert reason (e.g. `ZeroInput()`) |
| Gas and fee sizing | `+20%` on the estimate; fee floor from `eth_gasPrice` (10 gwei on Atlantic) | Fee cap from the **block base fee** (1 gwei) +20%. Flags padded gas limits and fee caps and shows the PROS each one wastes per send |
| Budget awareness | Budget readings | Remaining budget, budget after this send, **runway** (sends left), and a warning when one transaction takes more than 25% of what's left |
| Pre-inclusion rejections | Watermark check | Predicts `BLOCKED` for: sender not activated, fee above the sponsor's gas-price cap, sponsor exiting, no locked funds |
| When the sponsor says no | Track 3 TODO: "add quota-exhausted fallback UX" | `DECLINED` gives the decline cost up front and a self-pay quote; `send({ selfPay: true })` sends a normal transaction instead |
| Who paid | `inspect` with pre/post snapshots | `prove()` on **any** hash with no snapshots. It reads balance and budget at block N-1 vs N, decodes payer logs, checks for other same-block transactions that would mix the balance delta, counts agreeing evidence lines (`proven` / `likely` / `inconclusive`), and reports **padding waste** (budget charged vs real gas cost) |
| Secrets | `proof-pack` scan | Every printed or written line goes through a key check that **refuses** to output a key. `npm run scan` compares every file against your real `.env` values without printing them |

Real example (`prove` on a public challenge transaction): ChallengeSponsor approved `run(0)`, the call reverted, and **0.0015 PROS of budget was burned for a transaction whose gas cost 0.000034 PROS. 97.7% of it was padding.** WhoPays catches this before signing.

## Verdicts (`preflight`)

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

## Windows setup (PowerShell)

You need Node.js 18 or newer (already installed).

```powershell
# 1) Put the extracted "whopays" folder inside your project folder, then go into it
cd C:\Users\USER\pharos-gasless\whopays

# 2) Copy your existing .env (with PRIVATE_KEY_A/B/C) next to this README. It stays on your PC and is git-ignored.
Copy-Item ..\.env .\.env

# 3) Install and run the offline tests (no network, no keys used)
npm install
npm test

# 4) Live demo on Atlantic (sends ONE sponsored tx from A; you pay 0 PROS)
node demo-abc.mjs

# 5) The app: open http://127.0.0.1:5353 in your browser after this starts
npm run app

# 6) The agent (dry run first, then live with at most 3 sponsored sends)
npm run agent
npm run agent -- --live
```

Demo options:

| Command | What it does | Your cost |
|---|---|---|
| `node demo-abc.mjs --no-send` | Preflight only for A, B, C. Nothing is sent | 0 |
| `node demo-abc.mjs` | A: sends one sponsored `run(1)`, then proves it. A: shows `run(0)` caught before it burns budget. B: budget and waste check. C: decline seen in advance | 0 PROS (uses ~0.00006 PROS of A's sponsor budget) |
| `... --send-b` | Also sends B's clean control transaction (sponsored) | 0 PROS |
| `... --send-c` | Force-sends C's `0x53` to prove the decline on-chain | ~0.00003 PROS from C |
| `... --self-pay-c` | C pays a normal transaction instead (self-pay fallback) | ~0.00003 PROS from C |

The demo writes `whopays-demo-log.txt` (paste it back) and `whopays-demo-results.json`. Neither file contains keys: every line is checked before it is printed or saved.

Read-only tools (no keys needed):

```powershell
node bin/whopays.mjs prove 0xceb85f7688e8df2a5d962f3806f30a5c5357d527d0c685f872032018b89028d2
node bin/whopays.mjs preflight 0xYourAddress --input 0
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

It writes `whopays-agent-log.txt` and `whopays-agent-results.json` (checked for secrets before saving).

## API

```js
import { createWhoPaysClient, preflight, send, prove, loadAccount, CONTRACTS } from 'whopays';

const client = createWhoPaysClient();               // PHAROS_RPC_URL overrides the public RPC
const req = { to: CONTRACTS.referenceApp, data: '0xa444f5e9…01', payer: CONTRACTS.challengeSponsor };

const v = await preflight(client, { ...req, from: '0xYourAddress' });
// v.verdict, v.headline, v.reserveWei, v.remainingWei, v.runwaySends, v.advice, v.warnings, v.selfPayQuote

const { account } = loadAccount('A');               // reads PRIVATE_KEY_A from process.env, never prints it
const r = await send(client, account, { ...req, selfPay: true });
// r.status: SENT | NOT_SENT | REJECTED_BEFORE_INCLUSION | TIMEOUT ; r.proof.outcome / r.proof.whoPaid

const p = await prove(client, r.txHash);
console.log(p.text);                                 // human receipt; p is also JSON-ready
```

Also exported: `pharosAtlantic` (a viem chain that serializes `0x53` when a request has `payer`), the pure `decideVerdict()` / `classifyEvidence()` functions, and the codec (`serializeSponsored`, `sponsoredSigningHash`, `decodeSponsored`).

## Tests

`npm test` runs offline (network access is disabled inside the tests):
- **Codec:** 25 golden vectors produced by the official kit encoder, including r and s leading-zero cases. Digest, decode and re-serialization are byte-identical, and fresh-key round trips recover the sender.
- **Verdicts:** every verdict path, gas and fee sizing, waste and runway warnings, and conservative handling when previews disagree.
- **Proofs:** 7 real Atlantic transactions captured read-only (sponsored success, approve-then-revert, decline, self-paid, plus Kehinde's two warmup transactions and his first WhoPays send). Also contradiction, mixed-block and missing-evidence cases.
- **Send:** path selection against an in-memory fake chain (sponsored, refuse, opt-in self-pay, force, guardrail, RPC refusal).
- **Secrets:** output refusal, key-free errors and the `.env` comparison.
- **Mock chain end to end:** preflight → send → prove for sponsored, declined, forced-decline, self-pay and revert paths.
- **Agent:** trimming, allowance stop, low-budget stop, the 3-send live cap, decline stop, self-pay.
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

Credit: the `0x53` encoding rules, constants and fee-attribution rules come from [code-tsao/pharos-sponsored-tx-challenge-starter-kit](https://github.com/code-tsao/pharos-sponsored-tx-challenge-starter-kit).

MIT licensed.
