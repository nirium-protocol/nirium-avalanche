// Builds the nirium-decision-v2 conformance fixtures (docs/decision-receipt-v2.md) into
// fixtures/decision-v2/. Spec-derived: the expected results come from the spec, not from a
// verifier. check-decision-v2-fixtures.mjs checks the bytes, hashes and signatures behind them.
//
// Keys are derived from public seed strings, so anyone can rebuild the same bytes. They are test
// keys: never fund them. Chain data (blocks, anchors, transfers) is synthetic and lives inside each
// case, so the fixtures run offline. EVM family only (eip191-secp256k1); ed25519 sets belong in the
// Solana and Stellar repos.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { getAddress, hashTypedData, keccak256, stringToHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { canonicalize, sha256Hex } from "./verify-evm-core.mjs";
import { NETWORKS, USDC_DECIMALS, USDC_EXTRA } from "./sdk/networks.mjs";

const OUT = "fixtures/decision-v2";
const V2 = "nirium-decision-v2";
const CONT = "nirium-warn-continuation-v1";
const VREC = "nirium-verification-v1";
const TRUST = "nirium-engine-trust-v1";
const N = "eip155:43113";
const N2 = "eip155:43114";
const ALG = "eip191-secp256k1";

const seedKey = (label) => privateKeyToAccount(keccak256(stringToHex(`nirium-decision-v2 fixture key: ${label}`)));
const K = {
  payer: seedKey("payer"), payer2: seedKey("foreign payer"), engine: seedKey("engine"),
  engine2: seedKey("other engine"), receiver: seedKey("receiver"), recipient: seedKey("recipient"),
};
const USDC = getAddress(NETWORKS[N].usdc);
const h = (label) => keccak256(stringToHex(label));
const sha = (v) => sha256Hex(canonicalize(v));
const clone = (o) => JSON.parse(JSON.stringify(o));

// ---- synthetic time line (all UTC) ----
const T = {
  validFrom: "2026-11-01T00:00:00Z", pastNotBefore: "2026-11-01T09:00:00Z", pastNotAfter: "2026-11-01T09:10:00Z",
  notBefore: "2026-12-01T09:59:00Z", fresh: "2026-12-01T10:00:00Z", revokedBetween: "2026-12-01T10:01:00Z",
  anchorBefore: "2026-12-01T10:02:00Z", decidedAt: "2026-12-01T10:03:00Z", validFromLate: "2026-12-01T10:03:00Z",
  earlyNotAfter: "2026-12-01T10:03:30Z", transfer: "2026-12-01T10:04:00Z", freshAfter: "2026-12-01T10:05:00Z",
  notAfter: "2026-12-01T10:10:00Z", checkedAt: "2026-12-01T10:20:00Z", vrecAnchor: "2026-12-01T10:25:00Z",
  anchorAfter: "2026-12-01T10:30:00Z", revokedLater: "2026-12-05T00:00:00Z", now: "2026-12-20T00:00:00Z",
};
const BLOCKS = [
  [1000, T.fresh], [1002, T.anchorBefore], [1004, T.transfer], [1005, T.freshAfter], [1025, T.vrecAnchor], [1030, T.anchorAfter],
].map(([number, timestamp]) => ({ number, hash: h(`synthetic block ${number}`), timestamp }));
const block = (n) => BLOCKS.find((b) => b.number === n);

// ---- RFC 7638 thumbprint of the engine key (EC secp256k1 JWK from the uncompressed public key) ----
const b64url = (buf) => Buffer.from(buf).toString("base64url");
function thumbprint(account) {
  const pub = Buffer.from(account.publicKey.slice(2), "hex"); // 0x04 || x || y
  const jwk = `{"crv":"secp256k1","kty":"EC","x":"${b64url(pub.subarray(1, 33))}","y":"${b64url(pub.subarray(33, 65))}"}`;
  return b64url(createHash("sha256").update(jwk, "utf8").digest());
}

