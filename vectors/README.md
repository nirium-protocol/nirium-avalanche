# Conformance vectors

Test data for anyone who writes or checks Nirium receipts in another language or on another chain.
What the fields mean: [docs/receipt-extensions-v1.md](../docs/receipt-extensions-v1.md),
[docs/payment-binding-v1.md](../docs/payment-binding-v1.md),
[docs/decision-receipt-v1.md](../docs/decision-receipt-v1.md).

## `jcs/`: canonical form

The six published RFC 8785 vectors (`input/*.json` must canonicalize to the exact bytes of
`output/*.json`). See [jcs/README.md](jcs/README.md) for where they come from.

## `receipts/`: receipts and their verdict

One case per file:

```json
{
  "id": "p05-seller-eip712",
  "kind": "payment-binding",
  "expect": "valid",
  "description": "what the case tests",
  "inputs": { "sellerReceipt": { }, "responseBody": "text, as UTF-8 bytes" },
  "doc": { }
}
```

- `kind`: `payment-binding` (`nirium-payment-binding-v1`) or `decision` (`nirium-decision-v1`).
- `expect`: the verdict of the **offline** checks: format, canonical form, `content_sha256`, the
  payer's EIP-191 signature over `nirium-audit-v1:<content_sha256>`, and every extension present.
  A payment receipt's transfer on chain is not part of the vectors: the transaction in them is made
  up, so a full verifier fails them on the chain step, by design.
- `inputs`: what the verifier is given besides the document. Without `sellerReceipt`, a `seller`
  field is reported as present and not checked; the same for `response` without `responseBody`.
- Every `invalid` case changes one thing, so it fails one check for one reason (`description`).

The payer key is a test key whose private key is public on purpose:
`sha256("nirium receipt vectors: payer")` as a secp256k1 private key; receipts are signed with EIP-191. Seller receipts carry placeholder signatures: the vectors test the digest and
the payload fields a payer binds, never the seller's own signature. That check has its own tests, with a
receipt signed by the official `@x402/extensions` package (`avalanche/sdk/test/seal-compare.test.mjs`).

`d04-allowed-joins-payment` and `p02-attempt` describe the same attempt: their `intent.attempt` and
`payment.attempt` are equal.

## Running them

```bash
cd avalanche && node --test test/vectors.test.mjs
```

`avalanche/test/vectors-build.mjs` writes these files; the test fails if they differ from what it
builds.
