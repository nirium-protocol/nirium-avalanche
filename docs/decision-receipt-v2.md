# nirium-decision-v2 (draft)

**Status: draft for review in [nirium#593](https://github.com/nirium-protocol/nirium/issues/593).
Nothing here is implemented yet.** These are proposed contract semantics. They are not a
description of how KINEGuard or any other engine works today. The fixture tables below are
documented scenarios, not executed conformance results.

Revision 2 (11 Dec 2026) answers @CodeDeityX's review in
[#57](https://github.com/nirium-protocol/nirium-avalanche/pull/57); revision 3 adds @septagos's
independent pass in [nirium#593](https://github.com/nirium-protocol/nirium/issues/593). The change
list is at the end.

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
Both signatures can be checked against their statements. Everything that lives in the record
(outcome, policy, payer binding, intent) is `unavailable`.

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

- Because the continuation commits the WARN receipt's `content_sha256`, its content was formed after
  the WARN record existed. It says nothing about when the WARN signatures were made.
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
| Receipt exists by | An anchor of `document_sha256`: a ledger transaction carrying it, or an RFC 3161 timestamp over it, checked independently | The full signed document existed no later than that time. Not when the engine actually ran |

- An anchor must cover `document_sha256`, which includes both signatures. An anchor of
  `content_sha256` alone proves the record bytes existed, not that either signature did, so it does
  not count.
- An anchor gives an upper bound only. A receipt signed after a payment and given an earlier
  `validity` looks exactly like an honest one unless an anchor earlier than the transfer exists.
- Anchoring stays optional. A receipt without one is reported as `unanchored`, not rejected and not
  passed as anchored.

## Trust in the engine is the receiver's call

A valid engine signature proves who signed. Whether the receiver accepts that engine is a separate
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

What a verifier may claim, from narrowest to strongest:

1. **Evaluated under snapshot S at time T.** Always available when S can be fetched. The result
   names S and T and the basis of T: `verification_time` (the moment of the check) or
   `receipt_exists_by` (an anchored upper bound). With `verification_time`, the claim is "accepted
   now under S", nothing historical.
2. **Historical receiver acceptance.** Only when the receiver produced a verification record (below)
   that is signed by the receiver and whose `document_sha256` is anchored. Then a later reader can
   show which snapshot the receiver used and that the record existed by the anchor time. A
   content-addressed snapshot alone proves what S says, not that S was the one in force.

Revocation is judged against `receipt_exists_by`:

- `revokedAt` later than `receipt_exists_by`: the key was not revoked when the receipt was signed.
- `revokedAt` at or before `receipt_exists_by`: the receipt may have been signed before or after the
  revocation, so `engine_trust` is `unverifiable`, not `failed` and not `verified`.
- No anchor and the key has a `revokedAt` in S: `unverifiable`.
- Key not in S, or `record.engine.policyId` outside the key's `policies`: `failed`.
- S cannot be fetched: `unavailable`.

### Receiver verification record

```json
{
  "version": "nirium-verification-v1",
  "decision": "<document_sha256 of the decision receipt>",
  "trustSnapshot": "sha256:<fingerprint>",
  "verifier": "<tool and version>",
  "checkedAt": "<RFC 3339 UTC, as stated by the receiver>",
  "results": { "engine_signature": { "status": "verified", "evidence": "..." } },
  "receiver": { "alg": "...", "key": "...", "signature": "...", "statement": "nirium-verification-v1:receiver:<sha256 of canonical(record without receiver)>" }
}
```

Unsigned, it records a local conclusion that can be reproduced. Signed and anchored, it is the
evidence for historical receiver acceptance. It is never signed by the engine or the payer.

## Results

Every result is an object `{ "status": ..., "evidence": ..., ... }`. No result is inferred from
another. The allowed statuses differ per result:

| Result | Statuses | Extra fields | What `verified` means | Checked against |
| --- | --- | --- | --- | --- |
| `document` | verified, failed | | Version, hashes, statements, field set and the normative checks above pass | The document |
| `network` | verified, unavailable | `value` | The network is inside the signed record | `record.intent.network` |
| `engine_signature` | verified, failed | | The engine key signed `nirium-decision-v2:engine:<hash>` | `engine.key` |
| `engine_outcome` | verified, unavailable | `value` | The outcome is the one the engine signed | `record.decision.outcome` |
| `engine_trust` | verified, failed, unverifiable, unavailable | `snapshot`, `at`, `basis` | The key is in snapshot S for this policy, valid and not revoked at T | Trust snapshot |
| `historical_acceptance` | verified, unavailable | `snapshot`, `existsBy` | A receiver-signed, anchored verification record names S for this decision | Verification record + anchor |
| `payer_signature` | verified, failed | | The payer key signed `nirium-decision-v2:payer:<hash>` | `agent.key` |
| `payer_approved_after_warn` | verified, failed, unavailable, not_applicable | | A valid continuation by the same payer for the same payment | Continuation document |
| `payment_authorization` | verified, failed, unavailable, not_applicable | | The payment authorization was signed by the payer and hashes to `payloadHash` | EIP-3009 typed data, Soroban auth entry or Solana message |
| `facilitator_claim` | verified, unavailable, not_applicable | `txHash` | The facilitator said it submitted (records the claim, not its truth) | Facilitator response |
| `submission_observed` | verified, unverifiable, not_applicable | `source` | The verifier itself fetched the transaction from a network node, pending or included | Network RPC |
| `transfer_confirmed` | verified, failed, unavailable, not_applicable | | The transfer happened exactly as authorized | Chain, via `payment-binding-v1` |
| `transfer_time` | verified, unavailable, not_applicable | `at` | Block time of that transfer | Chain |
| `receipt_exists_by` | verified, unanchored, failed | `at`, `anchor` | The full signed document existed by `at` | Anchor of `document_sha256` |
| `decision_before_transfer` | verified, failed, unverifiable, not_applicable | | `receipt_exists_by.at` is earlier than `transfer_time.at` | Both times |
| `validity_window` | verified, failed, not_applicable | | `transfer_time.at` is inside the engine's stated window | `record.validity` |

Notes:

- `validity_window` only says the payment happened inside the window the engine wrote. It says
  nothing about when the engine wrote it; that is `decision_before_transfer`.
- A refusal has no payment, so the payment results and `validity_window` are `not_applicable`.
  A `DENY` or `WAIT` receipt documents what the signers declared. It does not prove that the payment
  was impossible through any other route.
- A WARN with no continuation shown reports `payer_approved_after_warn` as `unavailable`. The absence
  of a continuation is not proof that nothing was paid.
- A facilitator response alone gives `facilitator_claim: verified` and
  `submission_observed: unverifiable`.

## Fixtures (test keys and synthetic data only)

Each fixture ships the input documents, their canonical bytes and sha256, and the full expected
result object. The tables give the expected status of every result.

Key: `V` verified, `F` failed, `?` unverifiable, `U` unavailable, `A` unanchored, `-` not_applicable.
Columns: doc, net, eng_sig, outcome, trust (basis), hist, payer, cont, auth, fac, sub, xfer, xfer_t,
exists, before, window.

| # | Case | doc | net | eng_sig | outcome | trust | hist | payer | cont | auth | fac | sub | xfer | xfer_t | exists | before | window |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| V1 | `ALLOWED`, paid, receipt anchored before the transfer | V | V | V | ALLOWED | V (exists_by) | U | V | - | V | V | V | V | V | V | V | V |
| V2 | `ALLOWED`, paid, no anchor | V | V | V | ALLOWED | V (verification_time) | U | V | - | V | V | V | V | V | A | ? | V |
| V3 | `DENY`, no anchor | V | V | V | DENY | V (verification_time) | U | V | - | - | - | - | - | - | A | - | - |
| V4 | `WAIT`, no anchor | V | V | V | WAIT | V (verification_time) | U | V | - | - | - | - | - | - | A | - | - |
| V5 | `WARN`, no continuation shown | V | V | V | WARN | V (verification_time) | U | V | U | - | - | - | - | - | A | - | - |
| V6 | `WARN` + continuation + payment | V | V | V | WARN | V (verification_time) | U | V | V | V | V | V | V | V | A | ? | V |
| V7 | Hash-only `DENY` | V | U | V | U | U | U | V | - | - | - | - | - | - | A | - | - |
| V8 | `DENY`, anchored | V | V | V | DENY | V (exists_by) | U | V | - | - | - | - | - | - | V | - | - |
| V9 | V8 + receiver-signed, anchored verification record | V | V | V | DENY | V (exists_by) | V | V | - | - | - | - | - | - | V | - | - |

Must fail or degrade (unlisted results as in the closest valid case):

| # | Change | Expected |
| --- | --- | --- |
| F1 | Amount altered in `record` | `document` F (hash mismatch) |
| F2 | Outcome altered | `document` F |
| F3 | Engine signature swapped for another engine's | `engine_signature` F |
| F4 | Payer signature altered | `payer_signature` F |
| F5 | `engine.keyId` differs from `record.engine.keyId` | `document` F |
| F6 | Engine key not in the snapshot | `engine_trust` F |
| F7 | `record.engine.policyId` outside the key's `policies` | `engine_trust` F |
| F8 | Key revoked after the anchored `receipt_exists_by` | `engine_trust` V |
| F9 | Key revoked at or before `receipt_exists_by` | `engine_trust` ? |
| F10 | Key revoked, receipt unanchored | `engine_trust` ? |
| F11 | Trust snapshot cannot be fetched | `engine_trust` U |
| F12 | Snapshot replaced later: new snapshot adds a `revokedAt` before the original check; a receiver-signed anchored record names the old one | under the new snapshot `engine_trust` ?; `historical_acceptance` V for the old snapshot only |
| F13 | Transfer time after `notAfter` | `validity_window` F |
| F14 | Late-signed receipt: signed after the transfer with a backdated window, no anchor | `validity_window` V, `decision_before_transfer` ? (the window proves nothing about signing time) |
| F15 | Late-signed receipt, anchored after the transfer | `decision_before_transfer` F |
| F16 | Anchor covers `content_sha256`, signatures added later | `receipt_exists_by` A |
| F17 | Backdated `DENY`, no anchor | signatures V, `receipt_exists_by` A |
| F18 | Same record presented with another `network` outside it | `document` F |
| F19 | Hash-only, `network` relabeled within the same family | `network` U, never V |
| F20 | Extra `pq`, `slh` or unknown signature field | `document` F |
| F21 | v2 document given unchanged to each released v1 verifier | rejected as unknown version |
| F22 | Downgrade: `version` set to `nirium-decision-v1`, engine block removed, record unchanged | fails cryptographically on each released v1 verifier (not flagged, not skipped): the payer signed `nirium-decision-v2:payer:...`, so no v1-domain statement over those bytes matches the signature |
| F23 | Outer `version` differs from `record.version` | `document` F |
| F24 | Continuation signed by the engine | `payer_approved_after_warn` F |
| F25 | Continuation pointing to a `DENY` or `WAIT` | `payer_approved_after_warn` F |
| F26 | Continuation signed by a different wallet than the WARN payer | `payer_approved_after_warn` F |
| F27 | Continuation with a relabeled `network` | `payer_approved_after_warn` F |
| F28 | Continuation with a different `payloadHash` or `nonce` | `payer_approved_after_warn` F |
| F29 | Continuation whose `warnReceipt` matches no receipt shown | `payer_approved_after_warn` U |
| F30 | Facilitator response only, transaction not found on the network | `facilitator_claim` V, `submission_observed` ? |
| F31 | Continuation whose WARN receipt was only presented hash-only | `payer_approved_after_warn` U |
| F32 | Hash-only document whose outer `engine.keyId` or `agent.key` was swapped | signatures checked against the keys shown; `engine_trust` U, payer binding U; never reported as checked |

"Each released v1 verifier" in F21 and F22 means the v1 decision verifiers in nirium-avalanche,
nirium-base, nirium-arbitrum and nirium-solana, listed with their versions when the fixtures run.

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
either key. It proves who signed which exact bytes, which guarantees a verifier could check, and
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
