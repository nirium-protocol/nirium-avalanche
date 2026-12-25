# nirium-decision-v2 (draft)

**Status: draft for review in [nirium#593](https://github.com/nirium-protocol/nirium/issues/593).
Nothing here is implemented yet.** These are proposed contract semantics. They are not a
description of how KINEGuard or any other engine works today. The fixture tables below are
documented scenarios, not executed conformance results.

**Candidate 3 (12 Dec 2026).** Revision 7 makes two rules explicit after @CodeDeityX shared the
full list of 110 differences his AION verifier found against candidate 1. No expected result changes,
so every run made against candidate 2 stays valid against candidate 3. One of the 110 was the V5
error fixed in revision 6. Four point to a real gap: V5 is a WARN with no payment shown, and the spec
only said that a refusal makes the payment results `not_applicable`. The other 105 already follow
from rules the text states. The most common pattern (59 rows) read an `unavailable` input as a
failed one, which the wording allowed, so that is now explicit too. The checker enforces both rules,
and the candidate is tag `decision-v2-candidate-3`.

**Candidate 2 (12 Dec 2026).** Revision 6 fixes one expected result found by @CodeDeityX's
independent verifier (AION): in V5, `warn_before_continuation` was `not_applicable`, but the dependency
rule in "Results" makes it `not_checked` when `payer_approved_after_warn` is `unavailable`. The checker
now enforces every dependency rule on all 46 fixtures, so this class of mistake fails CI. The
candidate is tag [`decision-v2-candidate-2`](https://github.com/nirium-protocol/nirium-avalanche/tree/decision-v2-candidate-2),
with the inventory in [`decision-receipt-v2.sha256`](decision-receipt-v2.sha256). Candidate 1 stays as
published, so runs already made against it remain comparable.

**Candidate 1 (11 Dec 2026), frozen.** This text, the fixture generator, the checker and the 46
fixtures at tag [`decision-v2-candidate-1`](https://github.com/nirium-protocol/nirium-avalanche/tree/decision-v2-candidate-1)
are the candidate. Their SHA-256 inventory is [`decision-receipt-v2.sha256`](decision-receipt-v2.sha256)
(from the repo root: `sha256sum -c docs/decision-receipt-v2.sha256`). CI checks that inventory,
regenerates the fixtures byte for byte and runs `npm run test:decision-v2` on every push. The
specification was reviewed by @CodeDeityX at revision 4 in #57. Conformance is not demonstrated
yet: that needs an independent verifier to run the 46 vectors and publish every result, including
`failed`, `unverifiable`, `unavailable` and `not_checked`. If a run finds a discrepancy, this candidate
stays as it is and a new revision documents the change; expected results are never edited after the
fact.

Revision 2 (11 Dec 2026) answers @CodeDeityX's review in
[#57](https://github.com/nirium-protocol/nirium-avalanche/pull/57); revision 3 adds @septagos's
independent pass in [nirium#593](https://github.com/nirium-protocol/nirium/issues/593); revision 4
closes @CodeDeityX's second pass on revision 2; revision 5 comes from writing the fixtures. The
change list is at the end.

`nirium-decision-v1` has one signer, the payer. v2 adds a second, separate signature for the policy
engine that made the decision, and it makes the verifier report each guarantee on its own. A valid
signature never stands in for trust, a decision never stands in for an authorization, a facilitator's
word never stands in for the network, and a time the signer wrote never stands in for a time someone
else can check.

## Canonical bytes

Every hash and signature in this document covers canonical JSON:

- UTF-8, no whitespace, object keys sorted recursively by UTF-16 code units, strings escaped the way
  `JSON.stringify` writes them. This is the same rule as v1 and `payment-binding-v1`.
- Values are limited to strings, booleans, arrays, objects and integers in the safe range
  (|n| < 2^53). No floats; amounts are decimal strings. Under that restriction the output is the
  same as [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785.html) (JCS), so any JCS library
  produces the same bytes.
- The fixtures ship the canonical bytes and their sha256 for every case, so another language can
  check byte equality before checking signatures.

Two hashes are used:

- `content_sha256 = sha256(canonical(record))`. Both signatures cover it.
- `document_sha256 = sha256(canonical(document))` over the whole document, signatures included.
  This is what an anchor must cover (see "Time").

## Document

```json
{
  "version": "nirium-decision-v2",
  "content_sha256": "<sha256 hex of canonical(record)>",
  "record": {
    "version": "nirium-decision-v2",
    "decision": {
      "outcome": "WARN",
      "reason": "recipient first seen 2 minutes ago"
    },
    "engine": {
      "id": "<engine identifier, chosen by the engine>",
      "keyId": "<identifier of the engine key that signs below>",
      "policyId": "<policy identifier>",
      "policyVersion": "<policy version>"
    },
    "validity": {
      "notBefore": "<RFC 3339 UTC, as stated by the engine>",
      "notAfter": "<RFC 3339 UTC, as stated by the engine>"
    },
    "freshness": {
      "network": "<CAIP-2 of the chain the block comes from>",
      "blockHash": "<hash of a recent block, optional>"
    },
    "intent": {
      "amount": "10000",
      "asset": "<SPL mint | ERC-20 address | Stellar asset>",
      "contextHash": "<sha256 hex the policy bound its answer to>",
      "decimals": 6,
      "from": "<payer>",
      "method": "GET",
      "network": "<CAIP-2>",
      "nonce": "<payment nonce or request id>",
      "payloadHash": "<hash of the exact payment authorization>",
      "resource": "<paid URL>",
      "to": "<recipient>"
    },
    "labels": ["selftest"],
    "purpose": { "note": "<short, no personal data>", "ref": "<order reference>" }
  },
  "engine": {
    "alg": "ed25519 | eip191-secp256k1",
    "keyId": "<same as record.engine.keyId>",
    "key": "<engine public key or address>",
    "signature": "<base64 | 0x hex>",
    "statement": "nirium-decision-v2:engine:<content_sha256>"
  },
  "agent": {
    "alg": "ed25519-solana | ed25519-stellar | eip191-secp256k1",
    "key": "<payer>",
    "signature": "<base64 | 0x hex>",
    "statement": "nirium-decision-v2:payer:<content_sha256>"
  },
  "network": "<same as record.intent.network>"
}
```

Normative checks, all required before any result is reported:

- `version == record.version == "nirium-decision-v2"`. The version is inside the signed record.
- `network == record.intent.network`. The network is inside the signed record.
- `engine.keyId == record.engine.keyId`, and `agent.key == record.intent.from`.
- The statements are exactly the two strings above. Both carry the version and the role, so:
  - an engine signature can never be replayed as a payer signature, or the reverse;
  - a v2 payer signature can never pass as a v1 one. v1 verifiers check `nirium-audit-v1:<hash>`,
    which a v2 payer never signs.
- No top-level fields other than `version`, `content_sha256`, `record`, `engine`, `agent` and
  `network`. Any other signature field (`pq`, `slh` or unknown) fails the document. A verifier never
  shows a signature it did not check.

### Outcomes

`ALLOWED`, `DENY`, `WAIT`, `WARN`, and the v1 refusals (`TIMEOUT`, `ENGINE_ERROR`, `EXPIRED`,
`UNBOUND`, `MALFORMED`, `STALE`, `VERSION_UNAVAILABLE`, `SIGNER_CHANGED`, `CLOCK_INVALID`).

- `SIGNED` from v1 is gone from the decision. Whether the payer signed the payment is a separate
  result (`payment_authorization`), not something the engine declares.
- `WARN` is its own outcome, kept as the engine returned it. It is advisory. It never maps to
  `ALLOWED`, and a verifier never reads it as permission to pay.
- `WAIT` stays distinct from `WARN`: an operation waiting for approval is not a warning.
- "Engine authorized" means exactly this: `engine_signature` is `verified` and `engine_outcome` is
  `ALLOWED`. Nothing else produces it.

### Hash-only mode

The document carries `version`, `content_sha256`, both signatures and `network`, without `record`.
Both signatures can be checked against their statements, and the envelope (version, field set,
statement format) can be checked. `record_binding`, which covers the hash match and every equality
that needs the record, is `unavailable`, and so is everything else that lives in the record
(outcome, policy, payer binding, intent).

**Top-level fields that duplicate record content are ignored when the record is absent, never used
as facts.** That covers the whole class, not one field: `network`, `engine.keyId` (stands in for
`record.engine.keyId`) and `agent.key` (stands in for `record.intent.from`). Without the record the
equalities in the normative checks cannot be enforced, so a same-family relabel (`eip155:43113` to
`eip155:43114`), a swapped key id or a payer that is not the one in the record must never be reported
as checked. The signatures still prove which keys signed `content_sha256`; they do not prove what
that content says.

## Payment after a WARN

If the payer decides to pay after a `WARN`, that is a second document, signed by the payer alone:

```json
{
  "version": "nirium-warn-continuation-v1",
  "content_sha256": "<sha256 hex of canonical(record)>",
  "record": {
    "version": "nirium-warn-continuation-v1",
    "warnReceipt": "<content_sha256 of the WARN decision receipt>",
    "payer": "<same as the WARN receipt's record.intent.from>",
    "network": "<same as the WARN receipt's record.intent.network>",
    "payloadHash": "<same as the WARN receipt's record.intent.payloadHash>",
    "nonce": "<same as the WARN receipt's record.intent.nonce>",
    "decidedAt": "<RFC 3339 UTC, as stated by the payer>",
    "note": "<short, optional>"
  },
  "agent": {
    "alg": "...",
    "key": "<payer>",
    "signature": "...",
    "statement": "nirium-warn-continuation-v1:payer:<content_sha256>"
  },
  "network": "<same as record.network>"
}
```

Normative checks:

- The referenced WARN receipt must be presented, with its record, and must itself pass. A
  continuation whose `warnReceipt` matches no presented receipt is `unavailable`, never `verified`.
  So is one whose WARN receipt was only presented hash-only: a pointer to a hash cannot show the
  outcome, the payer or the payment, so none of the checks below can run.
- The referenced receipt's outcome must be `WARN`. Pointing to `DENY`, `WAIT` or any other outcome
  fails: a payer's continuation does not override a denial or meet an approval that is still pending.
- `agent.key == record.payer ==` the WARN receipt's `record.intent.from`. Another wallet cannot
  continue someone else's WARN.
- `record.network`, `record.payloadHash` and `record.nonce` equal the WARN receipt's intent. The
  continuation covers that exact payment; a different amount or recipient is a new intent and needs
  a new decision.
- `network == record.network`, and no signature other than `agent`. An `engine` signature fails: the
  engine did not approve the continuation and the format must not let it look as if it did.

What the order of events can and cannot show:

- The `warnReceipt` hash identifies which WARN record the continuation is about. It establishes no
  order in time: anyone who knows the WARN record's content can compute that hash, before or after
  the engine signed it.
- An order between the WARN and the continuation is established only by anchors of both
  `document_sha256` values, and only when the WARN's anchor is earlier than the continuation's
  lower bound (its own `freshness`, if any). Otherwise the order is `unverifiable`.
- `decidedAt` is the payer's own statement. Whether the continuation existed before the payment is
  established only by an anchor of the continuation's `document_sha256` earlier than the transfer
  time.

The verifier reports this as `payer_approved_after_warn`, separate from "engine authorized" and from
`payment_authorization`.

## Time

There are three different times, and none is used for another:

| Time | Where it comes from | What it establishes |
| --- | --- | --- |
| Claimed decision time | `record.validity` (and `decidedAt` on a continuation) | Only what the signer stated. Never verified |
| Transfer time | Block time of the transfer bound with `payment-binding-v1` | When the transfer happened. Nothing about when the receipt was signed |
| Receipt exists by | An anchor of `document_sha256`: a ledger transaction carrying it, or an RFC 3161 timestamp over it, checked independently | The full signed document existed no later than that time (upper bound). Not when the engine actually ran |
| Receipt formed after | `record.freshness.blockHash`, a block the verifier confirms on `freshness.network` | The record, and so both signatures over it, were made after that block (lower bound). Nothing about the upper side |

- An anchor must cover `document_sha256`, which includes both signatures. An anchor of
  `content_sha256` alone proves the record bytes existed, not that either signature did, so it does
  not count.
- An anchor gives an upper bound only, and `freshness` gives a lower bound only. A signing time is
  pinned to an interval only when both exist.
- A receipt signed after a payment and given an earlier `validity` looks exactly like an honest one
  unless an anchor earlier than the transfer exists. An anchor later than the transfer does not show
  the opposite: the receipt may have been signed before the payment and anchored afterwards. Only
  a lower bound later than the transfer (a `freshness` block after it) shows the receipt was made
  after the payment.
- Anchoring stays optional. A receipt without one is reported as `unanchored`, not rejected and not
  passed as anchored.

## Trust in the engine is the receiver's call

A valid engine signature proves which key signed. Whether the receiver accepts that engine is a separate
decision, and the receiver makes it, not the engine. The engine never signs or attests the receiver's
list.

The receiver keeps trust snapshots:

```json
{
  "version": "nirium-engine-trust-v1",
  "engines": [
    {
      "id": "<engine id>",
      "keyId": "<key id>",
      "thumbprint": "<RFC 7638 thumbprint of the key's JWK form>",
      "alg": "ed25519",
      "key": "<public key>",
      "policies": ["<policyId>"],
      "validFrom": "<RFC 3339 UTC>",
      "validUntil": "<RFC 3339 UTC, optional>",
      "revokedAt": "<RFC 3339 UTC, optional>"
    }
  ]
}
```

- Two identifiers, two jobs:
  - **Snapshot fingerprint**, `sha256:` + `sha256(canonical(snapshot))`, binds the whole snapshot:
    keys, policy scopes and revocations. It goes in the verification record, so a past check names
    exactly which unedited snapshot it used.
  - **Key thumbprint** (RFC 7638), on each key entry, is the stable name of one key across
    snapshots. The same key appears in successive snapshots under different snapshot fingerprints,
    so key history and revocation are resolved by thumbprint. This is the per-key form
    x402-foundation/wg-identity#56 is converging on.
- A snapshot is never edited; a change makes a new snapshot with a new fingerprint.

The signing time is only known as an interval, `[receipt_formed_after, receipt_exists_by]`, and
either end may be missing. Key validity is judged against that interval, never against a single
point:

- `verified` only when the whole interval is known and falls inside the key's validity: `validFrom`
  at or before `receipt_formed_after`, and `receipt_exists_by` earlier than `revokedAt` and
  `validUntil` (when present).
- `failed` when the whole interval falls outside it: `receipt_exists_by` earlier than `validFrom`,
  or `receipt_formed_after` at or after `revokedAt` or `validUntil`.
- `unverifiable` in every other case, including a missing end of the interval.

That is one of three trust results, each a separate claim:

1. **`engine_trust_now`:** under snapshot S, the key covers this policy and is valid at the moment
   of the check. It does not use the receipt's time at all and says nothing historical. A key
   revoked or expired in S is `failed` here, whenever it was revoked.
2. **`engine_trust_at_signing`:** under snapshot S, the key covers this policy and is valid for the
   whole signing interval (the rules above). With no anchor and no `freshness`, it is
   `unverifiable`.
3. **`historical_acceptance`:** only when the receiver produced a verification record (below) that
   is signed by the receiver and whose `document_sha256` is anchored. Then a later reader can show
   which snapshot the receiver used and that the record existed by the anchor time. A
   content-addressed snapshot alone proves what S says, not that S was the one in force.

For the first two:

- Key not in S, or `record.engine.policyId` outside the key's `policies`: `failed`.
- S cannot be fetched: `unavailable`.

### Receiver verification record

Same shape as the other documents, so the signed bytes are exact:

```json
{
  "version": "nirium-verification-v1",
  "content_sha256": "<sha256 hex of canonical(record)>",
  "record": {
    "version": "nirium-verification-v1",
    "decision": "<document_sha256 of the decision receipt>",
    "trustSnapshot": "sha256:<snapshot fingerprint>",
    "verifier": "<tool and version>",
    "checkedAt": "<RFC 3339 UTC, as stated by the receiver>",
    "results": { "engine_signature": { "status": "verified", "evidence": "..." } }
  },
  "receiver": {
    "alg": "ed25519 | eip191-secp256k1",
    "key": "<receiver public key or address>",
    "signature": "<base64 | 0x hex>",
    "statement": "nirium-verification-v1:receiver:<content_sha256>"
  }
}
```

- `content_sha256 = sha256(canonical(record))`; the receiver signs the UTF-8 statement, the same way
  the payer and the engine do. `version == record.version`. No other top-level fields.
- An anchor for it covers its `document_sha256`, as with decision receipts.
- `receiver` is optional. Without it the document has the same fields minus `receiver`.

Unsigned, it records a local conclusion that can be reproduced. Signed and anchored, it is the
evidence for historical receiver acceptance. It is never signed by the engine or the payer.

## Results

Every result is an object `{ "status": ..., "evidence": ..., ... }`. No result is inferred from
another. The allowed statuses differ per result.

A result whose inputs failed is not evaluated and reads `not_checked`; it never inherits a status:

- `envelope` failed: every other result is `not_checked`.
- `record_binding` failed: every result after it is `not_checked`.
- `engine_signature` failed: `engine_outcome`, `engine_trust_now`, `engine_trust_at_signing` and
  `historical_acceptance` are `not_checked`.
- `payer_approved_after_warn` failed or unavailable: `warn_before_continuation` is `not_checked`.

An `unavailable` input is not a failed one. It never turns a later result into `not_checked`,
except where a rule above names `unavailable` (the last one). A hash-only document, for example,
reports what lives in the record as `unavailable`, not `not_checked`. `not_checked` appears only where
one of these rules asks for it.

| Result | Statuses | Extra fields | What `verified` means | Checked against |
| --- | --- | --- | --- | --- |
| `envelope` | verified, failed | | Version, field set and statement format are valid, and both statements name `content_sha256` | The document |
| `record_binding` | verified, failed, unavailable | | `content_sha256` matches the record and every equality in the normative checks holds | The record |
| `network` | verified, unavailable | `value` | The network is inside the signed record | `record.intent.network` |
| `engine_signature` | verified, failed | | The engine key signed `nirium-decision-v2:engine:<hash>` | `engine.key` |
| `engine_outcome` | verified, unavailable | `value` | The outcome is the one the engine signed | `record.decision.outcome` |
| `engine_trust_now` | verified, failed, unavailable | `snapshot` | Under snapshot S, the key covers this policy and is valid now | Trust snapshot and the verification time |
| `engine_trust_at_signing` | verified, failed, unverifiable, unavailable | `snapshot`, `interval` | Under snapshot S, the key covers this policy for the whole signing interval | Trust snapshot and the two receipt times |
| `historical_acceptance` | verified, unavailable | `snapshot`, `existsBy` | A receiver-signed, anchored verification record names S for this decision | Verification record + anchor |
| `payer_signature` | verified, failed | | The payer key signed `nirium-decision-v2:payer:<hash>` | `agent.key` |
| `payer_approved_after_warn` | verified, failed, unavailable, not_applicable | | A valid continuation by the same payer for the same payment | Continuation document |
| `warn_before_continuation` | verified, unverifiable, not_applicable | | The WARN receipt's anchor is earlier than the continuation's lower bound | Anchors of both documents |
| `payment_authorization` | verified, failed, unavailable, not_applicable | | The payment authorization was signed by the payer and hashes to `payloadHash` | EIP-3009 typed data, Soroban auth entry or Solana message |
| `facilitator_claim` | verified, unavailable, not_applicable | `txHash` | The facilitator said it submitted (records the claim, not its truth) | Facilitator response |
| `submission_observed` | verified, unverifiable, not_applicable | `source` | The verifier itself fetched the transaction from a network node, pending or included | Network RPC |
| `transfer_confirmed` | verified, failed, unavailable, not_applicable | | The transfer happened exactly as authorized | Chain, via `payment-binding-v1` |
| `transfer_time` | verified, unavailable, not_applicable | `at` | Block time of that transfer | Chain |
| `receipt_exists_by` | verified, unanchored, failed | `at`, `anchor` | The full signed document existed by `at` | Anchor of `document_sha256` |
| `receipt_formed_after` | verified, unavailable, failed | `at`, `block` | The record was made after block `block` | `record.freshness` and the chain |
| `decision_before_transfer` | verified, unverifiable, failed, not_applicable | | `verified`: `receipt_exists_by.at` is earlier than `transfer_time.at`. `failed`: `receipt_formed_after.at` is later than `transfer_time.at`. Otherwise `unverifiable` | All three times |
| `validity_window` | verified, failed, unavailable, not_applicable | | `transfer_time.at` is inside the engine's stated window | `record.validity` |

Notes:

- `validity_window` only says the payment happened inside the window the engine wrote. It says
  nothing about when the engine wrote it; that is `decision_before_transfer`.
- When no payment is presented (no payment authorization and no facilitator response), the payment
  results, `decision_before_transfer` and `validity_window` are `not_applicable`, whatever the
  outcome: a refusal, a WARN with no continuation shown, or a hash-only document.
  A `DENY` or `WAIT` receipt documents what the signers declared. It does not prove that the payment
  was impossible through any other route.
- A WARN with no continuation shown reports `payer_approved_after_warn` as `unavailable`. The absence
  of a continuation is not proof that nothing was paid.
- A facilitator response alone gives `facilitator_claim: verified` and
  `submission_observed: unverifiable`; with no transfer found, `transfer_confirmed`,
  `transfer_time` and `validity_window` are `unavailable`.

## Fixtures (test keys and synthetic data only)

[`avalanche/fixtures/decision-v2/`](../avalanche/fixtures/decision-v2/) holds one file per case, built
by `avalanche/make-decision-v2-fixtures.mjs`. Each file has the input documents, the trust snapshot,
a synthetic chain view (blocks, anchors, transactions, transfers), the canonical bytes and sha256 of
every document, and the full expected result object.

- **Keys** are derived from public seed strings (`keys.json`), so anyone can rebuild the same bytes.
  They are test keys: never fund them. Signatures are deterministic, so a rebuild is byte-identical.
- **Expected results come from this spec, not from a verifier.** They are a target for independent
  verifiers, not a conformance result.
- **`avalanche/check-decision-v2-fixtures.mjs`** checks what the expectations rest on: canonical
  bytes and hashes, every signature, the payment authorization, anchors, freshness blocks and
  snapshot fingerprints. It also runs this repo's released v1 decision verifier on every decision
  document; all are rejected, and F22 fails on the v1 statement and signature checks.
- EVM family only (`eip191-secp256k1`). ed25519 sets belong in the Solana and Stellar repos.

Cases:

| # | Case |
| --- | --- |
| V1 | ALLOWED, paid, receipt with freshness and anchored before the transfer |
| V2 | ALLOWED, paid, no anchor, no freshness |
| V3 | DENY, no anchor |
| V4 | WAIT, no anchor |
| V5 | WARN, no continuation shown |
| V6 | WARN + payer continuation + payment |
| V7 | Hash-only DENY |
| V8 | DENY with freshness, anchored |
| V9 | V8 plus a receiver-signed, anchored verification record |
| F1 | Amount altered in record |
| F2 | Outcome altered |
| F3 | Engine signature swapped for another engine's |
| F4 | Payer signature altered |
| F5 | engine.keyId differs from record.engine.keyId |
| F6 | Engine key not in the snapshot |
| F7 | record.engine.policyId outside the key's policies |
| F8 | Key revoked after receipt_exists_by, validFrom before receipt_formed_after |
| F9 | Key revoked between receipt_formed_after and receipt_exists_by |
| F10 | Key revoked, receipt has neither anchor nor freshness |
| F11 | Trust snapshot cannot be fetched |
| F12 | Snapshot replaced later; a receiver-signed anchored record names the old one |
| F13 | Transfer time after notAfter |
| F14 | Late-signed receipt: signed after the transfer with a backdated window, no anchor |
| F15 | Receipt anchored after the transfer, no freshness |
| F16 | Anchor covers content_sha256 only, not document_sha256 |
| F17 | Backdated DENY, no anchor |
| F18 | Same record presented with another network outside it |
| F19 | Hash-only, network relabeled within the same family |
| F20 | Extra pq signature field |
| F21 | v2 document given unchanged to each released v1 verifier |
| F22 | Downgrade: version set to nirium-decision-v1, engine block removed, record unchanged |
| F23 | Outer version differs from record.version |
| F24 | Continuation signed by the engine |
| F25 | Continuation pointing to a DENY |
| F26 | Continuation signed by a different wallet than the WARN payer |
| F27 | Continuation with a relabeled network |
| F28 | Continuation with a different payloadHash |
| F29 | Continuation whose warnReceipt matches no receipt shown |
| F30 | Facilitator response only, transaction not found on the network |
| F31 | Continuation whose WARN receipt was only presented hash-only |
| F32 | Hash-only document with swapped engine.keyId and a re-signed agent.key |
| F33 | Late-signed receipt: freshness block later than the transfer |
| F34 | Anchored before the transfer, no freshness |
| F35 | receipt_exists_by earlier than the key's validFrom |
| F36 | Continuation and WARN both unanchored |
| F37 | Verification record whose signed bytes no longer match its record |

Expected status of every result (`V` verified, `F` failed, `?` unverifiable, `U` unavailable,
`A` unanchored, `-` not_applicable, `NC` not_checked; generated from the files):

| # | envelope | record_binding | network | engine_signature | engine_outcome | engine_trust_now | engine_trust_at_signing | historical_acceptance | payer_signature | payer_approved_after_warn | warn_before_continuation | payment_authorization | facilitator_claim | submission_observed | transfer_confirmed | transfer_time | receipt_exists_by | receipt_formed_after | decision_before_transfer | validity_window |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| V1 | V | V | V eip155:43113 | V | V ALLOWED | V | V | U | V | - | - | V | V | V | V | V | V | V | V | V |
| V2 | V | V | V eip155:43113 | V | V ALLOWED | V | ? | U | V | - | - | V | V | V | V | V | A | U | ? | V |
| V3 | V | V | V eip155:43113 | V | V DENY | V | ? | U | V | - | - | - | - | - | - | - | A | U | - | - |
| V4 | V | V | V eip155:43113 | V | V WAIT | V | ? | U | V | - | - | - | - | - | - | - | A | U | - | - |
| V5 | V | V | V eip155:43113 | V | V WARN | V | ? | U | V | U | NC | - | - | - | - | - | A | U | - | - |
| V6 | V | V | V eip155:43113 | V | V WARN | V | ? | U | V | V | ? | V | V | V | V | V | A | U | ? | V |
| V7 | V | U | U | V | U | U | U | U | V | - | - | - | - | - | - | - | A | U | - | - |
| V8 | V | V | V eip155:43113 | V | V DENY | V | V | U | V | - | - | - | - | - | - | - | V | V | - | - |
| V9 | V | V | V eip155:43113 | V | V DENY | V | V | V | V | - | - | - | - | - | - | - | V | V | - | - |
| F1 | V | F | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC |
| F2 | V | F | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC |
| F3 | V | V | V eip155:43113 | F | NC | NC | NC | NC | V | - | - | - | - | - | - | - | A | U | - | - |
| F4 | V | V | V eip155:43113 | V | V DENY | V | ? | U | F | - | - | - | - | - | - | - | A | U | - | - |
| F5 | V | F | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC |
| F6 | V | V | V eip155:43113 | V | V DENY | F | F | U | V | - | - | - | - | - | - | - | A | U | - | - |
| F7 | V | V | V eip155:43113 | V | V DENY | F | F | U | V | - | - | - | - | - | - | - | A | U | - | - |
| F8 | V | V | V eip155:43113 | V | V DENY | F | V | U | V | - | - | - | - | - | - | - | V | V | - | - |
| F9 | V | V | V eip155:43113 | V | V DENY | F | ? | U | V | - | - | - | - | - | - | - | V | V | - | - |
| F10 | V | V | V eip155:43113 | V | V DENY | F | ? | U | V | - | - | - | - | - | - | - | A | U | - | - |
| F11 | V | V | V eip155:43113 | V | V DENY | U | U | U | V | - | - | - | - | - | - | - | A | U | - | - |
| F12 | V | V | V eip155:43113 | V | V DENY | F | ? | V | V | - | - | - | - | - | - | - | V | V | - | - |
| F13 | V | V | V eip155:43113 | V | V ALLOWED | V | V | U | V | - | - | V | V | V | V | V | V | V | V | F |
| F14 | V | V | V eip155:43113 | V | V ALLOWED | V | ? | U | V | - | - | V | V | V | V | V | A | U | ? | V |
| F15 | V | V | V eip155:43113 | V | V ALLOWED | V | ? | U | V | - | - | V | V | V | V | V | V | U | ? | V |
| F16 | V | V | V eip155:43113 | V | V ALLOWED | V | ? | U | V | - | - | V | V | V | V | V | A | U | ? | V |
| F17 | V | V | V eip155:43113 | V | V DENY | V | ? | U | V | - | - | - | - | - | - | - | A | U | - | - |
| F18 | V | F | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC |
| F19 | V | U | U | V | U | U | U | U | V | - | - | - | - | - | - | - | A | U | - | - |
| F20 | F | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC |
| F21 | V | V | V eip155:43113 | V | V DENY | V | ? | U | V | - | - | - | - | - | - | - | A | U | - | - |
| F22 | F | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC |
| F23 | V | F | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC | NC |
| F24 | V | V | V eip155:43113 | V | V WARN | V | ? | U | V | F | NC | V | V | V | V | V | A | U | ? | V |
| F25 | V | V | V eip155:43113 | V | V DENY | V | ? | U | V | F | NC | - | - | - | - | - | A | U | - | - |
| F26 | V | V | V eip155:43113 | V | V WARN | V | ? | U | V | F | NC | V | V | V | V | V | A | U | ? | V |
| F27 | V | V | V eip155:43113 | V | V WARN | V | ? | U | V | F | NC | V | V | V | V | V | A | U | ? | V |
| F28 | V | V | V eip155:43113 | V | V WARN | V | ? | U | V | F | NC | V | V | V | V | V | A | U | ? | V |
| F29 | V | V | V eip155:43113 | V | V WARN | V | ? | U | V | U | NC | V | V | V | V | V | A | U | ? | V |
| F30 | V | V | V eip155:43113 | V | V ALLOWED | V | ? | U | V | - | - | V | V | ? | U | U | A | U | ? | U |
| F31 | V | U | U | V | U | U | U | U | V | U | NC | - | - | - | - | - | A | U | - | - |
| F32 | V | U | U | V | U | U | U | U | V | - | - | - | - | - | - | - | A | U | - | - |
| F33 | V | V | V eip155:43113 | V | V ALLOWED | V | ? | U | V | - | - | V | V | V | V | V | A | V | F | V |
| F34 | V | V | V eip155:43113 | V | V ALLOWED | V | ? | U | V | - | - | V | V | V | V | V | V | U | V | V |
| F35 | V | V | V eip155:43113 | V | V ALLOWED | V | F | U | V | - | - | V | V | V | V | V | V | V | V | V |
| F36 | V | V | V eip155:43113 | V | V WARN | V | ? | U | V | V | ? | V | V | V | V | V | A | U | ? | V |
| F37 | V | V | V eip155:43113 | V | V DENY | V | V | U | V | - | - | - | - | - | - | - | V | V | - | - |

## Answers to the open questions (from review)

1. **Fingerprint:** both, with separate jobs. The whole-snapshot fingerprint goes in the
   verification record (which snapshot, unedited); the RFC 7638 thumbprint goes on each key entry
   (which key, across snapshots).
2. **Anchors:** an independently checked ledger anchor or RFC 3161 timestamp, covering
   `document_sha256`. It proves existence no later than a bound, not the engine's execution time.
3. **Receiver verification record:** it must be signed (and anchored) to claim historical receiver
   acceptance. Unsigned, it only supports local reproducibility.
4. **WARN without a continuation:** the WARN receipt alone evidences the advisory outcome. There is
   no signed "did not pay" document: absence is a state the chain or the receiver observes, not a
   fact anyone can sign, and it is not proof of nonpayment.

## What it does not prove

That the engine's policy is sensible, that the engine's software really ran it, when the engine
actually ran, that the receiver's trust list was a good choice, or that nothing else signed with
either key. It proves which key signed which exact bytes, which guarantees a verifier could check, and
which ones it could not.

## Changes in revision 2

1. Time split into claimed decision time, transfer time and `receipt_exists_by`; anchors must cover
   `document_sha256`; new `decision_before_transfer`; late-signed and content-only-anchor vectors
   (F14 to F16).
2. Continuation binds payer, network, `payloadHash` and `nonce` to the WARN receipt, has its own
   signing domain and puts `network` and `version` inside the signed record (F26 to F29).
3. Trust claims narrowed to "evaluated under S at T"; historical acceptance needs a receiver-signed,
   anchored verification record; retroactive replacement and policy-scope vectors (F7, F12).
4. `facilitator_claim` separated from `submission_observed`, which needs the verifier's own network
   read (F30).
5. Version-specific signing domains for both signers, version inside the record, downgrade vectors
   against every released v1 verifier (F21 to F23).
6. Hash-only `network` reported as `unavailable` (F19); typed per-result schema; exact expected
   statuses per fixture; canonical bytes pinned and aligned with RFC 8785.

## Changes in revision 3

From @septagos's independent pass in nirium#593:

1. Hash-only exposure handled as a class: every top-level field that duplicates record content is
   ignored without the record, including the `engine.keyId` and `agent.key` equalities (F32).
2. A continuation that points to a WARN presented only as a hash is `unavailable` (F31).
3. Fingerprint roles split: snapshot fingerprint in the verification record, RFC 7638 thumbprint on
   each key entry.
4. F22 states that the downgrade must fail cryptographically, not be flagged or skipped.
5. Answer 4 states that there is no signed "did not pay" document.

## Changes in revision 4

From @CodeDeityX's second pass on revision 2:

1. An anchor after the transfer no longer counts as proof of late signing: F15 is `unverifiable`.
   Late signing is shown only by a lower bound after the transfer, from the new optional
   `record.freshness` block hash (F33).
2. Key validity is judged against the signing interval `[receipt_formed_after, receipt_exists_by]`;
   an upper bound alone cannot show signing after `validFrom` (F34, F35).
3. `document` split into `envelope` and `record_binding`, so hash-only (V7) no longer reports full
   document validation.
4. `nirium-verification-v1` now has exact signed bytes: `record`, `content_sha256` and a receiver
   statement over it (F37).
5. The `warnReceipt` reference is no longer read as evidence of order; order needs anchors (F36).

## Changes in revision 5

From writing the fixtures:

1. `engine_trust` split into `engine_trust_now` and `engine_trust_at_signing`. One result with a
   chosen basis made the same receipt read differently depending on which basis a verifier picked.
2. New `warn_before_continuation` result, so the order check from revision 4 has a home.
3. Dependency rule: a result whose inputs failed reads `not_checked` instead of inheriting a status.
4. `validity_window` may be `unavailable` when no transfer is found.
5. The fixture tables are now generated from the 46 fixture files (9 valid, 37 must fail or
   degrade), so the spec and the files cannot drift apart.

## Candidate 1

1. Frozen at tag `decision-v2-candidate-1`, with the SHA-256 inventory in `docs/decision-receipt-v2.sha256`.
2. CI now runs the fixture checks: inventory, byte-for-byte regeneration, then `npm run test:decision-v2`.
   No change to the contract, the fixtures or their expected results.

## Changes in revision 6

1. V5 expected `warn_before_continuation` changed from `not_applicable` to `not_checked`, as the
   dependency rule requires. Found by @CodeDeityX's independent verifier; no other fixture breaks a
   dependency rule.
2. The checker enforces the four dependency rules in "Results" on every fixture.
3. Frozen as `decision-v2-candidate-2`. Candidate 1 is unchanged.

## Changes in revision 7

1. No payment presented: the payment results, `decision_before_transfer` and `validity_window` are
   `not_applicable` for any outcome, not only for a refusal. Before, a WARN with no payment (V5) had
   no sentence that said so. Found from @CodeDeityX's list of 110 AION differences on candidate 1.
2. An `unavailable` input never produces `not_checked` unless a dependency rule names `unavailable`.
3. The checker enforces both: `not_checked` only where a dependency rule requires it, and
   `not_applicable` payment results when no payment input is given.
4. No expected result changed. Frozen as `decision-v2-candidate-3`; candidates 1 and 2 are unchanged.
