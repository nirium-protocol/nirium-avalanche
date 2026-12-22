# Evidence

Every payment here was made by the team to test the flow. They are labeled `selftest` and are
**not usage**. The mainnet payment used a few cents from the team's own funds. Each receipt can be
checked by anyone with the verifier and a public RPC:

```bash
cd avalanche && npm ci && node verify-evm-receipt.mjs ../evidence/2026-11-26/fuji-a2-binding.json
cd avalanche && npm ci && node verify-evm-receipt.mjs ../evidence/2026-11-26/cchain-mainnet-binding.json
```

## Payments

| Date (UTC) | Network | Transaction | Locator | Amount | Receipt | Verifier |
|---|---|---|---|---|---|---|
| 2026-11-26 14:59 | Avalanche Fuji (`eip155:43113`) | [`0x7ca309a4…29f9`](https://testnet.snowtrace.io/tx/0x7ca309a41b019393d2d9e77ec89aff54a2d644b37657b8f2eaa93331cc6429f9) | logIndex 1 (block 61670610) | 0.01 USDC | `2026-11-26/fuji-a2-binding.json` | VALID, payer-signed |
| 2026-11-26 15:32 | **Avalanche C-Chain mainnet** (`eip155:43114`) | [`0x9b718e42…3f83`](https://snowtrace.io/tx/0x9b718e4249efea418291da2cb4169dcfc344e0b1794d2a2937c7fa08dc4d3f83) | logIndex 12 (block 101457077) | 0.01 USDC | `2026-11-26/cchain-mainnet-binding.json` | VALID, payer-signed |

Both were x402 `exact` payments settled by the PayAI facilitator. The C-Chain one was settled by a
PayAI relayer through Multicall3, so the transaction's `to` is not the USDC contract: the receipt
is bound to the specific `Transfer` log, which is why the locator is a log index. The Fuji receipt
was also checked against altered copies of itself (amount, log index, receiver, nonce, an edited
`purpose`, an altered signature): every altered copy failed for the expected reason.

## Pre-sign policy on Fuji

Three runs of `avalanche/policy/demo-pay.mjs` against the same 0.01 USDC resource, through PayAI
on Fuji. The payer's USDC balance was read on-chain before and after each run.

| Policy | Outcome | Signed | Sent to the seller | Payer balance (atomic USDC) |
|---|---|---|---|---|
| max 5000 | DENY ("amount 10000 above limit 5000") | no | no | 19990000 → 19990000 |
| max 20000, approval above 5000 | WAIT ("needs approval") | no | no | 19990000 → 19990000 |
| max 10000, payTo allowlisted | ALLOWED, SIGNED | yes | yes: [`0x0fd6edd5…1824`](https://testnet.snowtrace.io/tx/0x0fd6edd584258ebff615040f043262d38aeb0deb72886418a54308c541c51824) | 19990000 → 19980000 |

The ALLOW payment has its own payer-signed receipt, `2026-11-26/fuji-policy-allow-binding.json`
(logIndex 1), VALID. A refused payment leaves nothing on-chain by design: there is no
authorization to replay, because none was signed.

## ERC-8004 on Avalanche Fuji

The Fuji receipt above was put through the ERC-8004 validation flow on Fuji:

| Step | Transaction | Result |
|---|---|---|
| `register` (agent card `2026-11-26/fuji-agent-card.json`) | [`0xd91c19b3…1e43`](https://testnet.snowtrace.io/tx/0xd91c19b316e1663d1949b917d92039685ae6b13a93d73bac0927b08aa8b21e43) | agentId 368 |
| `validationRequest` pointing at the receipt | [`0x59de4635…36dc`](https://testnet.snowtrace.io/tx/0x59de463597b207102865f6233dd522257aa7bee116e3609c8c98b728dcb736dc) | requestHash `0xb4a812b5…e3e1` = keccak256 of the receipt file's bytes |
| `validationResponse` by the validator | [`0x7dc27e71…4a58`](https://testnet.snowtrace.io/tx/0x7dc27e71afb3d801b596bcc76ce51c41b3aebdba6cf9ed3ac5a7280e1da44a58) | response 100, tag `nirium-payment-binding-v1`, review `2026-11-26/fuji-a2-validation-review.json` |

The on-chain URIs were written before this repo was split out, so they point at the original
combined repo, `nirium-protocol/nirium-multichain`, pinned to commit `9321ce8`. The files they
point at are the same bytes as the copies in `evidence/2026-11-26/` here; the request and response
hashes bind those exact bytes, so either copy can be checked against the chain. The three
`fuji-a2-*` / `fuji-agent-card` files keep the names used in those URIs for the same reason. The validator is
the payTo key, which is also a team key: this shows the ERC-8004 mechanics, not an independent
third-party validation.

## SDK on Fuji

`avalanche/sdk/examples/selftest.mjs` in one run: a seller charging with `x402Serve`, a buyer
paying with `createX402Fetch` under a rules policy (ALLOWED, SIGNED), PayAI settling, and a
payer-signed receipt from `bindReceipt` checked with `verifyReceipt`.

| Date (UTC) | Network | Transaction | Locator | Amount | Receipt | Verifier |
|---|---|---|---|---|---|---|
| 2026-11-27 | Avalanche Fuji (`eip155:43113`) | [`0x1f92f2fa…0a7f`](https://testnet.snowtrace.io/tx/0x1f92f2fa0cceaaef49d647227c9ad67a63e397c043c8983dec06c6c77ac60a7f) | logIndex 1 | 0.01 USDC | `2026-11-26/fuji-sdk-binding.json` | VALID, payer-signed (18 checks) |

A first run the same night settled `0xb66f1deb…1ea9` but the receipt step read the public RPC
before it had the transaction. `bindReceipt` now waits for the receipt (bounded); the run above is
after that fix. The earlier payment has no receipt here.

## x402 market

One paid query to the Avalanche market (`avalanche/market`) on Fuji, bought with the SDK under a
policy (ALLOWED, SIGNED), settled by PayAI, with a payer-signed receipt.

| Date (UTC) | Network | Transaction | Locator | Amount | Receipt | Verifier |
|---|---|---|---|---|---|---|
| 2026-11-27 | Avalanche Fuji | [`0x2777d92e…3cd7`](https://testnet.snowtrace.io/tx/0x2777d92e4f981d5e9132fb6b48fb47eaf7500d778ba6b912569b2e74e5533cd7) | logIndex 1 | 0.01 USDC | `2026-11-26/fuji-market-binding.json` | VALID, payer-signed (18 checks) |

Team self-test with test tokens. The market is Fuji-only; on mainnet each sale would be income.

## x402 market on Fly (testnet, then mainnet)

The market runs on Fly at [`https://nirium-market-avalanche.fly.dev`](https://nirium-market-avalanche.fly.dev/v1/market/info). First a paid query on
testnet through the public URL, then the config switched to mainnet with a payTo created for the
market only (`0xd488453B43Bc09398548a7EC39337e04669F0F51`) and one purchase made by the team. The mainnet purchase was made from
`0xe3b9cEda…87a7` (team self-test wallet) with the **published npm package** (`nirium-avalanche@0.1.0`), under a policy that only
allowed this payTo and at most 0.01 USDC (ALLOWED, SIGNED). The market's payTo balance read
on-chain went 0 → 0.01 USDC.

| Date (UTC) | Network | Transaction | Locator | Amount | Receipt | Verifier |
|---|---|---|---|---|---|---|
| 2026-11-27 | Avalanche Fuji | [`0xdbdc31…64ce`](https://testnet.snowtrace.io/tx/0xdbdc31cbdb78394739a7f63c087e6c57dc4fad52958b8d692c7ea09173e164ce) | logIndex 1 | 0.01 USDC | `2026-11-27/fuji-market-fly-binding.json` | VALID, payer-signed (18 checks) |
| 2026-11-27 | **Avalanche C-Chain mainnet** | [`0x7b973a…b632`](https://snowtrace.io/tx/0x7b973a140c505e6e28df0dc9bc2c65125645c5d3843172e6423f06941873b632) | logIndex 1 | 0.01 USDC | `2026-11-27/cchain-mainnet-market-binding.json` | VALID, payer-signed (18 checks) |

Both are team self-tests: the mainnet sale was paid with team funds and is **not** a customer
sale or usage. From now on, a sale to this payTo from anyone else is income for Nirium.

## Decision receipts (Avalanche Fuji, 27 Nov 2026)

`2026-11-27/`: fuji-decision-deny.json, fuji-decision-wait.json. The pre-sign policy refused a $0.01 x402 payment twice, once as DENY
(limit $0.005) and once as WAIT (above $0.005 needs a person). Nothing was signed or sent, so there
is no transaction; each refusal has a receipt signed by the payer (`nirium-decision-v1`, format in
`docs/decision-receipt-v1.md`), checked with `verifyDecision` (10 of 10). Team self-test with test
tokens, not usage.

```bash
set -a; . <fuji.env>; set +a; node avalanche/sdk/examples/decision-selftest.mjs --ref selftest-2026-11-27-fuji-decision
```

Both were anchored on the Nirium testnet node on 27 Nov 2026 and are the same documents as the
files above (same `content_sha256`): DENY [`QmT8gHuXWpgrXtZLoWZBmpQk4jYACmHHBBvziP2KWZcuc9`](https://gateway.pinata.cloud/ipfs/QmT8gHuXWpgrXtZLoWZBmpQk4jYACmHHBBvziP2KWZcuc9), WAIT
[`QmNenLMRdbuAZGEVrnPE4xVm5uqp1kjgUDKDV4qhSwcaTD`](https://gateway.pinata.cloud/ipfs/QmNenLMRdbuAZGEVrnPE4xVm5uqp1kjgUDKDV4qhSwcaTD). On 28 Nov 2026 both were checked again with the published npm
package `nirium-avalanche@0.3.0`, the first version that exports `nirium-avalanche/decision`: `verifyDecision`
passes 10 of 10 on each, and a copy with the outcome changed to ALLOWED, or with a different amount,
fails.

```bash
npm i nirium-avalanche@0.3.0
node --input-type=module -e "import { verifyDecision } from 'nirium-avalanche/decision'; const doc = await (await fetch('https://gateway.pinata.cloud/ipfs/QmT8gHuXWpgrXtZLoWZBmpQk4jYACmHHBBvziP2KWZcuc9')).json(); console.log((await verifyDecision(doc)).ok)"
```


## Post-quantum receipt (Avalanche Fuji, 4 Dec 2026)

`2026-12-04/`: a receipt with an ML-DSA-65 (NIST FIPS 204) `pq` signature next to the payer's
EIP-191 one, and three altered copies that must fail. Team self-test with test tokens, not usage.

| Step | Value |
|---|---|
| `NiriumPqKeyRegistry` deployed | [`0x3aE0F4004bb67B8f754DE1fa8EA666A1B301D5b3`](https://testnet.snowtrace.io/address/0x3aE0F4004bb67B8f754DE1fa8EA666A1B301D5b3), tx [`0xf8257751…8187f`](https://testnet.snowtrace.io/tx/0xf8257751da2de50611bfc7eb558dfed84cb94034f5c5ffd72882747690e8187f), block 62126784; on-chain code equals `artifact.json` |
| Payer `0x9deC…637D` registers its key | tx [`0x5e68e0b2…6eb73`](https://testnet.snowtrace.io/tx/0x5e68e0b20f82d6539be7315d15eec672b8630eddfa4000f7ed7d7b9acb76eb73), block 62126828, keyId `0x169b875a…b5c3` |
| x402 payment, $0.01 through PayAI | tx [`0xbd7a30f1…9331d`](https://testnet.snowtrace.io/tx/0xbd7a30f12efb1cb68ab2ee66795289f2bc93508f268cc69eeb19cd922e89331d), block 62126834 |

| File | `--require-pq` |
|---|---|
| fuji-pq-binding.json | VALID: signature verifies, key registered in block 62126828 < payment block 62126834 |
| fuji-pq-tampered-signature.json | INVALID: one byte of the ML-DSA signature flipped |
| fuji-pq-other-key.json | INVALID: a valid ML-DSA signature from a key the payer never registered |
| fuji-pq-registered-after.json | INVALID: the registered key on a payment of 26 Nov, before the registration |

Anchored on the Nirium testnet node on 5 Dec 2026 (`POST /api/audit/binding`, which accepts `pq`
since core-private#368): [`QmPFgUCxgmHscdt9ixQieTuKJ63Wd9npC59wansBD7oek2`](https://gateway.pinata.cloud/ipfs/QmPFgUCxgmHscdt9ixQieTuKJ63Wd9npC59wansBD7oek2),
byte-identical to `fuji-pq-binding.json` and VALID with `--require-pq` after download. The same
request with one byte of the pq signature flipped was refused (400) and not anchored. Open it at
[nirium.xyz/avalanche/explorer](https://nirium.xyz/avalanche/explorer?cid=QmPFgUCxgmHscdt9ixQieTuKJ63Wd9npC59wansBD7oek2).

A second registration from the same address reverts with `AlreadyRegistered` (checked with
`eth_call`). `bash avalanche/run-tests.sh` runs the four files in CI.

```bash
set -a; . <fuji.env>; set +a
NIRIUM_PQ_SEED_FILE=<seed file> node avalanche/sdk/examples/pq-selftest.mjs --ref selftest-2026-12-04-fuji-pq-01   --before evidence/2026-11-26/fuji-sdk-binding.json --out-dir evidence/2026-12-04 --new-key
```

## Post-quantum receipt (Avalanche C-Chain mainnet, 5 Dec 2026)

`2026-12-05/`: the same flow as the Fuji run of 4 Dec, on C-Chain mainnet with real funds (gas for
the registry and the key registration, a $0.01 USDC payment to the team's own payTo). Team
self-test, not usage.

| Step | Value |
|---|---|
| `NiriumPqKeyRegistry` deployed | [`0xE7791Fa06FE503AacE8fa4f6FC2DFdc3922ba0a0`](https://snowtrace.io/address/0xE7791Fa06FE503AacE8fa4f6FC2DFdc3922ba0a0), tx [`0x4f28ae73…75a46`](https://snowtrace.io/tx/0x4f28ae73fffeea3008582975b41e13b5bee3047db7dd62ed52754145a2f75a46), block 102260794; on-chain code equals `artifact.json` |
| Payer `0xe3b9…87a7` registers its key | tx [`0x8bc80bee…09dbf`](https://snowtrace.io/tx/0x8bc80beea244d31abe8e9bd6200686dde4a151627eb196d4b3e7d9b9f4c09dbf), block 102260859, keyId `0xb3bec509…5760` |
| x402 payment, $0.01 through PayAI | tx [`0x9c5abd8f…e8d50`](https://snowtrace.io/tx/0x9c5abd8fca993e3c5f2465431d721ac4778b7fd15061c813322b47102d7e8d50), block 102260864 |

| File | `--require-pq` |
|---|---|
| cchain-mainnet-pq-binding.json | VALID: signature verifies, key registered in block 102260859 < payment block 102260864 |
| cchain-mainnet-pq-tampered-signature.json | INVALID: one byte of the ML-DSA signature flipped |
| cchain-mainnet-pq-other-key.json | INVALID: a valid ML-DSA signature from a key the payer never registered |
| cchain-mainnet-pq-registered-after.json | INVALID: the registered key on the first mainnet payment (26 Nov), before the registration |

Anchored on the Nirium mainnet node the same day: [`QmYjjSvivcKtpQAmhfx5VqSTQhi5oL1LQyFqkk5vj9erAi`](https://gateway.pinata.cloud/ipfs/QmYjjSvivcKtpQAmhfx5VqSTQhi5oL1LQyFqkk5vj9erAi),
byte-identical to `cchain-mainnet-pq-binding.json` and VALID with `--require-pq` after download; the
copy with a flipped pq byte was refused (400). Open it at
[nirium.xyz/avalanche/explorer](https://nirium.xyz/avalanche/explorer?cid=QmYjjSvivcKtpQAmhfx5VqSTQhi5oL1LQyFqkk5vj9erAi).

```bash
set -a; . <cchain.env>; set +a
NIRIUM_ALLOW_MAINNET=1 NIRIUM_PQ_SEED_FILE=<seed file> node avalanche/sdk/examples/pq-selftest.mjs --network eip155:43114 \
  --ref selftest-2026-12-05-cchain-pq-01 --before evidence/2026-11-26/cchain-mainnet-binding.json --out-dir evidence/2026-12-05 --new-key
```

## Ledger date and comparison (Avalanche Fuji, 16 Dec 2026)

`2026-12-16/`: what the policy authorized against what was paid, and a refusal with a ledger date. Team
self-test with test tokens, not usage.

| Step | Transaction | Result |
|---|---|---|
| The policy allows 0.01 USDC and it is paid | [`0xca682926…5ef2`](https://testnet.snowtrace.io/tx/0xca6829263fbea6138f6b3efa39b618504098740fc36dae1681dedabb76475ef2) | `compareReceipts` finds no difference between `allowed-decision.json`, `payment-binding.json` and the transfer |
| A lower limit refuses the next payment | none: nothing was signed | `denied-decision.json`; nothing settled with its nonce (`authorizationState` is false) |
| The refusal gets a ledger date | [`0x9f008f5f…3f2a`](https://testnet.snowtrace.io/tx/0x9f008f5f335064de6f7a7ea87db34760eb0199f8ca8d7957f697c96478e53f2a) | The refusal existed by block 62775325, 2026-12-16T19:47:24Z (`denied-decision-seal.json`) |

```bash
cd avalanche && npm ci
node verify-evm-receipt.mjs ../evidence/2026-12-16/payment-binding.json --decision ../evidence/2026-12-16/allowed-decision.json
node verify-evm-receipt.mjs ../evidence/2026-12-16/denied-decision.json --seal 0x9f008f5f335064de6f7a7ea87db34760eb0199f8ca8d7957f697c96478e53f2a
```

## Post-quantum signature in Ava Labs' proposed precompile

On 2026-12-15 the `pq` signature of `2026-12-05/cchain-mainnet-pq-binding.json` was accepted by
the ML-DSA precompile Ava Labs has proposed (draft, work branch, not live on any network); altered
copies were rejected. Our own local test, with the script and output in
[`2026-12-15/`](2026-12-15/README.md).

## Payment from a Safe (Avalanche Fuji, 22 Dec 2026)

`2026-12-22/`: a wallet with three owners, two of them required, pays 0.01 test USDC with x402 under a
policy, and its owners sign the receipt. Then one of the two owners that signed is replaced. Team
self-test with test tokens, not usage. Safe 1.4.1
[`0xA38E7bb9…0941`](https://testnet.snowtrace.io/address/0xA38E7bb939E422110757C6C0a5F0458083740941), PayAI as the facilitator.

| Step | Transaction | Block |
|---|---|---|
| The Safe pays | [`0xfb86fb4b…ee47`](https://testnet.snowtrace.io/tx/0xfb86fb4b7fa122b78fdafc5ed32cbb19b1c8e361c7937bfdcbec283b97acee47) | 63056583 |
| One of the owners that signed is replaced | [`0x43587b94…1c02`](https://testnet.snowtrace.io/tx/0x43587b94d8950556098ec041b128a2ad1259c7d9c501a925e9b638ad0eef1c02) | 63056595 |

| File | Verifier output, read after the owner was replaced |
|---|---|
| fuji-safe-binding.json | VALID: the Safe accepts the signature with its owners at block 63056583 |
| fuji-safe-tampered-record.json | INVALID: the purpose was edited after signing |
| fuji-safe-one-owner.json | INVALID: one owner's signature, the Safe requires two |
| fuji-safe-later-owner.json | INVALID: signed with the owner added after the payment, whose signature the Safe accepts today |

```bash
cd avalanche && npm ci
node verify-evm-receipt.mjs ../evidence/2026-12-22/fuji-safe-binding.json
```

The payment and its receipt come from `avalanche/sdk/examples/safe-selftest.mjs`.

## Payment from a Safe (C-Chain mainnet, 22 Dec 2026)

One payment of 0.01 USDC from a new Safe 1.4.1, two of three owners, to the team's own address, settled by
PayAI. Team self-test, not usage. Safe
[`0x91673A48…C96b`](https://snowtrace.io/address/0x91673A487c30F2330c429CE180012aaCfaA9C96b).

| Step | Transaction | Block |
|---|---|---|
| The Safe is created | [`0xc02713de…7a00`](https://snowtrace.io/tx/0xc02713de44c94b1947145ac716dfbdbbdd0a2c23f5c0766fb6f062b953ad7a00) | 103772108 |
| It receives 0.01 USDC | [`0xfd6a0ee3…3d8b`](https://snowtrace.io/tx/0xfd6a0ee32721c5f1a3adbde046780f8f4f966e43c4244dbe84ffc4dfdd323d8b) | 103772112 |
| The Safe pays with x402 | [`0x4694f7ea…6281`](https://snowtrace.io/tx/0x4694f7ea70bfc5dfb7f71aa1bd95707d8b9203885d1d5ac255a1303ed50a6281) | 103772117 |

| File | Verifier output |
|---|---|
| cchain-mainnet-safe-binding.json | VALID, 19 of 19 checks |
| cchain-mainnet-safe-tampered-record.json | INVALID: the purpose was edited after signing |
| cchain-mainnet-safe-one-owner.json | INVALID: one owner's signature, the Safe requires two |

Anchored on the Nirium mainnet node the same day: [`QmRBv7kerLvq8vv3MYXV5TnE8HpaiyW4TbEAeGvHmbGXAL`](https://nirium.xyz/avalanche/explorer?cid=QmRBv7kerLvq8vv3MYXV5TnE8HpaiyW4TbEAeGvHmbGXAL).
The node asks the Safe before it anchors, and refused the other two files.
