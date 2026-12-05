// Post-quantum signature (ML-DSA-65): no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pqKeygen, attestPq, pqKeyId, verifyPqSignature } from "../pq.mjs";
import { base64ToBytes, PQ_PUBLIC_KEY_BYTES, PQ_SIGNATURE_BYTES } from "../../verify-evm-pq.mjs";

const SHA = "63fc6f".padEnd(64, "0");
const SEED = new Uint8Array(32).fill(7);

test("same seed gives the same key pair; sizes match FIPS 204 ML-DSA-65", () => {
  const a = pqKeygen(SEED), b = pqKeygen(SEED);
  assert.deepEqual(a.publicKey, b.publicKey);
  assert.equal(a.publicKey.length, PQ_PUBLIC_KEY_BYTES);
  const pq = attestPq(SHA, a);
  assert.equal(base64ToBytes(pq.signature).length, PQ_SIGNATURE_BYTES);
});

test("a fresh signature verifies over nirium-audit-v1:<content_sha256>", () => {
  const k = pqKeygen();
  assert.deepEqual(verifyPqSignature(attestPq(SHA, k), SHA), { ok: true });
});

test("another content hash, a flipped signature byte, or another key fails", () => {
  const k = pqKeygen(SEED);
  const pq = attestPq(SHA, k);
  assert.equal(verifyPqSignature(pq, "1".repeat(64)).ok, false);
  const sig = base64ToBytes(pq.signature); sig[100] ^= 1;
  assert.equal(verifyPqSignature({ ...pq, signature: Buffer.from(sig).toString("base64") }, SHA).ok, false);
  const other = pqKeygen();
  assert.equal(verifyPqSignature({ ...pq, key: Buffer.from(other.publicKey).toString("base64") }, SHA).ok, false);
});

test("malformed blocks are rejected with a reason, never thrown", () => {
  assert.equal(verifyPqSignature(null, SHA).ok, false);
  assert.equal(verifyPqSignature({ alg: "ml-dsa-44", key: "AA==", signature: "AA==" }, SHA).ok, false);
  assert.match(verifyPqSignature({ alg: "ml-dsa-65", key: "AA==", signature: "AA==" }, SHA).error, /1952 bytes/);
  assert.match(verifyPqSignature({ alg: "ml-dsa-65", key: "not base64!", signature: "AA==" }, SHA).error, /base64/);
});

test("pqKeyId is sha-256 of the raw key, as bytes32 hex", () => {
  const k = pqKeygen(SEED);
  assert.match(pqKeyId(k.publicKey), /^0x[0-9a-f]{64}$/);
  assert.equal(pqKeyId(k.publicKey), pqKeyId(Buffer.from(k.publicKey).toString("base64")));
});

test("the pq block of a real Stellar mainnet receipt verifies here: one format on both chains", () => {
  const f = JSON.parse(readFileSync(new URL("../../fixtures/stellar-mainnet-pq-QmS3gaAi.json", import.meta.url), "utf8"));
  assert.deepEqual(verifyPqSignature(f.pq, f.content_sha256), { ok: true });
  // Same key id the Stellar account registered (manage_data nirium-pq-v1) on 4-dic-2026.
  assert.equal(pqKeyId(f.pq.key), "0x67b0250704a5f9127f2aa9724eecff3b9ff93dd7915db3210a249542fc9a14b1");
});
