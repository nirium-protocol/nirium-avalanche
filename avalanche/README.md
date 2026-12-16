# nirium-avalanche

Pay and charge with x402 on Avalanche, refuse a payment before it is signed, and keep a
payer-signed receipt bound to the exact USDC `Transfer` log.

The chain already shows who paid whom, how much and when. The receipt adds what the chain does
not keep: which order the payment was for and who declared it. Anyone can check it against
Avalanche with a public RPC. Part of [Nirium](https://nirium.xyz). Source, tests and the team's
test payments: [nirium-avalanche](https://github.com/nirium-protocol/nirium-avalanche).

```bash
npm install nirium-avalanche
```

```js
import { x402Serve, createX402Fetch, settlementOf, bindReceipt, verifyReceipt, createRulesPolicy } from "nirium-avalanche";

// Charge for your own API. Runs on your server: Nirium runs nothing in the middle.
app.use(x402Serve({ payTo: "0x...", network: "eip155:43113", routes: { "GET /data": "$0.01" } }));

// Pay, with a policy: a payment it refuses is never signed.
const pay = createX402Fetch({ signer: account, network: "eip155:43113", maxAmountPerPayment: "10000",
  policy: createRulesPolicy({ maxAmount: "10000" }) });
const res = await pay("https://seller.example/data", { headers: { "X-Nirium-Ref": "order-42" } });

// A payer-signed receipt bound to the transfer, and its check against the chain.
const receipt = await bindReceipt({ tx: settlementOf(res).transaction, network: "eip155:43113", ref: "order-42", signer: account });
const { ok } = await verifyReceipt(receipt);
```

`account` is a viem account for the payer's own key. Networks: Avalanche Fuji and C-Chain mainnet (mainnet needs `allowMainnet: true`). `x402Serve` needs `express` (4.22.3+ or 5.3.0+) in your
app. Settlement is done by PayAI, an independent x402 facilitator.

| Import | What it is |
|---|---|
| `nirium-avalanche` | `x402Serve`, `createX402Fetch`, `settlementOf`, `bindReceipt`, `verifyReceipt`, `createRulesPolicy` |
| `nirium-avalanche/policy` | The pre-sign policy gate (decodes what is about to be signed, asks your policy, signs only on a bound ALLOW) |
| `nirium-avalanche/policy/rules` | A small reference policy engine: max amount, approval line, allowlists, a refusal code on every DENY/WAIT, and an optional payout-proof check (`payToProof`) |
| `nirium-avalanche/policy/payto-proof` | `checkPayToProof`: is this payTo one the seller publishes (draft x402 Payout Proofs, DNS and well-known file)? |
| `nirium-avalanche/receipt` | `bindReceipt` and `verifyReceipt` on their own, without the Express middleware |
| `nirium-avalanche/decision` | Decision receipts: `bindDecision`, `verifyDecision`, `collectDecisions` (also exported from `nirium-avalanche`) |
| `nirium-avalanche/verify` | The receipt verifier as a library. No Node-only code, so it runs in Node and in the browser |
| `nirium-avalanche/pq` | Post-quantum signature on receipts: `pqKeygen`, `registerPqKey`, `attestPq` (also exported from `nirium-avalanche`) |
| `nirium-avalanche/verify/pq` | The post-quantum checks on their own, browser-safe |
| `nirium-avalanche/verify/seal` | `verifySeal`: the ledger date of a receipt, browser-safe |
| `nirium-avalanche/compare` | `compareReceipts`: what the policy authorized against what was paid, browser-safe |

Check a receipt from the command line:

```bash
npx -p nirium-avalanche nirium-verify-evm receipt.json
# with what you received: the seller's receipt and the response body
npx -p nirium-avalanche nirium-verify-evm receipt.json --seller-receipt seller.json --response-body body.bin
# the seller's EIP-712 receipt must be signed by the address that was paid
npx -p nirium-avalanche nirium-verify-evm receipt.json --seller-receipt seller.json --seller-signer payTo
# what the policy authorized against what was paid
npx -p nirium-avalanche nirium-verify-evm receipt.json --decision decision.json
# a refusal and the transaction that dates it
npx -p nirium-avalanche nirium-verify-evm refusal.json --seal 0x...
```

Exit code 0 means valid, 1 means a check failed, 2 means bad input.

## A date for a refusal, and a dispute

A refused payment leaves nothing on chain, so its receipt has no date of its own. `sealReceipt` sends one
transaction from the payer's account to itself with the receipt's statement as the input: it shows the
record existed by that block (not when it was first written). It costs gas and links the hash to that
address for good.

```js
import { sealReceipt, verifySeal, compareReceipts } from "nirium-avalanche";

const seal = await sealReceipt({ doc: refusal, account });        // mainnet needs allowMainnet: true
const { ok } = await verifySeal(refusal, { tx: seal.tx });

const r = await compareReceipts({ decision, payment });           // reads the transfer from the chain
r.differences;                                                   // e.g. ["amount"], or [] when nothing changed
```

`compareReceipts` lists differences; it does not decide who is right. Without `payment` it reads from the
token contract whether the decision's nonce was ever used.

## Post-quantum signature

A receipt can also carry an ML-DSA-65 (NIST FIPS 204) signature over the same statement the payer
signs with EIP-191. The payer registers sha-256 of that key once, from its own address, in
`NiriumPqKeyRegistry` (C-Chain `0xE7791Fa06FE503AacE8fa4f6FC2DFdc3922ba0a0`, Fuji `0x3aE0F4004bb67B8f754DE1fa8EA666A1B301D5b3`); the verifier accepts the
key only if it was registered in a block before the payment.

```js
import { pqKeygen, registerPqKey, bindReceipt, verifyReceipt } from "nirium-avalanche";

const pq = pqKeygen();               // keep pq.seed safe: it rebuilds the key pair
await registerPqKey({ account, publicKey: pq.publicKey, network: "eip155:43113" }); // once, ever
const receipt = await bindReceipt({ tx, network: "eip155:43113", ref: "order-42", signer: account, pqSigner: pq });
const { ok } = await verifyReceipt(receipt, { requirePq: true });
```

`npx -p nirium-avalanche nirium-verify-evm receipt.json --require-pq` does the same from the command
line. It protects the receipt, not the payment (the payment stays signed with secp256k1). The
ML-DSA check runs in the verifier, not in a contract: C-Chain has no ML-DSA precompile.

Receipts are tamper-evident, not tamper-proof, and they do not prove that goods or a service
were delivered. Non-custodial: every key stays with whoever pays or receives. No external audit
yet. Report security problems privately: [SECURITY.md](https://github.com/nirium-protocol/nirium-avalanche/blob/main/SECURITY.md).

License: Apache-2.0
