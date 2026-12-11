# nirium-decision-v2 (draft)

**Status: draft for review in [nirium#593](https://github.com/nirium-protocol/nirium/issues/593).
Nothing here is implemented yet.** These are proposed contract semantics. They are not a
description of how KINEGuard or any other engine works today.

`nirium-decision-v1` has one signer, the payer. v2 adds a second, separate signature for the policy
engine that made the decision, and it makes the verifier report each guarantee on its own. A valid
signature never stands in for trust, a decision never stands in for an authorization, and a
timestamp the signer wrote never stands in for time someone else can check.

v2 is a new version on purpose. A v1 verifier rejects a document whose `version` it does not
know, so an engine signature can never be silently skipped.

## Document

```json
{
  "version": "nirium-decision-v2",
  "content_sha256": "<sha256 hex of canonical(record)>",
  "record": {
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
    "statement": "nirium-engine-v1:<content_sha256>"
  },
  "agent": {
    "alg": "ed25519-solana | ed25519-stellar | eip191-secp256k1",
    "key": "<payer>",
    "signature": "<base64 | 0x hex>",
    "statement": "nirium-audit-v1:<content_sha256>"
  },
  "network": "<same as record.intent.network>"
}
```

- `canonical` is the same as v1: keys sorted recursively, no whitespace.
  `content_sha256 = sha256(canonical(record))`.
- The two statements use different prefixes, so an engine signature can never be replayed as a payer
  signature or the other way around. Neither side holds the other's key.
- `record.engine` binds who decided, under which policy, and with which key. `engine.keyId` must
  equal `record.engine.keyId`.
- `record.intent` covers network, payer, recipient, asset, amount, nonce or request id and the
  payload hash. The network is inside the signed record, so a receipt for one network fails on
  another.
- `agent.key` must equal `record.intent.from`, as in v1.
- Any signature field other than `engine` and `agent` (`pq`, `slh` or anything unknown) fails the
  document. A verifier never shows a signature it did not check.

### Outcomes

`ALLOWED`, `DENY`, `WAIT`, `WARN`, and the v1 refusals (`TIMEOUT`, `ENGINE_ERROR`, `EXPIRED`,
`UNBOUND`, `MALFORMED`, `STALE`, `VERSION_UNAVAILABLE`, `SIGNER_CHANGED`, `CLOCK_INVALID`).

- `SIGNED` from v1 is gone from the decision. Whether the payer signed the payment is a separate
  check (`payment_authorization` below), not something the engine declares.
- `WARN` is its own outcome, kept as the engine returned it. It is advisory. It never maps to
  `ALLOWED`, and a verifier never reads it as permission to pay.
- `WAIT` stays distinct from `WARN`: an operation waiting for approval is not a warning.

### Hash-only mode

As in v1: the document carries `content_sha256`, both signatures and `network`, without `record`.
The engine and payer signatures can be checked. Every check that needs the record returns
`unavailable` until someone shows a record that matches the hash.

## Payment after a WARN

If the payer decides to pay after a `WARN`, that is a second document, signed by the payer alone:

```json
{
  "version": "nirium-warn-continuation-v1",
  "content_sha256": "<sha256 hex of canonical(record)>",
  "record": {
    "warnReceipt": "<content_sha256 of the WARN decision receipt>",
    "decidedAt": "<RFC 3339 UTC, as stated by the payer>",
    "note": "<short, optional>"
  },
  "agent": { "alg": "...", "key": "<payer>", "signature": "...", "statement": "nirium-audit-v1:<content_sha256>" },
  "network": "<CAIP-2>"
}
```

- It may only point to a `WARN` receipt. Pointing to `DENY`, `WAIT` or any other outcome fails: a
  payer's continuation does not override a denial or meet an approval that is still pending.
- An `engine` signature on it fails. The engine did not approve the continuation, and the format
  must not let it look as if it did.
- The verifier reports `payer_approved_after_warn`. That is a different result from
  `engine_authorized` (the engine returned `ALLOWED`) and from `payment_authorization` (the payment
  itself was signed).

## Trust in the engine is the receiver's call

A valid engine signature proves who signed. Whether the receiver accepts that engine is a separate
decision, and the receiver makes it, not the engine.

The receiver keeps a trust snapshot:

```json
{
  "version": "nirium-engine-trust-v1",
  "engines": [
    {
      "id": "<engine id>",
      "keyId": "<key id>",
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

- Its fingerprint is `sha256:` + `sha256(canonical(snapshot))`. A snapshot is never edited; a new
  one gets a new fingerprint. The receiver keeps every snapshot it has used, so a later check can
  fetch the one that was in force.
- The engine never signs or attests the receiver's list. The link between a decision and the
  snapshot used to judge it lives in the receiver's own verification record (below).
- Whether a revoked key was revoked **before or after** the decision needs a decision time someone
  can check (see "Time"). If the key is revoked and the decision time is unanchored, the trust
  result is `unverifiable`. If the snapshot cannot be fetched, the trust result is `unverifiable`.
  Neither case is ever `verified`.

## Time

Three separate checks, never merged:

1. **Signatures are valid.** No time involved.
2. **Validity window.** `notBefore` and `notAfter` are what the engine stated. The verifier
   evaluates them against an event time and reports which time it used.
3. **Event time.** `anchored` when something outside the signers establishes it: the block time of
   the transfer bound with `payment-binding-v1`, or an external anchor of `content_sha256` (a hash
   published on a ledger). Otherwise `time_unanchored`.

An executed payment gets its time from the chain. A `DENY` or `WAIT` has nothing on chain, so its
time is the engine's word unless the receipt was anchored. Anchoring stays optional; a receipt
without it is reported as `time_unanchored`, not rejected and not passed as anchored.

## What a verifier reports

Each result is one of `verified`, `failed`, `unverifiable`, `unavailable`, `not_checked` or
`not_applicable`, with a reference to the evidence used (a tx hash, a snapshot fingerprint, a file).
No result is inferred from another.

| Result | What it answers | Checked against |
| --- | --- | --- |
| `engine_signature` | The engine's key signed this exact record | `engine.key`, statement `nirium-engine-v1` |
| `engine_trust` | The receiver accepted that key for that policy at the decision time | The receiver's trust snapshot and the event time |
| `payer_signature` | The payer's key signed the same record | `agent.key`, statement `nirium-audit-v1` |
| `payer_approved_after_warn` | The payer chose to pay after a WARN | A `nirium-warn-continuation-v1` document |
| `payment_authorization` | The payment authorization was signed and matches `payloadHash` | The EIP-3009 typed data, Soroban auth entry or Solana message |
| `submission_observed` | The authorization reached the network | A tx hash seen by the verifier or the facilitator's response |
| `transfer_confirmed` | The transfer happened exactly as authorized | The chain, via `payment-binding-v1` |
| `event_time` | When the decision happened, if anyone other than the signers can show it | Block time or external anchor; else `time_unanchored` |
| `validity_window` | The event time falls inside the stated window | `record.validity` and the time used |

A refusal stops early by design: `payment_authorization`, `submission_observed` and
`transfer_confirmed` are `not_applicable`. A `DENY` or `WAIT` receipt documents what the signers
declared. It does not prove that the payment was impossible through any other route.

### Receiver verification record

To keep a check reproducible, the receiver can save what it concluded:

```json
{
  "version": "nirium-verification-v1",
  "decision": "<content_sha256 of the decision receipt>",
  "trustSnapshot": "sha256:<fingerprint>",
  "verifier": "<tool and version>",
  "checkedAt": "<RFC 3339 UTC>",
  "results": { "engine_signature": { "status": "verified", "evidence": "..." } }
}
```

It records the receiver's own conclusion. It is not signed by the engine or the payer.

## Fixture matrix (test keys and synthetic data only)

Valid cases:

| # | Case | Expected |
| --- | --- | --- |
| V1 | `ALLOWED`, payment signed, transfer bound | all results `verified`, `event_time` anchored by block time |
| V2 | `DENY`, nothing signed | signatures `verified`, payment levels `not_applicable`, `time_unanchored` |
| V3 | `WAIT` | as V2 |
| V4 | `WARN`, nothing paid | as V2; no result reads as permission |
| V5 | `WARN` + payer continuation + payment | `payer_approved_after_warn` `verified`; no `engine_authorized` |
| V6 | Hash-only `DENY` | signatures `verified`, record checks `unavailable` |
| V7 | `DENY` with external anchor | `event_time` anchored |

Must fail or degrade:

| # | Change | Expected |
| --- | --- | --- |
| F1 | Amount altered in `record` | `content_sha256` mismatch, document fails |
| F2 | Outcome altered | document fails |
| F3 | Engine signature swapped for another engine's | `engine_signature` `failed` |
| F4 | Payer signature altered | `payer_signature` `failed` |
| F5 | `engine.keyId` differs from `record.engine.keyId` | document fails |
| F6 | Engine key not in the snapshot | `engine_trust` `failed` |
| F7 | Key revoked before an anchored decision | `engine_trust` `failed` |
| F8 | Key revoked after an anchored decision | `engine_trust` `verified` |
| F9 | Key revoked, decision unanchored | `engine_trust` `unverifiable` |
| F10 | Trust snapshot unavailable | `engine_trust` `unverifiable` |
| F11 | Anchored time after `notAfter` | `validity_window` `failed` |
| F12 | Backdated `DENY`, no anchor | signatures `verified`, `event_time` `time_unanchored` |
| F13 | Same record presented on another network | document fails |
| F14 | Extra `pq`, `slh` or unknown signature field | document fails |
| F15 | v2 document given to a v1 verifier | rejected as unknown version |
| F16 | Continuation signed by the engine | continuation fails |
| F17 | Continuation pointing to a `DENY` or `WAIT` | continuation fails |
| F18 | Continuation whose `warnReceipt` matches no receipt shown | `payer_approved_after_warn` `unavailable` |

## Open questions for review

1. **Fingerprint form.** `sha256` of the canonical snapshot (above), or a per-key form such as an
   RFC 7638 JWK thumbprint plus a history that resolves it, as x402-foundation/wg-identity#56 is
   discussing?
2. **External anchors for refusals.** Which anchors count for `event_time`: a hash on a ledger only,
   or also an RFC 3161 timestamp?
3. **Receiver verification record.** Should the receiver sign it, or is storing it enough?
4. **What happens after WARN when the payer does not continue.** Is the WARN receipt alone enough, or
   does the payer also record "did not pay"?

## What it does not prove

That the engine's policy is sensible, that the engine's software really ran it, that the receiver's
trust list was a good choice, or that nothing else signed with either key. It proves who signed which
exact record, which guarantees the receiver could check, and which ones it could not.
