# NiriumPqKeyRegistry

Each address registers, once, the sha-256 of its own ML-DSA-65 (NIST FIPS 204) public key. A Nirium
receipt may carry a post-quantum signature (`pq`) next to the payer's EIP-191 one; this registry is
what ties that key to the payer. Format and checks: [`docs/payment-binding-v1.md`](../../docs/payment-binding-v1.md).

- `register(bytes32 keyId)`: from the payer's own address. Reverts with `AlreadyRegistered` if that
  address registered before, and with `EmptyKeyId` for zero. The first registration never changes:
  after secp256k1 is broken, whoever recovers the payer's key cannot replace it with their own.
- `registrationOf(address)`: `(keyId, blockNumber, timestamp)`, zero when not registered.
- No owner, no admin, no upgrade, no funds, no fees. The deployer gets no rights.

| Network | Address | Deploy |
|---|---|---|
| Fuji (`eip155:43113`) | `0x3aE0F4004bb67B8f754DE1fa8EA666A1B301D5b3` | tx `0xf8257751da2de50611bfc7eb558dfed84cb94034f5c5ffd72882747690e8187f`, 4 Dec 2026 |
| C-Chain (`eip155:43114`) | `0xE7791Fa06FE503AacE8fa4f6FC2DFdc3922ba0a0` | tx `0x4f28ae73fffeea3008582975b41e13b5bee3047db7dd62ed52754145a2f75a46`, 5 Dec 2026 |

## Build and deploy

```bash
npm ci
npm run build    # solc 0.8.28 (pinned), optimizer 200, evmVersion paris -> artifact.json
npm run check    # fails if artifact.json is not the bytecode of the source (CI runs this)
NIRIUM_EVM_DEPLOYER_KEY=0x.. node deploy.mjs --network eip155:43113
```

`deploy.mjs` refuses C-Chain mainnet without `NIRIUM_ALLOW_MAINNET=1`, never prints the key, and
checks that the code on chain equals `artifact.json`'s `deployedBytecode`.

## From the library

```js
import { privateKeyToAccount } from "viem/accounts";
import { pqKeygen, registerPqKey, bindReceipt, verifyReceipt } from "nirium-avalanche";

const account = privateKeyToAccount(process.env.PAYER_KEY);
const pq = pqKeygen();                       // keep pq.seed safe: it rebuilds the key pair
await registerPqKey({ account, publicKey: pq.publicKey, network: "eip155:43113" }); // once
const doc = await bindReceipt({ tx, network: "eip155:43113", ref, signer: account, pqSigner: pq });
(await verifyReceipt(doc, { requirePq: true })).ok; // true
```

The ML-DSA-65 check runs in the verifier (CLI and browser), not in a contract: C-Chain has no ML-DSA
precompile yet. It protects the receipt, not the payment.