// ---- payment authorization (EIP-3009 TransferWithAuthorization on USDC Fuji) ----
const TYPES = { TransferWithAuthorization: [
  { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
  { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
] };
function typedData(message) {
  return { domain: { name: USDC_EXTRA.name, version: USDC_EXTRA.version, chainId: 43113, verifyingContract: USDC },
    types: TYPES, primaryType: "TransferWithAuthorization", message };
}
const asBig = (td) => ({ ...td, message: { ...td.message, value: BigInt(td.message.value), validAfter: BigInt(td.message.validAfter), validBefore: BigInt(td.message.validBefore) } });
async function authorization(id, signer = K.payer) {
  const td = typedData({ from: signer.address, to: K.recipient.address, value: "10000", validAfter: "0", validBefore: "1796169600", nonce: h(`fixture nonce ${id}`) });
  return { typedData: td, payloadHash: hashTypedData(asBig(td)), signature: await signer.signTypedData(asBig(td)) };
}

// ---- documents ----
function decisionRecord({ id, outcome, reason, auth, freshness, validity, recordVersion = V2, from = K.payer.address }) {
  const r = {
    version: recordVersion,
    decision: reason ? { outcome, reason } : { outcome },
    engine: { id: "fixture-engine", keyId: "engine-key-1", policyId: "fixture-policy", policyVersion: "fixture-policy-1" },
    validity: validity ?? { notBefore: T.notBefore, notAfter: T.notAfter },
    intent: {
      amount: "10000", asset: USDC, contextHash: sha256Hex(`synthetic context ${id}`), decimals: USDC_DECIMALS,
      from, method: "GET", network: N, nonce: auth.typedData.message.nonce, payloadHash: auth.payloadHash,
      resource: "https://api.example.test/paid", to: K.recipient.address,
    },
    labels: ["fixture"],
    purpose: { ref: `fixture-${id}` },
  };
  if (freshness) r.freshness = { network: N, blockHash: block(freshness).hash };
  return r;
}

async function sigBlock(signer, shownKey, statement, extra = {}) {
  return { alg: ALG, ...extra, key: shownKey, signature: await signer.signMessage({ message: statement }), statement };
}

async function decisionDoc(record, o = {}) {
  const c = sha(record);
  const engine = await sigBlock(o.engineSigner ?? K.engine, o.engineKey ?? K.engine.address,
    `nirium-decision-v2:engine:${c}`, { keyId: o.engineKeyId ?? record.engine.keyId });
  const agent = await sigBlock(o.payerSigner ?? K.payer, o.agentKey ?? K.payer.address, `nirium-decision-v2:payer:${c}`);
  const doc = { version: o.version ?? V2, content_sha256: c };
  if (!o.hashOnly) doc.record = record;
  doc.engine = engine;
  doc.agent = agent;
  doc.network = o.network ?? record.intent.network;
  return Object.assign(doc, o.extra ?? {});
}

async function continuationDoc(warnRecord, o = {}) {
  const record = {
    version: CONT, warnReceipt: o.warnReceipt ?? sha(warnRecord), payer: (o.signer ?? K.payer).address,
    network: o.network ?? warnRecord.intent.network, payloadHash: o.payloadHash ?? warnRecord.intent.payloadHash,
    nonce: warnRecord.intent.nonce, decidedAt: T.decidedAt, note: "fixture continuation",
  };
  const c = sha(record);
  const doc = { version: CONT, content_sha256: c, record,
    agent: await sigBlock(o.signer ?? K.payer, (o.signer ?? K.payer).address, `${CONT}:payer:${c}`), network: record.network };
  if (o.engineSigned) doc.engine = await sigBlock(K.engine, K.engine.address, `${CONT}:engine:${c}`, { keyId: "engine-key-1" });
  return doc;
}

function snapshot(over = {}) {
  const e = { id: "fixture-engine", keyId: "engine-key-1", thumbprint: thumbprint(K.engine), alg: ALG, key: K.engine.address,
    policies: ["fixture-policy"], validFrom: T.validFrom, ...over };
  for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k];
  return { version: TRUST, engines: [e] };
}
const fingerprint = (s) => `sha256:${sha(s)}`;

async function verificationDoc(decision, snap, { corrupt = false } = {}) {
  const record = { version: VREC, decision: sha(decision), trustSnapshot: fingerprint(snap), verifier: "fixture-generator",
    checkedAt: T.checkedAt, results: { engine_signature: { status: "verified" }, engine_trust_at_signing: { status: "verified" } } };
  const c = sha(record);
  const doc = { version: VREC, content_sha256: c, record,
    receiver: await sigBlock(K.receiver, K.receiver.address, `${VREC}:receiver:${c}`) };
  if (corrupt) doc.record = { ...record, checkedAt: "2026-12-01T10:21:00Z" }; // signed bytes no longer match
  return doc;
}

// ---- synthetic chain view ----
function chainView({ anchors = [], transfer = null, txSeen = true } = {}) {
  const v = { synthetic: true, network: N, blocks: BLOCKS, anchors, transactions: [], transfers: [] };
  if (transfer) {
    if (txSeen) v.transactions.push({ hash: transfer.tx, status: "included", block: 1004 });
    if (txSeen) v.transfers.push(transfer);
  }
  return v;
}
const anchorOf = (covers, n) => ({ covers, kind: "ledger", tx: h(`synthetic anchor tx ${covers} ${n}`), block: n, timestamp: block(n).timestamp });
function transferFor(auth) {
  const m = auth.typedData.message;
  return { tx: h(`synthetic transfer ${m.nonce}`), block: 1004, timestamp: T.transfer, logIndex: 0, asset: USDC,
    from: m.from, to: m.to, value: m.value, authorizationNonce: m.nonce };
}

// ---- expected results ----
const KEYS = ["envelope", "record_binding", "network", "engine_signature", "engine_outcome", "engine_trust_now",
  "engine_trust_at_signing", "historical_acceptance", "payer_signature", "payer_approved_after_warn",
  "warn_before_continuation", "payment_authorization", "facilitator_claim", "submission_observed",
  "transfer_confirmed", "transfer_time", "receipt_exists_by", "receipt_formed_after", "decision_before_transfer",
  "validity_window"];
const S = { V: "verified", F: "failed", Q: "unverifiable", U: "unavailable", A: "unanchored", NA: "not_applicable", NC: "not_checked" };
const r = (status, fields = {}) => ({ status, ...fields });

function applyGates(e) {
  const out = { ...e };
  if (out.envelope.status === S.F) { for (const k of KEYS.slice(1)) out[k] = r(S.NC); return out; }
  if (out.record_binding.status === S.F) { for (const k of KEYS.slice(2)) out[k] = r(S.NC); return out; }
  if (out.engine_signature.status === S.F)
    for (const k of ["engine_outcome", "engine_trust_now", "engine_trust_at_signing", "historical_acceptance"]) out[k] = r(S.NC);
  return out;
}

const cases = [];
function add(id, title, inputs, expected, notes, extra = {}) {
  for (const k of KEYS) if (!expected[k]) throw new Error(`${id}: missing expected ${k}`);
  cases.push({ id, title, notes, inputs, expected: applyGates(expected), ...extra });
}

// Common expectation pieces.
const refusal = { payer_approved_after_warn: r(S.NA), warn_before_continuation: r(S.NA), payment_authorization: r(S.NA),
  facilitator_claim: r(S.NA), submission_observed: r(S.NA), transfer_confirmed: r(S.NA), transfer_time: r(S.NA),
  decision_before_transfer: r(S.NA), validity_window: r(S.NA) };

async function main() {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  const S1 = snapshot();
  const fp1 = fingerprint(S1);
  const now = { verificationTime: T.now };
  const signed = (fields = {}) => ({ envelope: r(S.V), record_binding: r(S.V), network: r(S.V, { value: N }), engine_signature: r(S.V),
    payer_signature: r(S.V), engine_trust_now: r(S.V, { snapshot: fp1 }), historical_acceptance: r(S.U), ...fields });
  const paid = (auth, tr) => ({ payment_authorization: r(S.V), facilitator_claim: r(S.V, { txHash: tr.tx }),
    submission_observed: r(S.V, { source: "synthetic node" }), transfer_confirmed: r(S.V), transfer_time: r(S.V, { at: T.transfer }) });
  const facilitator = (tr) => ({ success: true, transaction: tr.tx, network: N });

  // V1: ALLOWED, freshness + anchor before transfer.
  const a1 = await authorization("V1");
  const r1 = decisionRecord({ id: "V1", outcome: "ALLOWED", auth: a1, freshness: 1000 });
  const d1 = await decisionDoc(r1);
  const t1 = transferFor(a1);
  const v1Expected = { ...signed(), engine_outcome: r(S.V, { value: "ALLOWED" }),
    engine_trust_at_signing: r(S.V, { snapshot: fp1, interval: [T.fresh, T.anchorBefore] }),
    payer_approved_after_warn: r(S.NA), warn_before_continuation: r(S.NA), ...paid(a1, t1),
    receipt_exists_by: r(S.V, { at: T.anchorBefore }), receipt_formed_after: r(S.V, { at: T.fresh, block: 1000 }),
    decision_before_transfer: r(S.V), validity_window: r(S.V) };
  add("V1", "ALLOWED, paid, receipt with freshness and anchored before the transfer",
    { decision: d1, paymentAuthorization: a1, facilitatorResponse: facilitator(t1), trustSnapshot: S1,
      chain: chainView({ anchors: [anchorOf(sha(d1), 1002)], transfer: t1 }), ...now }, v1Expected);

  // V2: ALLOWED, paid, no anchor, no freshness.
  const a2 = await authorization("V2");
  const r2 = decisionRecord({ id: "V2", outcome: "ALLOWED", auth: a2 });
  const d2 = await decisionDoc(r2);
  const t2 = transferFor(a2);
  const v2Expected = { ...signed(), engine_outcome: r(S.V, { value: "ALLOWED" }), engine_trust_at_signing: r(S.Q, { snapshot: fp1, interval: [null, null] }),
    payer_approved_after_warn: r(S.NA), warn_before_continuation: r(S.NA), ...paid(a2, t2),
    receipt_exists_by: r(S.A), receipt_formed_after: r(S.U), decision_before_transfer: r(S.Q), validity_window: r(S.V) };
  const v2Inputs = { decision: d2, paymentAuthorization: a2, facilitatorResponse: facilitator(t2), trustSnapshot: S1, chain: chainView({ transfer: t2 }), ...now };
  add("V2", "ALLOWED, paid, no anchor, no freshness", v2Inputs, v2Expected);

  // V3, V4: DENY, WAIT, no anchor.
  const refusalCase = async (id, outcome, reason) => {
    const a = await authorization(id);
    const rec = decisionRecord({ id, outcome, reason, auth: a });
    const d = await decisionDoc(rec);
    const e = { ...signed(), engine_outcome: r(S.V, { value: outcome }), engine_trust_at_signing: r(S.Q, { snapshot: fp1, interval: [null, null] }),
      ...refusal, receipt_exists_by: r(S.A), receipt_formed_after: r(S.U) };
    return { a, rec, d, e, inputs: { decision: d, trustSnapshot: S1, chain: chainView(), ...now } };
  };
  const v3 = await refusalCase("V3", "DENY", "amount 10000 above limit 5000");
  add("V3", "DENY, no anchor", v3.inputs, v3.e);
  const v4 = await refusalCase("V4", "WAIT", "needs human approval");
  add("V4", "WAIT, no anchor", v4.inputs, v4.e);

  // V5: WARN, no continuation shown.
  const v5 = await refusalCase("V5", "WARN", "recipient first seen 2 minutes ago");
  add("V5", "WARN, no continuation shown", v5.inputs, { ...v5.e, payer_approved_after_warn: r(S.U), warn_before_continuation: r(S.NC) },
    "Absence of a continuation is not proof that nothing was paid.");

  // V6: WARN + continuation + payment.
  const a6 = await authorization("V6");
  const r6 = decisionRecord({ id: "V6", outcome: "WARN", reason: "recipient first seen 2 minutes ago", auth: a6 });
  const d6 = await decisionDoc(r6);
  const c6 = await continuationDoc(r6);
  const t6 = transferFor(a6);
  const v6Expected = { ...signed(), engine_outcome: r(S.V, { value: "WARN" }), engine_trust_at_signing: r(S.Q, { snapshot: fp1, interval: [null, null] }),
    payer_approved_after_warn: r(S.V), warn_before_continuation: r(S.Q), ...paid(a6, t6),
    receipt_exists_by: r(S.A), receipt_formed_after: r(S.U), decision_before_transfer: r(S.Q), validity_window: r(S.V) };
  const v6Inputs = { decision: d6, continuation: c6, paymentAuthorization: a6, facilitatorResponse: facilitator(t6), trustSnapshot: S1, chain: chainView({ transfer: t6 }), ...now };
  add("V6", "WARN + payer continuation + payment", v6Inputs, v6Expected,
    "Engine authorized is never produced: engine_outcome is WARN.");

  // V7: hash-only DENY.
  const a7 = await authorization("V7");
  const r7 = decisionRecord({ id: "V7", outcome: "DENY", reason: "amount 10000 above limit 5000", auth: a7 });
  const d7 = await decisionDoc(r7, { hashOnly: true });
  const hashOnlyExpected = (fields = {}) => ({ envelope: r(S.V), record_binding: r(S.U), network: r(S.U), engine_signature: r(S.V),
    engine_outcome: r(S.U), engine_trust_now: r(S.U), engine_trust_at_signing: r(S.U), historical_acceptance: r(S.U),
    payer_signature: r(S.V), ...refusal, receipt_exists_by: r(S.A), receipt_formed_after: r(S.U), ...fields });
  add("V7", "Hash-only DENY", { decision: d7, trustSnapshot: S1, chain: chainView(), ...now }, hashOnlyExpected(),
    "payer_signature means the key shown signed the statement; who that key should be lives in the record.");

  // V8: DENY with freshness, anchored. V9: + receiver-signed anchored verification record.
  const a8 = await authorization("V8");
  const r8 = decisionRecord({ id: "V8", outcome: "DENY", reason: "amount 10000 above limit 5000", auth: a8, freshness: 1000 });
  const d8 = await decisionDoc(r8);
  const v8Expected = { ...signed(), engine_outcome: r(S.V, { value: "DENY" }),
    engine_trust_at_signing: r(S.V, { snapshot: fp1, interval: [T.fresh, T.anchorBefore] }), ...refusal,
    receipt_exists_by: r(S.V, { at: T.anchorBefore }), receipt_formed_after: r(S.V, { at: T.fresh, block: 1000 }) };
  const v8Inputs = { decision: d8, trustSnapshot: S1, chain: chainView({ anchors: [anchorOf(sha(d8), 1002)] }), ...now };
  add("V8", "DENY with freshness, anchored", v8Inputs, v8Expected);
  const vr9 = await verificationDoc(d8, S1);
  add("V9", "V8 plus a receiver-signed, anchored verification record",
    { ...v8Inputs, verificationRecord: vr9, receiverSnapshots: [S1],
      chain: chainView({ anchors: [anchorOf(sha(d8), 1002), anchorOf(sha(vr9), 1025)] }) },
    { ...v8Expected, historical_acceptance: r(S.V, { snapshot: fp1, existsBy: T.vrecAnchor }) });

  // ---- must fail or degrade ----
  const neg = (id, title, inputs, base, over, notes, extra) => add(id, title, inputs, { ...clone(base), ...over }, notes, extra);

  { const rec = clone(v3.rec); rec.intent.amount = "1";
    neg("F1", "Amount altered in record", { ...v3.inputs, decision: { ...v3.d, record: rec } }, v3.e, { record_binding: r(S.F) }); }
  { const rec = clone(v3.rec); rec.decision.outcome = "ALLOWED";
    neg("F2", "Outcome altered", { ...v3.inputs, decision: { ...v3.d, record: rec } }, v3.e, { record_binding: r(S.F) }); }
  { const d = await decisionDoc(v3.rec, { engineSigner: K.engine2 });
    neg("F3", "Engine signature swapped for another engine's", { ...v3.inputs, decision: d }, v3.e, { engine_signature: r(S.F) }); }
  { const d = clone(v3.d); const s = d.agent.signature; d.agent.signature = s.slice(0, 10) + (s[10] === "a" ? "b" : "a") + s.slice(11);
    neg("F4", "Payer signature altered", { ...v3.inputs, decision: d }, v3.e, { payer_signature: r(S.F) }); }
  { const d = await decisionDoc(v3.rec, { engineKeyId: "engine-key-2" });
    neg("F5", "engine.keyId differs from record.engine.keyId", { ...v3.inputs, decision: d }, v3.e, { record_binding: r(S.F) }); }
  { const s = snapshot({ key: K.engine2.address, thumbprint: thumbprint(K.engine2) }); const fp = fingerprint(s);
    neg("F6", "Engine key not in the snapshot", { ...v3.inputs, trustSnapshot: s }, v3.e,
      { engine_trust_now: r(S.F, { snapshot: fp }), engine_trust_at_signing: r(S.F, { snapshot: fp, interval: [null, null] }) }); }
  { const s = snapshot({ policies: ["another-policy"] }); const fp = fingerprint(s);
    neg("F7", "record.engine.policyId outside the key's policies", { ...v3.inputs, trustSnapshot: s }, v3.e,
      { engine_trust_now: r(S.F, { snapshot: fp }), engine_trust_at_signing: r(S.F, { snapshot: fp, interval: [null, null] }) }); }
  { const s = snapshot({ revokedAt: T.revokedLater }); const fp = fingerprint(s);
    neg("F8", "Key revoked after receipt_exists_by, validFrom before receipt_formed_after", { ...v8Inputs, trustSnapshot: s }, v8Expected,
      { engine_trust_now: r(S.F, { snapshot: fp }), engine_trust_at_signing: r(S.V, { snapshot: fp, interval: [T.fresh, T.anchorBefore] }) },
      "Not accepted now, but valid for the whole signing interval."); }
  { const s = snapshot({ revokedAt: T.revokedBetween }); const fp = fingerprint(s);
    neg("F9", "Key revoked between receipt_formed_after and receipt_exists_by", { ...v8Inputs, trustSnapshot: s }, v8Expected,
      { engine_trust_now: r(S.F, { snapshot: fp }), engine_trust_at_signing: r(S.Q, { snapshot: fp, interval: [T.fresh, T.anchorBefore] }) }); }
  { const s = snapshot({ revokedAt: T.revokedLater }); const fp = fingerprint(s);
    neg("F10", "Key revoked, receipt has neither anchor nor freshness", { ...v3.inputs, trustSnapshot: s }, v3.e,
      { engine_trust_now: r(S.F, { snapshot: fp }), engine_trust_at_signing: r(S.Q, { snapshot: fp, interval: [null, null] }) }); }
  neg("F11", "Trust snapshot cannot be fetched", { ...v3.inputs, trustSnapshot: null }, v3.e,
    { engine_trust_now: r(S.U), engine_trust_at_signing: r(S.U) });
  { const s2 = snapshot({ revokedAt: T.revokedBetween }); const fp2 = fingerprint(s2);
    neg("F12", "Snapshot replaced later; a receiver-signed anchored record names the old one",
      { ...v8Inputs, verificationRecord: vr9, trustSnapshot: s2, receiverSnapshots: [S1, s2],
        chain: chainView({ anchors: [anchorOf(sha(d8), 1002), anchorOf(sha(vr9), 1025)] }) }, v8Expected,
      { engine_trust_now: r(S.F, { snapshot: fp2 }), engine_trust_at_signing: r(S.Q, { snapshot: fp2, interval: [T.fresh, T.anchorBefore] }),
        historical_acceptance: r(S.V, { snapshot: fp1, existsBy: T.vrecAnchor }) },
      "Under the new snapshot the signing time can no longer be judged; the old acceptance stands for the old snapshot only."); }
  { const a = await authorization("F13");
    const rec = decisionRecord({ id: "F13", outcome: "ALLOWED", auth: a, freshness: 1000, validity: { notBefore: T.notBefore, notAfter: T.earlyNotAfter } });
    const d = await decisionDoc(rec); const t = transferFor(a);
    neg("F13", "Transfer time after notAfter",
      { decision: d, paymentAuthorization: a, facilitatorResponse: facilitator(t), trustSnapshot: S1,
        chain: chainView({ anchors: [anchorOf(sha(d), 1002)], transfer: t }), ...now }, v1Expected, { validity_window: r(S.F) }); }
  { const a = await authorization("F14");
    const rec = decisionRecord({ id: "F14", outcome: "ALLOWED", auth: a, validity: { notBefore: T.notBefore, notAfter: T.notAfter } });
    const d = await decisionDoc(rec); const t = transferFor(a);
    neg("F14", "Late-signed receipt: signed after the transfer with a backdated window, no anchor",
      { decision: d, paymentAuthorization: a, facilitatorResponse: facilitator(t), trustSnapshot: S1, chain: chainView({ transfer: t }), ...now },
      v2Expected, {}, "Indistinguishable from V2 by design: the window proves nothing about signing time."); }
  { const a = await authorization("F15"); const rec = decisionRecord({ id: "F15", outcome: "ALLOWED", auth: a });
    const d = await decisionDoc(rec); const t = transferFor(a);
    neg("F15", "Receipt anchored after the transfer, no freshness",
      { decision: d, paymentAuthorization: a, facilitatorResponse: facilitator(t), trustSnapshot: S1,
        chain: chainView({ anchors: [anchorOf(sha(d), 1030)], transfer: t }), ...now }, v2Expected,
      { receipt_exists_by: r(S.V, { at: T.anchorAfter }), engine_trust_at_signing: r(S.Q, { snapshot: fp1, interval: [null, T.anchorAfter] }) },
      "It may have been signed before the payment and anchored later."); }
  { const a = await authorization("F16"); const rec = decisionRecord({ id: "F16", outcome: "ALLOWED", auth: a });
    const d = await decisionDoc(rec); const t = transferFor(a);
    neg("F16", "Anchor covers content_sha256 only, not document_sha256",
      { decision: d, paymentAuthorization: a, facilitatorResponse: facilitator(t), trustSnapshot: S1,
        chain: chainView({ anchors: [anchorOf(d.content_sha256, 1002)], transfer: t }), ...now }, v2Expected, {}); }
  { const a = await authorization("F17");
    const rec = decisionRecord({ id: "F17", outcome: "DENY", reason: "amount 10000 above limit 5000", auth: a, validity: { notBefore: T.pastNotBefore, notAfter: T.pastNotAfter } });
    const d = await decisionDoc(rec);
    neg("F17", "Backdated DENY, no anchor", { decision: d, trustSnapshot: S1, chain: chainView(), ...now }, v3.e, {},
      "Signatures verify; nothing establishes when it was made."); }
  { const d = await decisionDoc(v3.rec, { network: N2 });
    neg("F18", "Same record presented with another network outside it", { ...v3.inputs, decision: d }, v3.e, { record_binding: r(S.F) }); }
  { const d = { ...d7, network: N2 };
    neg("F19", "Hash-only, network relabeled within the same family", { decision: d, trustSnapshot: S1, chain: chainView(), ...now }, hashOnlyExpected(), {},
      "The relabel cannot be detected without the record, so it is never reported as checked."); }
  { const d = { ...v3.d, pq: { alg: "ml-dsa-65", key: "00", signature: "00" } };
    neg("F20", "Extra pq signature field", { ...v3.inputs, decision: d }, v3.e, { envelope: r(S.F) }); }
  add("F21", "v2 document given unchanged to each released v1 verifier", v3.inputs, clone(v3.e),
    "Under v2 rules it is valid (same as V3). The point is the v1 verifier.", { v1Verifier: { expected: "rejected", reason: "unknown version" } });
  { const d = clone(v3.d); d.version = "nirium-decision-v1"; delete d.engine;
    neg("F22", "Downgrade: version set to nirium-decision-v1, engine block removed, record unchanged", { ...v3.inputs, decision: d }, v3.e,
      { envelope: r(S.F) }, "Must fail cryptographically on v1 verifiers, not be flagged or skipped.",
      { v1Verifier: { expected: "rejected", reason: "payer signed nirium-decision-v2:payer:..., no nirium-audit-v1 statement matches" } }); }
  { const a = await authorization("F23"); const rec = decisionRecord({ id: "F23", outcome: "DENY", reason: "amount 10000 above limit 5000", auth: a, recordVersion: "nirium-decision-v1" });
    const d = await decisionDoc(rec);
    neg("F23", "Outer version differs from record.version", { decision: d, trustSnapshot: S1, chain: chainView(), ...now }, v3.e, { record_binding: r(S.F) }); }
  neg("F24", "Continuation signed by the engine", { ...v6Inputs, continuation: await continuationDoc(r6, { engineSigned: true }) }, v6Expected,
    { payer_approved_after_warn: r(S.F), warn_before_continuation: r(S.NC) });
  { const a = await authorization("F25"); const rec = decisionRecord({ id: "F25", outcome: "DENY", reason: "amount 10000 above limit 5000", auth: a });
    const d = await decisionDoc(rec); const c = await continuationDoc(rec);
    neg("F25", "Continuation pointing to a DENY", { decision: d, continuation: c, trustSnapshot: S1, chain: chainView(), ...now }, v3.e,
      { engine_outcome: r(S.V, { value: "DENY" }), payer_approved_after_warn: r(S.F), warn_before_continuation: r(S.NC) }); }
  neg("F26", "Continuation signed by a different wallet than the WARN payer", { ...v6Inputs, continuation: await continuationDoc(r6, { signer: K.payer2 }) }, v6Expected,
    { payer_approved_after_warn: r(S.F), warn_before_continuation: r(S.NC) });
  neg("F27", "Continuation with a relabeled network", { ...v6Inputs, continuation: await continuationDoc(r6, { network: N2 }) }, v6Expected,
    { payer_approved_after_warn: r(S.F), warn_before_continuation: r(S.NC) });
  neg("F28", "Continuation with a different payloadHash", { ...v6Inputs, continuation: await continuationDoc(r6, { payloadHash: h("other payload") }) }, v6Expected,
    { payer_approved_after_warn: r(S.F), warn_before_continuation: r(S.NC) });
  { const other = decisionRecord({ id: "F29-other", outcome: "WARN", reason: "other warning", auth: a6 });
    neg("F29", "Continuation whose warnReceipt matches no receipt shown", { ...v6Inputs, continuation: await continuationDoc(r6, { warnReceipt: sha(other) }) }, v6Expected,
      { payer_approved_after_warn: r(S.U), warn_before_continuation: r(S.NC) }); }
  { const a = await authorization("F30"); const rec = decisionRecord({ id: "F30", outcome: "ALLOWED", auth: a });
    const d = await decisionDoc(rec); const t = transferFor(a);
    neg("F30", "Facilitator response only, transaction not found on the network",
      { decision: d, paymentAuthorization: a, facilitatorResponse: facilitator(t), trustSnapshot: S1, chain: chainView({ transfer: t, txSeen: false }), ...now },
      v2Expected, { submission_observed: r(S.Q), transfer_confirmed: r(S.U), transfer_time: r(S.U), decision_before_transfer: r(S.Q), validity_window: r(S.U) }); }
  { const a = await authorization("F31"); const rec = decisionRecord({ id: "F31", outcome: "WARN", reason: "recipient first seen 2 minutes ago", auth: a });
    const d = await decisionDoc(rec, { hashOnly: true }); const c = await continuationDoc(rec);
    neg("F31", "Continuation whose WARN receipt was only presented hash-only", { decision: d, continuation: c, trustSnapshot: S1, chain: chainView(), ...now },
      hashOnlyExpected(), { payer_approved_after_warn: r(S.U), warn_before_continuation: r(S.NC) }); }
  { const d = await decisionDoc(r7, { hashOnly: true, engineKeyId: "engine-key-9", payerSigner: K.payer2, agentKey: K.payer2.address });
    neg("F32", "Hash-only document with swapped engine.keyId and a re-signed agent.key", { decision: d, trustSnapshot: S1, chain: chainView(), ...now },
      hashOnlyExpected(), {}, "Both signatures verify for the keys shown; the hash-only document cannot say they are the record's engine key or payer."); }
  { const a = await authorization("F33"); const rec = decisionRecord({ id: "F33", outcome: "ALLOWED", auth: a, freshness: 1005 });
    const d = await decisionDoc(rec); const t = transferFor(a);
    neg("F33", "Late-signed receipt: freshness block later than the transfer",
      { decision: d, paymentAuthorization: a, facilitatorResponse: facilitator(t), trustSnapshot: S1, chain: chainView({ transfer: t }), ...now }, v2Expected,
      { receipt_formed_after: r(S.V, { at: T.freshAfter, block: 1005 }), decision_before_transfer: r(S.F),
        engine_trust_at_signing: r(S.Q, { snapshot: fp1, interval: [T.freshAfter, null] }) }); }
  { const a = await authorization("F34"); const rec = decisionRecord({ id: "F34", outcome: "ALLOWED", auth: a });
    const d = await decisionDoc(rec); const t = transferFor(a);
    neg("F34", "Anchored before the transfer, no freshness",
      { decision: d, paymentAuthorization: a, facilitatorResponse: facilitator(t), trustSnapshot: S1,
        chain: chainView({ anchors: [anchorOf(sha(d), 1002)], transfer: t }), ...now }, v2Expected,
      { receipt_exists_by: r(S.V, { at: T.anchorBefore }), decision_before_transfer: r(S.V),
        engine_trust_at_signing: r(S.Q, { snapshot: fp1, interval: [null, T.anchorBefore] }) },
      "An upper bound alone cannot show signing after validFrom."); }
  { const s = snapshot({ validFrom: T.validFromLate }); const fp = fingerprint(s);
    neg("F35", "receipt_exists_by earlier than the key's validFrom", { decision: d1, paymentAuthorization: a1,
      facilitatorResponse: facilitator(t1), trustSnapshot: s, chain: chainView({ anchors: [anchorOf(sha(d1), 1002)], transfer: t1 }), ...now },
      v1Expected, { engine_trust_now: r(S.V, { snapshot: fp }), engine_trust_at_signing: r(S.F, { snapshot: fp, interval: [T.fresh, T.anchorBefore] }) }); }
  neg("F36", "Continuation and WARN both unanchored", v6Inputs, v6Expected, {},
    "Same inputs as V6, named for the order check: warn_before_continuation is unverifiable and the warnReceipt reference is not used as evidence of order.");
  neg("F37", "Verification record whose signed bytes no longer match its record",
    { ...v8Inputs, verificationRecord: await verificationDoc(d8, S1, { corrupt: true }), receiverSnapshots: [S1],
      chain: chainView({ anchors: [anchorOf(sha(d8), 1002)] }) }, v8Expected, { historical_acceptance: r(S.U) });

  // ---- write ----
  const docsOf = (c) => Object.entries(c.inputs).filter(([, v]) => v && typeof v === "object" && "content_sha256" in v);
  for (const c of cases) {
    c.bytes = {};
    for (const [name, d] of docsOf(c)) {
      if (d.record) c.bytes[`${name}.record`] = { canonical: canonicalize(d.record), sha256: sha(d.record) };
      c.bytes[`${name}.document`] = { canonical: canonicalize(d), sha256: sha(d) };
    }
    if (c.inputs.trustSnapshot) c.bytes["trustSnapshot"] = { canonical: canonicalize(c.inputs.trustSnapshot), sha256: sha(c.inputs.trustSnapshot) };
    writeFileSync(`${OUT}/${c.id}.json`, JSON.stringify({ spec: "docs/decision-receipt-v2.md", status: "spec-derived, not executed conformance", ...c }, null, 2) + "\n");
  }
  const keys = Object.fromEntries(Object.entries(K).map(([k, a]) => [k, { seed: `nirium-decision-v2 fixture key: ${k === "payer2" ? "foreign payer" : k === "engine2" ? "other engine" : k}`, address: a.address }]));
  writeFileSync(`${OUT}/keys.json`, JSON.stringify({ note: "Test keys derived as keccak256(utf8(seed)). Public on purpose. Never fund them.", keys }, null, 2) + "\n");
  writeFileSync(`${OUT}/index.json`, JSON.stringify(cases.map(({ id, title }) => ({ id, title, file: `${id}.json` })), null, 2) + "\n");

  const abbr = { verified: "V", failed: "F", unverifiable: "?", unavailable: "U", unanchored: "A", not_applicable: "-", not_checked: "NC" };
  const cell = (e) => abbr[e.status] + (e.value ? ` ${e.value}` : "");
  const lines = ["# nirium-decision-v2 fixtures: expected statuses", "",
    "Generated by `make-decision-v2-fixtures.mjs`. Spec-derived expectations, not executed conformance.", "",
    "`V` verified, `F` failed, `?` unverifiable, `U` unavailable, `A` unanchored, `-` not_applicable, `NC` not_checked.", "",
    `| # | ${KEYS.join(" | ")} |`, `| --- | ${KEYS.map(() => "---").join(" | ")} |`,
    ...cases.map((c) => `| ${c.id} | ${KEYS.map((k) => cell(c.expected[k])).join(" | ")} |`), ""];
  writeFileSync(`${OUT}/SUMMARY.md`, lines.join("\n"));
  console.log(`wrote ${cases.length} cases to ${OUT}`);
}

await main();
