// Builds the conformance vectors in ../../vectors/receipts (docs/receipt-extensions-v1.md).
//   node test/vectors-build.mjs          writes them
//   test/vectors.test.mjs                checks every one and that the files are up to date
//
// The payer key is a TEST key whose private key is public on purpose: sha256("nirium receipt vectors: payer").
// The seller receipts carry placeholder signatures: the vectors test the digest and the payload
// fields Nirium binds, never the seller's signature (that is @x402/extensions' job).

import { writeFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { privateKeyToAccount } from "viem/accounts";
import { sha256, stringToBytes } from "viem";
import { canonicalize, contentSha256, sha256Hex, paymentAttemptOf, attemptOf, STATEMENT_PREFIX } from "../verify-evm-core.mjs";

const NETWORK = "eip155:43113";
const USDC = "0x5425890298aed601595a70AB815c96711a31Bc65";
const account = (name) => privateKeyToAccount(sha256(stringToBytes(`nirium receipt vectors: ${name}`)));
const PAYER = account("payer").address;
const OTHER = account("other").address;
const PAYTO = account("payto").address;
const TX = "0x" + "5e".repeat(32);
const RESOURCE = "https://seller.example/v1/report";
const NONCE = "0x" + "f3a9c2e1b4d5a697".repeat(4);
const clone = (o) => JSON.parse(JSON.stringify(o));
async function sign(record, signer = "payer", { version = "nirium-payment-binding-v1", key = PAYER, network = NETWORK } = {}) {
  const content_sha256 = contentSha256(record);
  const statement = STATEMENT_PREFIX + content_sha256;
  const signature = await account(signer).signMessage({ message: statement });
  return { version, content_sha256, record, agent: { alg: "eip191-secp256k1", key, signature, statement }, network };
}
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");

function payment(extra = {}) {
  return {
    amount: "10000", asset: USDC, decimals: 6, from: PAYER,
    locator: { index: 7, kind: "evm-log" },
    network: NETWORK, to: PAYTO, tx: TX, x402: { nonce: NONCE, resource: RESOURCE, scheme: "exact" }, ...extra,
  };
}
const withAttempt = (p) => ({ ...p, attempt: paymentAttemptOf(p) });
const paymentRecord = (p, more = {}) => JSON.parse(canonicalize({ labels: ["vector"], payment: p, purpose: { note: "", ref: "order-42" }, ...more }));

const sellerPayload = { version: 1, network: NETWORK, resourceUrl: RESOURCE, payer: PAYER, issuedAt: 1765843200, transaction: TX };
const SELLER_EIP712 = { format: "eip712", payload: sellerPayload, signature: "0x" + "11".repeat(65) };
const SELLER_JWS = { format: "jws", signature: `${b64url({ alg: "EdDSA", kid: "did:web:seller.example#key-1" })}.${b64url(sellerPayload)}.${"A".repeat(86)}` };
const sellerRef = (r) => ({ format: r.format, sha256: contentSha256(r) });
const BODY = '{"report":"daily","items":3}';

function intent(extra = {}) {
  const i = {
    amount: "10000", asset: USDC, contextHash: "a".repeat(64), decimals: 6, from: PAYER, method: "GET",
    network: NETWORK, nonce: NONCE, payloadHash: "b".repeat(64), resource: RESOURCE, to: PAYTO, ...extra,
  };
  return { ...i, attempt: attemptOf(i) };
}
const decisionDoc = (decision, i = intent()) => sign(JSON.parse(canonicalize({ decision, intent: i, labels: ["vector"], purpose: { ref: "order-42" } })),
  "payer", { version: "nirium-decision-v1" });
const evidence = { check: "x402payto1", fetchedAt: "2026-12-16T18:00:00.000Z", host: "seller.example", source: "dns" };

export async function buildVectors() {
  const v = [];
  const pay = async (id, expect, description, doc, inputs) => v.push({ id, kind: "payment-binding", expect, description, ...(inputs ? { inputs } : {}), doc: await doc });
  const dec = async (id, expect, description, doc) => v.push({ id, kind: "decision", expect, description, doc: await doc });

  await pay("p01-plain", "valid", "An x402 receipt without any extension: what every receipt was before.", sign(paymentRecord(payment())));
  const pa = withAttempt(payment());
  await pay("p02-attempt", "valid", "payment.attempt = sha256(canonical(amount, asset, from, network, nonce, resource, to)).", sign(paymentRecord(pa)));
  await pay("p03-attempt-wrong", "invalid", "payment.attempt that is not the attempt of this payment (re-hashed and re-signed, so only the attempt check fails).",
    sign(paymentRecord({ ...pa, attempt: "0".repeat(64) })));
  await pay("p04-attempt-without-resource", "invalid", "A receipt that does not name its paid URL (x402.resource \"unknown\") cannot carry an attempt.",
    sign(paymentRecord({ ...pa, x402: { ...pa.x402, resource: "unknown" } })));
  await pay("p05-seller-eip712", "valid", "seller binds the seller's eip712 receipt; given that receipt, digest and payload fields match.",
    sign(paymentRecord(pa, { seller: sellerRef(SELLER_EIP712) })), { sellerReceipt: SELLER_EIP712 });
  await pay("p06-seller-jws", "valid", "seller binds the seller's JWS receipt; the payload is the decoded middle part.",
    sign(paymentRecord(pa, { seller: sellerRef(SELLER_JWS) })), { sellerReceipt: SELLER_JWS });
  const altered = clone(SELLER_EIP712); altered.payload.issuedAt += 1;
  await pay("p07-seller-digest-mismatch", "invalid", "The seller receipt given is not the one whose digest the payer signed.",
    sign(paymentRecord(pa, { seller: sellerRef(SELLER_EIP712) })), { sellerReceipt: altered });
  const otherPayer = clone(SELLER_EIP712); otherPayer.payload.payer = OTHER;
  await pay("p08-seller-other-payer", "invalid", "The digest matches, but the seller's receipt names another payer.",
    sign(paymentRecord(pa, { seller: sellerRef(otherPayer) })), { sellerReceipt: otherPayer });
  const otherTx = clone(SELLER_EIP712); otherTx.payload.transaction = TX.slice(0, -1) + "f";
  await pay("p09-seller-other-transaction", "invalid", "The digest matches, but the seller's receipt names another transaction.",
    sign(paymentRecord(pa, { seller: sellerRef(otherTx) })), { sellerReceipt: otherTx });
  await pay("p10-seller-not-given", "valid", "seller is present and well formed; without the seller's receipt it is reported as not checked.",
    sign(paymentRecord(pa, { seller: sellerRef(SELLER_EIP712) })));
  await pay("p11-seller-bad-format", "invalid", "seller.format must be jws or eip712.",
    sign(paymentRecord(pa, { seller: { format: "pdf", sha256: "c".repeat(64) } })));
  await pay("p12-response", "valid", "response.sha256 is the sha256 of the body bytes; given the body (UTF-8 text here), it matches.",
    sign(paymentRecord(pa, { response: { sha256: sha256Hex(BODY) } })), { responseBody: BODY });
  await pay("p13-response-other-body", "invalid", "The body given is not the one whose hash the payer signed.",
    sign(paymentRecord(pa, { response: { sha256: sha256Hex(BODY) } })), { responseBody: BODY + " " });
  await pay("p14-response-extra-field", "invalid", "response carries only sha256.",
    sign(paymentRecord(pa, { response: { sha256: sha256Hex(BODY), size: BODY.length } })));
  const tampered = await sign(paymentRecord(pa)); tampered.record.purpose.ref = "order-43";
  await pay("p15-record-changed-after-signing", "invalid", "The record changed after signing: content_sha256 no longer matches.", tampered);
  await pay("p16-signed-by-another-key", "invalid", "Signed by a key that is not the payer's.", sign(paymentRecord(pa), "other"));
  const lone = await sign(paymentRecord(pa));
  lone.record.purpose.note = "\ud800";
  await pay("p17-lone-surrogate", "invalid", "A lone surrogate cannot be canonicalized (RFC 8785): the hash is refused, never guessed.", lone);

  await dec("d01-deny-amount", "valid", "DENY with code AMOUNT_OVER_LIMIT and the attempt id.",
    decisionDoc({ code: "AMOUNT_OVER_LIMIT", outcome: "DENY", policyVersion: "rules-v1", reason: "amount 10000 above limit 5000" }));
  await dec("d02-wait-approval", "valid", "WAIT with code NEEDS_APPROVAL.",
    decisionDoc({ code: "NEEDS_APPROVAL", outcome: "WAIT", policyVersion: "rules-v1", reason: "amount 10000 needs approval (above 5000)" }));
  await dec("d03-deny-payto-mismatch", "valid", "DENY PAYTO_MISMATCH with the evidence of what was read, where and when.",
    decisionDoc({ code: "PAYTO_MISMATCH", evidence, outcome: "DENY", policyVersion: "rules-v1" }));
  await dec("d04-allowed-joins-payment", "valid", "An ALLOWED decision whose intent.attempt equals payment.attempt of p02: the two receipts join.",
    decisionDoc({ outcome: "ALLOWED", policyVersion: "rules-v1" }));
  await dec("d05-code-wrong-outcome", "invalid", "NEEDS_APPROVAL goes only with WAIT.",
    decisionDoc({ code: "NEEDS_APPROVAL", outcome: "DENY", policyVersion: "rules-v1" }));
  await dec("d06-unknown-code", "invalid", "decision.code outside the closed list.",
    decisionDoc({ code: "TOO_EXPENSIVE", outcome: "DENY", policyVersion: "rules-v1" }));
  await dec("d07-mismatch-without-evidence", "invalid", "PAYTO_MISMATCH needs decision.evidence.",
    decisionDoc({ code: "PAYTO_MISMATCH", outcome: "DENY", policyVersion: "rules-v1" }));
  await dec("d08-evidence-other-code", "invalid", "decision.evidence goes only with PAYTO_MISMATCH.",
    decisionDoc({ code: "PAYTO_NOT_ALLOWED", evidence, outcome: "DENY", policyVersion: "rules-v1" }));
  await dec("d09-evidence-bad-source", "invalid", "evidence.source is dns or site.",
    decisionDoc({ code: "PAYTO_MISMATCH", evidence: { ...evidence, source: "cache" }, outcome: "DENY", policyVersion: "rules-v1" }));
  await dec("d10-attempt-wrong", "invalid", "intent.attempt that is not the attempt of this intent.",
    decisionDoc({ code: "AMOUNT_OVER_LIMIT", outcome: "DENY", policyVersion: "rules-v1" }, { ...intent(), attempt: "0".repeat(64) }));
  const old = intent(); delete old.attempt;
  await dec("d11-no-extensions", "valid", "A decision receipt without attempt or code: what every one was before.",
    decisionDoc({ outcome: "DENY", policyVersion: "rules-v1", reason: "amount 10000 above limit 5000" }, old));
  return { payer: PAYER, vectors: v };
}

export const VECTORS_DIR = new URL("../../vectors/receipts/", import.meta.url);

if (import.meta.url === `file://${process.argv[1]}`) {
  const { vectors } = await buildVectors();
  mkdirSync(VECTORS_DIR, { recursive: true });
  for (const f of readdirSync(VECTORS_DIR)) if (f.endsWith(".json")) rmSync(new URL(f, VECTORS_DIR));
  for (const vec of vectors) writeFileSync(new URL(`${vec.id}.json`, VECTORS_DIR), JSON.stringify(vec, null, 2) + "\n");
  console.log(`wrote ${vectors.length} vectors to ${VECTORS_DIR.pathname}`);
}
