---
name: nirium-avalanche
description: >-
  Pay and charge with x402 on Avalanche in USDC, refuse a payment before it is
  signed, and keep a payer-signed receipt of what each payment was for, bound to
  the exact transfer, with the nirium-avalanche npm package. Use when the user
  wants to charge AI agents or apps per API call on Avalanche, give an agent a
  spending limit or an allowlist that is checked before signing, keep a signed
  record of what a USDC payment was for, record a payment that was refused, or
  verify a Nirium receipt from Avalanche.
license: Apache-2.0
metadata:
  homepage: https://nirium.xyz
  repository: https://github.com/nirium-protocol/nirium-avalanche
---

# Nirium on Avalanche: x402 payments with limits and receipts

`nirium-avalanche` does three things, and each works on its own:

| The user wants | Use |
|---|---|
| To charge for an API, per request | `x402Serve()` on their own server |
| An agent that pays, within limits | `createX402Fetch()` with a policy |
| A signed record of what a payment was for, or why it was refused | `bindReceipt()` or `bindDecision()` |

The chain already shows who paid whom, how much and when. The receipt adds which order it was for and
which key declared it, signed by the payer and bound to one USDC `Transfer` log.

## Rules for the agent

1. **Start on Fuji** (`eip155:43113`). C-Chain mainnet moves real USDC: ask the user first. The payer refuses
   mainnet unless you pass `allowMainnet: true`.
2. **Never print, log or commit a key.** Load it from the environment.
3. **Always set a limit.** `maxAmountPerPayment` is in atomic units: `"10000"` is 0.01 USDC.
4. **No personal data in `ref` or `note`.** They are written in the receipt as plain text.

## Set up

Needs Node.js 20 or later.

```bash
npm install nirium-avalanche express viem
```

Set `PAYER_KEY` (the payer's private key, `0x...`) and `PAY_TO` (the seller's address). The payer needs Fuji USDC, free from [faucet.circle.com](https://faucet.circle.com). It needs no
AVAX: the facilitator sends the transaction.

## Charge for an API

```js
// seller.mjs
import express from "express";
import { x402Serve } from "nirium-avalanche";

const app = express();
app.use(x402Serve({ payTo: process.env.PAY_TO, network: "eip155:43113", routes: { "GET /data": "$0.01" } }));
app.get("/data", (req, res) => res.json({ ok: true }));
app.listen(3000);
```

It runs on the user's server and USDC goes straight to `PAY_TO`; Nirium receives nothing. Payments
settle through PayAI, an independent facilitator, by default. If it is down, paid routes answer 503
and the rest of the app keeps working.

## Pay with a limit, and keep a receipt

```js
// pay.mjs
import { writeFileSync } from "node:fs";
import { privateKeyToAccount } from "viem/accounts";
import { createX402Fetch, createRulesPolicy, settlementOf, bindReceipt, verifyReceipt } from "nirium-avalanche";

const signer = privateKeyToAccount(process.env.PAYER_KEY);
const network = "eip155:43113";
const pay = createX402Fetch({
  signer, network, maxAmountPerPayment: "10000",
  policy: createRulesPolicy({ maxAmount: "10000", allowPayTo: [process.env.PAY_TO] }),
});

const url = "http://localhost:3000/data";
const res = await pay(url);
const tx = settlementOf(res)?.transaction;
if (!tx) throw new Error(`Nothing settled (HTTP ${res.status})`);

const receipt = await bindReceipt({ tx, network, ref: "order-42", resource: url, note: "October report", signer });
writeFileSync("receipt.json", JSON.stringify(receipt, null, 2));
console.log((await verifyReceipt(receipt)).ok); // true
```

Only transfers made with EIP-3009 `transferWithAuthorization` (what x402 `exact` uses) can be bound.
A plain USDC `transfer` cannot.

## Record a payment that was refused

A refused payment is never signed, so the chain has no trace of it. The payer can sign a receipt of
the decision instead:

```js
// refuse.mjs
import { privateKeyToAccount } from "viem/accounts";
import { createX402Fetch, createRulesPolicy, collectDecisions, bindDecision, verifyDecision } from "nirium-avalanche";

const signer = privateKeyToAccount(process.env.PAYER_KEY);
const seen = collectDecisions();
const pay = createX402Fetch({
  signer, network: "eip155:43113", maxAmountPerPayment: "10000",
  policy: createRulesPolicy({ maxAmount: "5000", onDecision: seen.onDecision }), // the price is 10000
});

await pay("http://localhost:3000/data").catch((e) => console.log(e.name));
const denied = seen.records.find((r) => r.outcome === "DENY");
const { doc } = await bindDecision(denied, { signer, ref: "order-43", note: "Over the limit" });
console.log((await verifyDecision(doc)).ok); // true
```

To ask a person above an amount, add `approvalAbove: "5000"` to the rules. The outcome is then `WAIT`,
and nothing is signed.

## Verify a receipt

Anyone can, with a public RPC and no account:

```bash
npx -y -p nirium-avalanche nirium-verify-evm receipt.json
```

It prints one line per check and `RESULT: VALID` or `RESULT: INVALID`. It exits `0` when valid, `1`
when a check fails and `2` on bad input or when something could not be checked (`RESULT: NOT CHECKED`), so it works in CI. For a refusal, the same command also checks on-chain that the payment's nonce was not used later.

In a browser: [nirium.xyz/avalanche/explorer](https://nirium.xyz/avalanche/explorer).

## Common mistakes

| What happens | Why | Fix |
|---|---|---|
| Paid routes answer 503 | The facilitator is down or rejected the setup | Read the hint in the response body |
| The payment is refused with no signature | The policy answered DENY or WAIT | Read the outcome with `onDecision`. Do not raise the limit without asking the user |
| `bindReceipt` finds no EIP-3009 authorization | The payment was a plain `transfer` | Only x402 `exact` payments can be bound |
| A signature is invalid on another EVM chain | USDC's EIP-712 name differs by network | Use the Nirium package for that chain |
| The receipt is INVALID after an edit | Every field is covered by the signature | Bind a new receipt for the same transaction |

## What to tell the user

- A receipt shows what the payer declared and which transfer it belongs to. It does not prove delivery,
  or that the declaration is true.
- The policy is a check before signing, not a security boundary: code that holds the key can sign
  without it.
- Published runs are Nirium's own tests, not customer usage. There is no external audit.
- They are responsible for the rules that apply to what they charge for.

## More

- **Post-quantum signature.** A receipt can carry a second signature (ML-DSA-65), with the key
  registered on-chain before the payment. Checked by the verifier, not by a C-Chain contract. See
  [`pq-registry`](https://github.com/nirium-protocol/nirium-avalanche/tree/main/avalanche/pq-registry).
- **ERC-8004.** A validation request can point at a receipt. Fuji only. See
  [`erc8004-fuji`](https://github.com/nirium-protocol/nirium-avalanche/tree/main/avalanche/erc8004-fuji).
- **Safe wallets.** `safeSigner()` lets a Safe pay and sign receipts.
- Receipt format: [docs/payment-binding-v1.md](https://github.com/nirium-protocol/nirium-avalanche/blob/main/docs/payment-binding-v1.md).
  Refusals: [docs/decision-receipt-v1.md](https://github.com/nirium-protocol/nirium-avalanche/blob/main/docs/decision-receipt-v1.md).
- What has been run on each network: [README status table](https://github.com/nirium-protocol/nirium-avalanche#status).
