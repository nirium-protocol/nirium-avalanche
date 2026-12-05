// verify-evm-pq.mjs - the post-quantum part of a Nirium EVM receipt.
//
// A receipt may carry, next to the payer's EIP-191 `agent` signature, a second signature `pq`:
//   "pq": { "alg": "ml-dsa-65", "key": "<base64, 1952 bytes>", "signature": "<base64, 3309 bytes>" }
// ML-DSA-65 (NIST FIPS 204), pure, empty context, over the SAME statement `agent` signs:
//   nirium-audit-v1:<content_sha256>
// Same format as the Stellar SDK (`nirium`, packages/sdk/src/pq.ts), so one key and one statement
// work on both chains.
//
// It protects the receipt, not the payment: the payment is still signed with secp256k1.
//
// The signature alone does not say whose key it is. NiriumPqKeyRegistry (pq-registry/) does: the
// payer registers sha-256 of the key from its own address, once, and verifiers accept the key only
// if it is that registration and it landed in a block before the payment.
//
// No Node-only APIs (runs in the browser like verify-evm-core.mjs). No keys, no writes.

import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { sha256, stringToBytes, parseAbi } from "viem";

export const PQ_ALG = "ml-dsa-65";
export const PQ_PUBLIC_KEY_BYTES = 1952;
export const PQ_SIGNATURE_BYTES = 3309;
const STATEMENT_PREFIX = "nirium-audit-v1:";
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** NiriumPqKeyRegistry per network. */
export const PQ_REGISTRY = Object.freeze({
  // Fuji, deployed 4-dic-2026: tx 0xf8257751da2de50611bfc7eb558dfed84cb94034f5c5ffd72882747690e8187f, block 62126784
  "eip155:43113": "0x3aE0F4004bb67B8f754DE1fa8EA666A1B301D5b3",
  // C-Chain mainnet, deployed 5-dic-2026: tx 0x4f28ae73fffeea3008582975b41e13b5bee3047db7dd62ed52754145a2f75a46, block 102260794
  "eip155:43114": "0xE7791Fa06FE503AacE8fa4f6FC2DFdc3922ba0a0",
});

export const PQ_REGISTRY_ABI = parseAbi([
  "function register(bytes32 keyId)",
  "function registrationOf(address account) view returns (bytes32 keyId, uint64 blockNumber, uint64 timestamp)",
  "event PqKeyRegistered(address indexed account, bytes32 indexed keyId, uint64 blockNumber)",
  "error AlreadyRegistered(bytes32 keyId)",
  "error EmptyKeyId()",
]);

export function base64ToBytes(s, label = "value") {
  if (typeof s !== "string" || s.length % 4 !== 0 || !BASE64.test(s)) throw new Error(`${label} must be base64`);
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(s, "base64"));
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

export function bytesToBase64(b) {
  if (typeof Buffer !== "undefined") return Buffer.from(b).toString("base64");
  let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s);
}

function asBytes(v, label) {
  if (v instanceof Uint8Array) return v;
  if (typeof v === "string" && /^0x[0-9a-fA-F]*$/.test(v)) return Uint8Array.from(v.slice(2).match(/../g) ?? [], (h) => parseInt(h, 16));
  return base64ToBytes(v, label);
}

/** sha-256 of the raw ML-DSA-65 public key, as 0x-prefixed bytes32 (what the registry stores). */
export function pqKeyId(publicKey) {
  return sha256(asBytes(publicKey, "publicKey"));
}

export function pqStatement(contentSha256) {
  if (typeof contentSha256 !== "string" || !/^[0-9a-fA-F]{64}$/.test(contentSha256)) throw new Error("content_sha256 must be 64 hex chars");
  return STATEMENT_PREFIX + contentSha256.toLowerCase();
}

/** Checks only the ML-DSA-65 signature of a `pq` block. Returns { ok, error? }. */
export function verifyPqSignature(pq, contentSha256) {
  if (typeof pq !== "object" || pq === null || Array.isArray(pq)) return { ok: false, error: "`pq` must be an object { alg, key, signature }" };
  if (pq.alg !== PQ_ALG) return { ok: false, error: `pq.alg must be "${PQ_ALG}"` };
  let pk, sig, statement;
  try {
    pk = base64ToBytes(pq.key, "pq.key");
    sig = base64ToBytes(pq.signature, "pq.signature");
    statement = pqStatement(contentSha256);
  } catch (e) { return { ok: false, error: e.message }; }
  if (pk.length !== PQ_PUBLIC_KEY_BYTES) return { ok: false, error: `pq.key must be ${PQ_PUBLIC_KEY_BYTES} bytes, got ${pk.length}` };
  if (sig.length !== PQ_SIGNATURE_BYTES) return { ok: false, error: `pq.signature must be ${PQ_SIGNATURE_BYTES} bytes, got ${sig.length}` };
  let good = false;
  try { good = ml_dsa65.verify(sig, stringToBytes(statement), pk); } catch { good = false; }
  return good ? { ok: true } : { ok: false, error: `pq.signature does not verify over "${statement}"` };
}

/**
 * The payer's registration, read from NiriumPqKeyRegistry.
 * @returns {Promise<{ registry, keyId, blockNumber, timestamp } | null>} null when not registered
 */
export async function readPqRegistration(client, network, account) {
  const registry = PQ_REGISTRY[network];
  if (!registry) throw new Error(`no NiriumPqKeyRegistry on ${network} yet`);
  const [keyId, blockNumber, timestamp] = await client.readContract({
    address: registry, abi: PQ_REGISTRY_ABI, functionName: "registrationOf", args: [account],
  });
  if (/^0x0{64}$/.test(keyId)) return null;
  return { registry, keyId, blockNumber: Number(blockNumber), timestamp: Number(timestamp) };
}

/**
 * Whether `publicKey` is the key `account` registered, before `beforeBlock`.
 * status: "registered-before" | "registered-after" | "other-key" | "not-registered"
 */
export async function checkPqRegistration(client, network, account, publicKey, beforeBlock) {
  const reg = await readPqRegistration(client, network, account);
  if (!reg) return { status: "not-registered", registration: null };
  const keyId = pqKeyId(publicKey);
  if (reg.keyId.toLowerCase() !== keyId.toLowerCase()) return { status: "other-key", registration: reg };
  if (beforeBlock !== undefined && !(reg.blockNumber < Number(beforeBlock))) return { status: "registered-after", registration: reg };
  return { status: "registered-before", registration: reg };
}

