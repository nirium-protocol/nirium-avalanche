// Post-quantum signature for Nirium receipts on Avalanche (ML-DSA-65, NIST FIPS 204).
//
//   const pq = pqKeygen();                                   // keep pq.seed safe; it rebuilds the pair
//   await registerPqKey({ account, publicKey: pq.publicKey, network: "eip155:43113" }); // once, ever
//   const doc = await bindReceipt({ ..., signer: account, pqSigner: pq });
//
// Only the first key an address registers counts, and it cannot be changed later: register it once,
// before the payments it will cover. The secret never leaves this process; Nirium never sees it.
// It protects the receipt, not the payment (the payment stays signed with secp256k1).

import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { createPublicClient, createWalletClient, http, stringToBytes } from "viem";
import {
  PQ_ALG, PQ_REGISTRY, PQ_REGISTRY_ABI, pqKeyId, pqStatement, bytesToBase64,
  verifyPqSignature, readPqRegistration, checkPqRegistration,
} from "../verify-evm-pq.mjs";
import { getNetwork } from "./networks.mjs";

export { PQ_ALG, PQ_REGISTRY, pqKeyId, verifyPqSignature, readPqRegistration, checkPqRegistration };

const SEED_BYTES = 32;

/** New ML-DSA-65 key pair. Pass a 32-byte seed to rebuild one you already have. */
export function pqKeygen(seed) {
  const s = seed ?? globalThis.crypto.getRandomValues(new Uint8Array(SEED_BYTES));
  if (!(s instanceof Uint8Array) || s.length !== SEED_BYTES) throw new Error(`pqKeygen: seed must be ${SEED_BYTES} bytes`);
  const { publicKey, secretKey } = ml_dsa65.keygen(s);
  return { seed: s, publicKey, secretKey };
}

/** The `pq` block: ML-DSA-65 over nirium-audit-v1:<content_sha256>, the statement `agent` signs. */
export function attestPq(contentSha256, keys) {
  if (!keys?.publicKey || !keys?.secretKey) throw new Error("attestPq: keys need publicKey and secretKey");
  const signature = ml_dsa65.sign(stringToBytes(pqStatement(contentSha256)), keys.secretKey);
  return { alg: PQ_ALG, key: bytesToBase64(keys.publicKey), signature: bytesToBase64(signature) };
}

/**
 * Registers sha-256 of the ML-DSA-65 public key for `account` in NiriumPqKeyRegistry.
 * The account sends the transaction itself and pays its gas. Reverts with AlreadyRegistered if the
 * account registered before (any key): there is no second registration.
 * @param {object} o { account (viem account), publicKey, network, rpcUrl? }
 * @returns {Promise<{ tx, keyId, registry, blockNumber }>}
 */
export async function registerPqKey({ account, publicKey, network, rpcUrl }) {
  const net = getNetwork(network);
  const registry = PQ_REGISTRY[network];
  if (!registry) throw new Error(`registerPqKey: no NiriumPqKeyRegistry on ${network} yet`);
  const keyId = pqKeyId(publicKey);
  const pub = createPublicClient({ chain: net.chain, transport: http(rpcUrl) });
  const existing = await readPqRegistration(pub, network, account.address);
  if (existing) throw new Error(`registerPqKey: ${account.address} already registered ${existing.keyId} in block ${existing.blockNumber}`);
  const wallet = createWalletClient({ chain: net.chain, account, transport: http(rpcUrl) });
  const tx = await wallet.writeContract({ address: registry, abi: PQ_REGISTRY_ABI, functionName: "register", args: [keyId] });
  const receipt = await pub.waitForTransactionReceipt({ hash: tx, timeout: 120_000 });
  if (receipt.status !== "success") throw new Error(`registerPqKey: tx ${tx} ${receipt.status}`);
  return { tx, keyId, registry, blockNumber: Number(receipt.blockNumber) };
}
