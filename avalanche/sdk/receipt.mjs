// bindReceipt(): builds a "nirium-payment-binding-v1" receipt for a settled x402 payment on
// Avalanche, bound to the exact USDC Transfer log (block-level logIndex) and its EIP-3009 nonce,
// and signs it as the payer when a signer is given. Format: docs/payment-binding-v1.md.
//
// The receipt adds what the chain does not keep: who declared the payment and what it was for
// (`purpose`). It does not prove delivery.

import { createPublicClient, http, decodeEventLog, parseAbi, isAddressEqual, getAddress } from "viem";
import {
  contentSha256, canonicalize, sha256Hex, sha256BytesHex, verifyBinding, verifyBindingDocument, VERSION, STATEMENT_PREFIX,
  paymentAttemptOf, sellerReceiptPayload, sellerReceiptConflicts, EOA_ALG, CONTRACT_WALLET_ALG, contractWalletSignature,
} from "../verify-evm-core.mjs";
import { getNetwork, USDC_DECIMALS } from "./networks.mjs";
import { attestPq } from "./pq.mjs";

const ABI = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
]);

function sortKeys(v) {
  if (v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(sortKeys);
  return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
}

/**
 * @param {object} o
 * @param {string} o.tx         settled tx hash (from the PAYMENT-RESPONSE header's `transaction`)
 * @param {string} o.network    "eip155:43113" | "eip155:43114"
 * @param {string} o.ref        order reference (purpose.ref)
 * @param {string} [o.resource] the paid URL
 * @param {string} [o.note]     short, no personal data
 * @param {string[]} [o.labels] e.g. ["selftest"]; default []
 * @param {object} [o.signer]   viem account of the payer ({ address, signMessage }); omit for an unsigned receipt.
 *                              For a contract wallet, safeSigner() or any { address, signMessage, contractWallet: true }
 *                              whose signature the wallet accepts through ERC-1271
 * @param {object} [o.pqSigner] ML-DSA-65 key pair from pqKeygen(); adds a post-quantum `pq` signature (needs `signer`)
 * @param {string} [o.payer]    narrow the Transfer when the tx settled several (batch)
 * @param {string} [o.payTo]
 * @param {string} [o.rpcUrl]
 * @param {number} [o.waitMs]   how long to wait for the tx to appear on the RPC, default 60000
 * @param {object} [o.sellerReceipt] the seller's signed receipt (x402 Offer and Receipt extension; sellerReceiptOf()
 *                              reads it from the response). Bound as `record.seller` = its format and digest.
 * @param {Uint8Array|ArrayBuffer|string} [o.responseBody] the body the paid request returned (after content
 *                              decoding). Bound as `record.response.sha256`.
 *
 * With `resource`, the receipt also gets `payment.attempt`, the id its decision receipt carries.
 * Extensions: docs/receipt-extensions-v1.md.
 */
export async function bindReceipt(o) {
  const { tx, network, ref } = o;
  if (!/^0x[0-9a-fA-F]{64}$/.test(String(tx))) throw new Error("bindReceipt: tx must be a 0x 32-byte hash");
  if (typeof ref !== "string" || !ref.trim()) throw new Error("bindReceipt: ref (purpose.ref) is required");
  if (o.sellerReceipt !== undefined) {
    const sp = sellerReceiptPayload(o.sellerReceipt);
    if (sp instanceof Error) throw new Error(`bindReceipt: sellerReceipt: ${sp.message}`);
  }
  let response;
  if (o.responseBody !== undefined) {
    const b = typeof o.responseBody === "string" ? new TextEncoder().encode(o.responseBody)
      : o.responseBody instanceof ArrayBuffer ? new Uint8Array(o.responseBody) : o.responseBody;
    if (!(b instanceof Uint8Array)) throw new Error("bindReceipt: responseBody must be a Uint8Array, an ArrayBuffer or a string");
    response = { sha256: sha256BytesHex(b) };
  }
  const net = getNetwork(network);
  const client = createPublicClient({ chain: net.chain, transport: http(o.rpcUrl) });
  const chainId = await client.getChainId();
  if (`eip155:${chainId}` !== network) throw new Error(`RPC chainId ${chainId} does not match ${network}`);
  // Right after settlement the public RPC may not have the receipt yet: wait for it (bounded).
  const receipt = await client.waitForTransactionReceipt({ hash: tx, timeout: o.waitMs ?? 60_000, pollingInterval: 2_000 });
  if (receipt.status !== "success") throw new Error(`tx status ${receipt.status}`);

  const decoded = receipt.logs
    .filter((l) => isAddressEqual(l.address, net.usdc))
    .map((l) => { try { return { log: l, ev: decodeEventLog({ abi: ABI, data: l.data, topics: l.topics }) }; } catch { return null; } })
    .filter(Boolean);
  const payerHint = o.signer?.address ?? o.payer;
  let transfers = decoded.filter((d) => d.ev.eventName === "Transfer");
  if (payerHint) transfers = transfers.filter((d) => isAddressEqual(d.ev.args.from, payerHint));
  if (o.payTo) transfers = transfers.filter((d) => isAddressEqual(d.ev.args.to, o.payTo));
  if (transfers.length !== 1) throw new Error(`expected exactly 1 USDC Transfer${payerHint ? " from " + payerHint : ""}${o.payTo ? " to " + o.payTo : ""}, found ${transfers.length}`);
  const t = transfers[0];
  const payer = getAddress(t.ev.args.from);
  const auths = decoded.filter((d) => d.ev.eventName === "AuthorizationUsed" && isAddressEqual(d.ev.args.authorizer, payer));
  if (auths.length !== 1) throw new Error(`expected exactly 1 AuthorizationUsed by ${payer}, found ${auths.length}`);

  const payment = {
    amount: t.ev.args.value.toString(),
    asset: getAddress(net.usdc),
    decimals: USDC_DECIMALS,
    from: payer,
    locator: { index: t.log.logIndex, kind: "evm-log" },
    network,
    to: getAddress(t.ev.args.to),
    tx,
    x402: { nonce: auths[0].ev.args.nonce.toLowerCase(), resource: o.resource ?? "unknown", scheme: "exact" },
  };
  const attempt = paymentAttemptOf(payment);
  if (attempt !== undefined) payment.attempt = attempt;
  let seller;
  if (o.sellerReceipt !== undefined) {
    const conflicts = sellerReceiptConflicts(sellerReceiptPayload(o.sellerReceipt), payment);
    if (conflicts.length) throw new Error(`bindReceipt: the seller's receipt does not match this payment: ${conflicts.join("; ")}`);
    seller = { format: o.sellerReceipt.format, sha256: contentSha256(o.sellerReceipt) };
  }
  const record = sortKeys({
    labels: o.labels ?? [],
    payment,
    purpose: { note: o.note ?? "", ref },
    ...(response ? { response } : {}),
    ...(seller ? { seller } : {}),
  });
  const hash = contentSha256(record);
  // Compatible with the Audit Trail verifier: sha256(JSON.stringify(record)) is the same hash.
  const plain = sha256Hex(JSON.stringify(record));
  if (plain !== hash || JSON.stringify(record) !== canonicalize(record)) throw new Error("record is not in canonical order (bug)");

  const doc = { version: VERSION, content_sha256: hash, record };
  if (o.signer) {
    if (!isAddressEqual(o.signer.address, payer)) throw new Error(`signer ${o.signer.address} is not the payer ${payer}`);
    const statement = STATEMENT_PREFIX + hash;
    const signature = await o.signer.signMessage({ message: statement });
    if (o.signer.contractWallet) {
      // Too few owners, or owners the wallet did not have at that block, would give a receipt nobody can verify.
      const r = await contractWalletSignature(client, { wallet: payer, statement, signature, blockNumber: receipt.blockNumber });
      if (!r.ok) throw new Error(`bindReceipt: the payer's wallet does not accept this signature: ${r.detail}`);
    }
    doc.agent = { alg: o.signer.contractWallet ? CONTRACT_WALLET_ALG : EOA_ALG, key: getAddress(o.signer.address), signature, statement };
  }
  if (o.pqSigner) {
    if (!o.signer) throw new Error("bindReceipt: pqSigner needs signer (the key is registered by the payer's address)");
    doc.pq = attestPq(hash, o.pqSigner);
  }
  doc.network = network;
  return doc;
}

/**
 * Verifies a receipt against the chain. Returns { ok, checks, transfer }. `sellerSigner` ("payTo" or a
 * 0x address) also checks who signed the seller's EIP-712 receipt given in `sellerReceipt`.
 */
export function verifyReceipt(doc, { requireSignature = true, requirePq = false, rpcUrl, sellerReceipt, responseBody, sellerSigner } = {}) {
  return verifyBinding(doc, { requireSig: requireSignature, requirePq, rpc: rpcUrl, sellerReceipt, responseBody, sellerSigner });
}

/**
 * Offline check of a receipt document (no RPC): format, hash, payer signature, extensions.
 * Returns { ok, scope: "document", checks }; the transfer itself is NOT checked.
 */
export function verifyReceiptDocument(doc, { requireSignature = true, sellerReceipt, responseBody, sellerSigner } = {}) {
  return verifyBindingDocument(doc, { requireSig: requireSignature, sellerReceipt, responseBody, sellerSigner });
}
