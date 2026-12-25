# Receipt extensions (v1)

Optional additions to `nirium-payment-binding-v1` and `nirium-decision-v1`. They are the same on every
chain Nirium runs on. None of them changes the version string: a receipt without them is exactly what
it was before, and a verifier that predates them still checks the hash and the payer's signature,
because every addition lives inside `record` and is covered by `content_sha256`.

A verifier that knows these extensions checks each one that is present. A malformed one makes the
receipt INVALID.

## 1. Canonical form: RFC 8785 (JCS)

`canonical(record)` is the JSON Canonicalization Scheme of [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785):
keys sorted by UTF-16 code units, no whitespace, numbers and strings serialized as ECMAScript
`JSON.stringify` writes them. This is what Nirium receipts have always used; it is now stated and
tested against the RFC's published vectors.

A producer or verifier MUST refuse to canonicalize, instead of guessing, when the value has:

- a number that is not finite (`NaN`, `Infinity`);
- a string or key with a lone surrogate (not valid Unicode);
- a value that JSON cannot carry: `undefined` (inside an array), a function, a symbol, a `bigint`.

Amounts stay decimal strings of base units, so no amount ever depends on number formatting.

## 2. Attempt identity (`attempt`)

One id for one payment attempt, the same in the decision receipt and in the payment receipt that
follows it, so a reader can join "the policy allowed this" with "this transfer settled it", or see
that a refused attempt never settled.

```
attempt = sha256_hex( canonical({ amount, asset, from, network, nonce, resource, to }) )
```

The seven values are the ones the payer's key authorized: base-unit amount (string), asset (mint or
token contract), payer, CAIP-2 network, the x402 nonce, the same value the payment receipt keeps in `x402.nonce` (Solana: the Memo text;
EVM: the EIP-3009 nonce), the paid URL, and the payTo address. They are
taken from what the policy decoded from the transaction or typed data, never from what the seller
said.

- Decision receipt: `record.intent.attempt`. The verifier recomputes it from `record.intent`.
- Payment receipt (x402 only, with `x402.resource` present): `record.payment.attempt`. The verifier
  recomputes it from `record.payment` (`nonce` and `resource` from `x402`).

A direct transfer (no x402) has no attempt.

## 3. Refusal codes (`decision.code`)

A decision receipt for `DENY` or `WAIT` MAY carry one code from this closed list. Free text stays in
`decision.reason`; the code is what software reads.

| Code | Outcome | Evidence class | Meaning |
|---|---|---|---|
| `ASSET_NOT_ALLOWED` | DENY | `policy` | The token is not on the payer's allowlist |
| `PAYTO_NOT_ALLOWED` | DENY | `policy` | The destination is not on the payer's allowlist |
| `PAYTO_MISMATCH` | DENY | `external` | The seller publishes payout proofs and this payTo is not in them (§5) |
| `FEE_PAYER_NOT_ALLOWED` | DENY | `policy` | The fee payer is not an allowed facilitator |
| `AMOUNT_OVER_LIMIT` | DENY | `intent` | The amount is above the payer's per-payment limit |
| `NEEDS_APPROVAL` | WAIT | `intent` | The amount needs a person to approve it |
| `OTHER` | DENY or WAIT | `policy` | Anything else; see `reason` |

Evidence class says what a reader needs to check the refusal:

- `intent`: the fields in `record.intent` together with the payer's stated limit;
- `policy`: the payer's own configuration, which the receipt does not contain;
- `external`: something the policy fetched from a third party; `record.decision.evidence` says what
  and when (§5).

The verifier checks that the code is on the list and that it matches the outcome (`NEEDS_APPROVAL`
only with `WAIT`, every other code except `OTHER` only with `DENY`). Other outcomes (`EXPIRED`,
`UNBOUND`, `TIMEOUT`...) are already codes and carry no `code`.

## 4. The seller's receipt (`seller`)

When the seller returns a signed receipt of the x402 Offer and Receipt extension
(`SettlementResponse.extensions["offer-receipt"].info.receipt`), the payer can bind it into its own
payment receipt:

