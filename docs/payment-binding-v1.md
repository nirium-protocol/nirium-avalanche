# nirium-payment-binding-v1

A receipt that binds a signed statement to one specific on-chain transfer. It is the same document
shape Nirium Audit Trail already uses (`record` + `agent`), so existing Audit Trail verifiers
compute the same hash.

## Document

```json
{
  "version": "nirium-payment-binding-v1",
  "content_sha256": "<sha256 hex of canonical(record)>",
  "record": {
    "labels": ["selftest"],
    "payment": {
      "amount": "10000",
      "asset": "<SPL mint | ERC-20 address>",
      "decimals": 6,
      "from": "<payer wallet>",
      "locator": { "index": 2, "kind": "svm-top-level-ix", "txVersion": 0 },
      "network": "<CAIP-2, e.g. solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1 or eip155:43113>",
      "to": "<payTo wallet>",
      "tx": "<Solana signature | 0x EVM tx hash>",
      "x402": { "nonce": "<Memo text | EIP-3009 nonce>", "resource": "<paid URL>", "scheme": "exact" }
    },
    "purpose": { "note": "<short, no personal data>", "ref": "<order reference>" }
  },
  "agent": {
    "alg": "ed25519-solana | eip191-secp256k1 | eip191-eip1271",
    "key": "<payer wallet>",
    "signature": "<base64 | 0x hex>",
    "statement": "nirium-audit-v1:<content_sha256>"
  },
  "network": "<same as record.payment.network>"
}
```

- On EVM, `locator` is `{ "index": <logIndex>, "kind": "evm-log" }`. `logIndex` is the log's index
  within the block, as returned by `eth_getLogs` and transaction receipts.
- `canonical(record)`: keys sorted recursively, no whitespace, strings as `JSON.stringify` writes
  them. Producers build `record` already in that order, so `JSON.stringify(record)` gives the same
  bytes.
- `content_sha256` is the id of the **content**: it covers `record` only. It is not the hash of the file.
  When the document is stored on IPFS, its CID is the id of the **whole file**, signature included: the
  same record signed twice, or written with other spacing, has the same `content_sha256` and another CID.
- Amounts are strings in atomic units (`"10000"` is 0.01 USDC).
- The payer signs. Verifiers require `agent.key == record.payment.from`.

## What a verifier checks

Solana (`getTransaction`, `finalized`, `maxSupportedTransactionVersion: 1`, `jsonParsed`):

1. The transaction exists, is finalized and has no error; its version equals `locator.txVersion`.
2. The top-level instruction at `locator.index` is a Token or Token-2022 `transferChecked`.
3. Its mint, amount and decimals equal the receipt; its authority equals `from`; its destination
   is the associated token account of `to` for that mint and token program.
4. There is one Memo instruction whose text equals `x402.nonce`.
5. The record hash matches `content_sha256`, and `agent.signature` is a valid ed25519 signature by
   `agent.key` over `agent.statement`.

EVM (`eth_getTransactionReceipt`):

1. Status is success and the RPC chain id matches `network`.
2. The log at `locator.index` was emitted by `asset`, is a `Transfer`, and its from, to and value
   equal the receipt. The transaction's own `to` is not used: facilitators may settle in a batch.
3. The same receipt has an `AuthorizationUsed(from, x402.nonce)` log emitted by `asset`.
4. The record hash matches `content_sha256`, and the EIP-191 signer of `agent.statement` is `from`.
   For a contract wallet, see the next section.

## Payers that are contract wallets (`eip191-eip1271`)

Since 22 Dec 2026, on Avalanche. A contract wallet, such as a Safe, has no private key, so no signature
recovers to its address. The receipt says so in `agent.alg`, and the verifier asks the wallet:

- `isValidSignature(hash, agent.signature)` (ERC-1271) on `agent.key`, where `hash` is the EIP-191 hash
  of `agent.statement`. Only the answer `0x1626ba7e` passes.
- The call reads the state **at the block of the payment** (the end of that block). A wallet can replace
  its owners: a receipt signed by the owners of that moment stays valid after they leave, and an owner
  added later cannot sign for an earlier payment. The RPC must keep the state of that block.
- `agent.key == record.payment.from` still applies, and so do all the checks of the transfer.

What it shows: the wallet that paid accepts that signature. Which people signed, and how many had to,
is decided by the wallet's own rules. A verifier that predates this section rejects these receipts.
Not covered: wallets that are not deployed yet (ERC-6492), and decision receipts, whose check is offline.

## Optional post-quantum signature (`pq`)

Since 4 Dec 2026 a receipt may carry a second signature next to `agent`:

```json
"pq": { "alg": "ml-dsa-65", "key": "<base64, 1952 bytes>", "signature": "<base64, 3309 bytes>" }
```

- ML-DSA-65 (NIST FIPS 204), pure, empty context, over the same `agent.statement`
  (`nirium-audit-v1:<content_sha256>`). `pq` sits outside `record`, so it does not change
  `content_sha256`. Same block as Nirium receipts on Stellar: one key and one statement on both.
- The signature does not say whose key it is. The payer registers sha-256 of the public key, from
  its own address, in `NiriumPqKeyRegistry` (`avalanche/pq-registry/`). Each address registers once
  and the registration never changes, so a key added after secp256k1 is broken cannot replace it.
- A verifier, when `pq` is present (always) or required (`--require-pq`), checks:
  1. the ML-DSA-65 signature over `nirium-audit-v1:<content_sha256>`;
  2. the registry holds sha-256 of `pq.key` for `payment.from`, registered in a block before the
     payment's block.
- It protects the receipt, not the payment: the payment stays signed with secp256k1. On EVM the
  ML-DSA check runs in the verifier (CLI, browser), not in a contract: C-Chain has no ML-DSA
  precompile yet.

Registry: Fuji `0x3aE0F4004bb67B8f754DE1fa8EA666A1B301D5b3`, C-Chain mainnet `0xE7791Fa06FE503AacE8fa4f6FC2DFdc3922ba0a0`.

### What can be checked without a network

The hash, the payer's signature and the optional fields need only the document. That shows which key declared
the payment and that the record was not edited. It does **not** show that the payment happened: for that,
a verifier must read the transfer from the chain. A result that skipped the chain must say so
(`verifyReceiptDocument` returns `scope: "document"`). The signature of a contract wallet cannot be checked
this way either: without the chain it is reported as not checked, and the receipt does not pass.

## Optional fields (receipt extensions)

Inside `record`, covered by `content_sha256`, checked when present
([receipt-extensions-v1.md](receipt-extensions-v1.md)); the version string does not change:

- `payment.attempt`: the id of this payment attempt, equal to `intent.attempt` in its decision
  receipt. x402 receipts that name their `x402.resource` (not `"unknown"`) only. `bindReceipt` adds it.
- `seller`: `{ format, sha256 }` of the seller's own signed receipt (x402 Offer and Receipt
  extension), when the seller sent one. Pass it to `bindReceipt({ sellerReceipt })`.
- `response`: `{ sha256 }` of the body the payer received. Pass it as `bindReceipt({ responseBody })`.

`canonical(record)` is RFC 8785 (JCS); values it cannot represent are refused.

## What it does not prove

The chain proves the transfer. The receipt adds which key declared it and what it was for (`purpose`).
It does not prove that the goods or service were delivered.
