# 2026-12-15: a Nirium mainnet receipt in Ava Labs' proposed ML-DSA precompile

The `pq` block of the C-Chain mainnet self-test receipt
[`2026-12-05/cchain-mainnet-pq-binding.json`](../2026-12-05/cchain-mainnet-pq-binding.json)
(CID `QmYjjSvivcKtpQAmhfx5VqSTQhi5oL1LQyFqkk5vj9erAi`, payment
[`0x9c5abd8f…8d50`](https://snowtrace.io/tx/0x9c5abd8fca993e3c5f2465431d721ac4778b7fd15061c813322b47102d7e8d50),
block 102260864) was run through the ML-DSA precompile that Ava Labs has **proposed** for the EVM.
It is our own local test. The precompile is a draft on a work branch: it is not in libevm `main` and
not live on any Avalanche network. Receipts on C-Chain are still checked off chain by
`verify-evm-receipt.mjs --require-pq`.

| What | Value |
|---|---|
| Precompile source | [ava-labs/libevm](https://github.com/ava-labs/libevm), branch `arr4n/mldsa-precompile-pk-coupled-erc1271`, commit [`f9827423`](https://github.com/ava-labs/libevm/commit/f982742366106dd64925b0bf045182bf03956bc0) (2026-12-14) |
| Go | 1.27.5 linux/amd64 |
| Signature | ML-DSA-65 (FIPS 204), pure, empty context, made with `@noble/post-quantum` 0.7.1 |
| Message | `nirium-audit-v1:<content_sha256>`, 80 bytes |

| Case | Expected | Precompile |
|---|---|---|
| The receipt's signature | valid | **accepted** |
| One bit of the signature flipped | invalid | rejected |
| One bit of the statement flipped | invalid | rejected |

The test also fails when the real signature is marked invalid, so it can fail. The ERC-1271
"Quill" path was skipped: it only verifies 32-byte hashes and this message is 80 bytes.

## Reproduce

```bash
git clone -b arr4n/mldsa-precompile-pk-coupled-erc1271 https://github.com/ava-labs/libevm
cd libevm && git checkout f982742366106dd64925b0bf045182bf03956bc0
node <nirium-avalanche>/evidence/2026-12-15/libevm-precompile-vectors.mjs \
  <nirium-avalanche>/evidence/2026-12-05/cchain-mainnet-pq-binding.json \
  x/mldsaevm/quills/zz_nirium_local_test.go
cd x/mldsaevm && go test ./quills/ -run 'TestVectors/nirium' -v   # needs Go >= 1.26 (crypto/mldsa)
```

Output on 2026-12-15:

```text
--- PASS: TestVectors (0.02s)
    --- PASS: TestVectors/nirium-local/cchain-mainnet-receipt (0.00s)
        --- PASS: TestVectors/nirium-local/cchain-mainnet-receipt/precompile (0.00s)
        --- SKIP: TestVectors/nirium-local/cchain-mainnet-receipt/Quill (0.00s)
    --- PASS: TestVectors/nirium-local/bit-flipped-signature (0.00s)
        --- PASS: TestVectors/nirium-local/bit-flipped-signature/precompile (0.00s)
        --- SKIP: TestVectors/nirium-local/bit-flipped-signature/Quill (0.00s)
    --- PASS: TestVectors/nirium-local/altered-statement (0.00s)
        --- PASS: TestVectors/nirium-local/altered-statement/precompile (0.00s)
        --- SKIP: TestVectors/nirium-local/altered-statement/Quill (0.00s)
ok  	github.com/ava-labs/libevm/x/mldsaevm/quills	0.068s
```

The payment was made by the team with its own funds to test the flow (`selftest`), not usage.