```json
"seller": { "format": "jws", "sha256": "<sha256 hex of canonical(receipt object as received)>" }
```

`format` is copied from the seller's receipt (`jws` or `eip712`). The payer's receipt then says, in
the payer's name, "for this transfer the seller gave me this receipt". The two compose: the seller's
says it delivered, ours says who paid, which transfer, and why.

Given the seller's receipt object, a verifier checks:

1. `sha256(canonical(receipt)) == seller.sha256` and `receipt.format == seller.format`;
2. from its payload (the `payload` object for `eip712`, the decoded middle part of the JWS for `jws`):
   `network == payment.network`, `payer == payment.from`, `resourceUrl == x402.resource` when the
   receipt names a resource, and `transaction == payment.tx` when the seller filled it in.

That does **not** say who signed the seller's receipt, and results say so. For the `eip712` format a
verifier can also check the signer, when the caller states which address it expects: `payTo` (the
address that was paid) or one the seller publishes. The expected address is required because an EIP-712
signature does not name its signer: recovery returns some address even for an altered receipt. The
domain is always `{ name: "x402 receipt", version: "1", chainId: 1 }`, whatever network was paid on.

Not checked here: the signature of a `jws` receipt, and how an address or key is tied to the seller's
site (the extension's §4.5). Both are the job of the x402 verifier (`@x402/extensions`).

Without the seller's receipt object, the reference is reported as present and not checked.

## 5. Payout proofs before signing (`PAYTO_MISMATCH`)

The payer's policy can check that the payTo of a 402 is one the seller publishes, following the
draft [x402 Payout Proofs](https://github.com/x402-foundation/x402/issues/4320) (version
`x402payto1`). Not a standard yet; supported here because it catches a hijacked endpoint that
redirects payments, and it never blocks a seller who publishes nothing.

Sources, for the exact host of the paid URL:

- DNS TXT at `_x402-payto.<host>`, through DNS over HTTPS;
- `https://<host>/.well-known/x402-payto.json`, no redirects, at most 64 KB, at most 20 entries.

When DNS has any proof, only DNS counts. Only proofs in the payTo's chain family count (the CAIP-2
namespace; `n` / `namespace` in the proof; a `0x` address with 40 hex digits is `eip155`).

| Outcome | Policy |
|---|---|
| `verified` | The payTo is listed: continue with the other rules |
| `mismatch` | Proofs in that family exist and the payTo is not in them: `DENY`, code `PAYTO_MISMATCH` |
| `forwarded`, `absent`, `malformed`, `unchecked` | No verdict: continue with the other rules |

A `mismatch` decision receipt records `decision.evidence`:

```json
"evidence": { "check": "x402payto1", "fetchedAt": "<ISO-8601 UTC>", "host": "<host>", "source": "dns | site" }
```

A host that serves 402s for others (a relay) may list those payees in its file under `forwarded`, signed
(EIP-191) by a wallet it proves at the deciding level. A payTo in a valid list reads `forwarded`: no
verdict, as for `absent`, and never `verified`. A list that is unsigned, over 256 addresses, signed for
another domain or by an unproven wallet is ignored, and the result says why (`forwardedList`).

Signatures in proofs (EIP-191 for `0x` addresses, ed25519 over the same message for Solana
addresses) are checked and reported with the result, but never change the outcome, as the draft
says. A `0x` signature that recovers to another address is reported `unverifiable` (it may be a
contract wallet, which needs an on-chain ERC-1271 call this check does not make).

Limits of this version: the exact host only (no parent domains, no Public Suffix List, so a proof
published only on a parent domain reads `absent`), no history (`hold` is not applied, so `held` is
never reported). The check is off unless the payer turns it on. Checked on 16 Dec 2026 against the 24 cases of the
draft's own vectors (`docs/payout-proof-vectors.json` 1.1.0 in benmcalillycreative/x402-trust-board):
the same outcome, level and forwarded-list status in all of them. That file is not copied here.

## 6. What the payer received (`response`)

```json
"response": { "sha256": "<sha256 hex of the response body bytes>" }
```

The body as the client read it, after any content coding was removed. It makes the receipt say
"I paid for this and received these bytes". Given the body, a verifier recomputes the hash. It does
not say the content was correct; it says what arrived.

## 7. A ledger date (the seal)

A receipt says what its signer declares, not when. A payment receipt is dated by its transfer's block;
a refusal has nothing on chain. A **seal** gives any receipt a ledger date: an ordinary transaction
whose input is exactly the UTF-8 text of the statement the receipt already signs:

```
nirium-audit-v1:<content_sha256>
```

No contract, no new field: the seal is named apart, by its transaction hash, so the receipt's bytes and
its CID do not change. The reference producer sends 0 from the payer's account to itself.

A verifier checks that the transaction is in a block of the receipt's network, that it succeeded, and
that its whole input is that text. Then: **the record existed by that block's time.** Anyone may send
the seal; the result says whether the payer did. It does not say when the record was first written, nor
that it is true. The hash becomes public and tied to the sending address.

## 8. Authorized against paid

Given a decision receipt and a payment receipt, a reader can see what changed between what the policy
authorized and what was paid. They belong to the same payment when network, payer, asset and nonce are
equal: the nonce is what the payer's key authorizes once. The `attempt` id is not used for this, because
it also covers the amount and the payTo, so a changed amount would read as another attempt.

Then amount, payTo and resource are compared across three sources: the decision, the payment receipt
and the transfer on chain (which has no resource). The result lists what differs, and whether a refused
payment was paid anyway. With a decision alone, the token's `authorizationState(from, nonce)` says
whether that nonce was used: `false` means no payment with it has settled up to the block that was read;
`true` means it was used **or** cancelled by the payer.

It reports differences. It does not decide who is right, and a change can be legitimate.

## Where each one goes

| Field | Payment receipt | Decision receipt |
|---|---|---|
| `attempt` | `record.payment.attempt` | `record.intent.attempt` |
| `code`, `evidence` | | `record.decision.code`, `record.decision.evidence` |
| `seller` | `record.seller` | |
| `response` | `record.response` | |
| seal | outside the receipt: a transaction hash | outside the receipt: a transaction hash |

## Conformance vectors

`vectors/` holds documents with the verdict each one must get from the offline checks (format,
canonical form, hash, payer signature, the extensions above), and the RFC 8785 vectors. The
on-chain part of a payment receipt is not in them. Any implementation can run them;
[`vectors/README.md`](../vectors/README.md) says how.

## In this repository

| Piece | Where |
|---|---|
| Canonical form, attempt, codes, seller and response checks | `avalanche/verify-evm-core.mjs` (`canonicalize`, `attemptOf`, `paymentExtensionChecks`, `decisionExtensionChecks`, `verifyBindingDocument`) |
| Producing them | `bindReceipt({ sellerReceipt, responseBody })`, `sellerReceiptOf(response)`, `decisionRecord()` |
| Refusal codes and payout proofs in the reference policy | `avalanche/policy/rules-policy.mjs` (`payToProof`), `avalanche/policy/payto-proof.mjs` |
| Command line | `nirium-verify-evm receipt.json --seller-receipt seller.json --response-body body.bin` |
| Who signed the seller's receipt (`eip712`) | `avalanche/verify-evm-seller.mjs`; `verifyReceipt(doc, { sellerReceipt, sellerSigner: "payTo" })`; `--seller-signer payTo` |
| The seal | `avalanche/verify-evm-seal.mjs` (`verifySeal`), `avalanche/sdk/seal.mjs` (`sealReceipt`); `--seal <tx>` |
| Authorized against paid | `avalanche/sdk/compare.mjs` (`compareReceipts`); `--decision decision.json`; the demo's `/compare` page |

On EVM networks the attempt uses the values as both receipts write them: checksummed addresses and
the EIP-3009 nonce in lowercase hex. A payment receipt whose `x402.resource` is `"unknown"` (the
paid URL was not given) has no attempt. Payout-proof signatures are read for `0x` addresses only;
a proof of another family never matches an EVM payTo.
