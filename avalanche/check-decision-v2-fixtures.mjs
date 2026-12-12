// Checks the facts the nirium-decision-v2 fixtures rest on: canonical bytes and hashes, every
// signature, the payment authorization, anchors, freshness blocks and snapshot fingerprints, each
// against the expected result that depends on it. It also runs this repo's released v1 decision
// verifier (sdk/decision.mjs) on every decision document: all must be rejected.
//
// This is not a v2 verifier. It does not compute the expected results; it shows that the inputs
// really are what each expectation assumes.
import { readFileSync } from "node:fs";
import { hashTypedData, verifyMessage, verifyTypedData } from "viem";
import { canonicalize, sha256Hex } from "./verify-evm-core.mjs";
import { verifyDecision } from "./sdk/decision.mjs";

const DIR = "fixtures/decision-v2";
const sha = (v) => sha256Hex(canonicalize(v));
const index = JSON.parse(readFileSync(`${DIR}/index.json`, "utf8"));
let total = 0, bad = 0;
const fail = (id, msg) => { bad++; console.log(`  FAIL ${id}: ${msg}`); };
const expectSig = async (id, label, block, contentSha, prefix, expectValid) => {
  if (expectValid === null) return;
  const stmtOk = block?.statement === `${prefix}${contentSha}`;
  let sigOk = false;
  try { sigOk = stmtOk && await verifyMessage({ address: block.key, message: block.statement, signature: block.signature }); } catch { sigOk = false; }
  if (sigOk !== expectValid) fail(id, `${label} signature ${sigOk ? "verifies" : "does not verify"}, expected ${expectValid ? "valid" : "invalid"}`);
};
const want = (e) => (e.status === "verified" ? true : e.status === "failed" ? false : null);

for (const { id, file } of index) {
  total++;
  const c = JSON.parse(readFileSync(`${DIR}/${file}`, "utf8"));
  const { inputs: i, expected: e } = c;
  const d = i.decision;

  // 1. canonical bytes and hashes recompute exactly.
  for (const [name, b] of Object.entries(c.bytes)) {
    const [doc, part] = name.split(".");
    const v = part === "record" ? i[doc].record : part === "document" ? i[doc] : i[name];
    if (canonicalize(v) !== b.canonical) fail(id, `${name}: canonical bytes differ`);
    if (sha256Hex(b.canonical) !== b.sha256) fail(id, `${name}: sha256 differs`);
  }

  // 2. decision document: hash vs record, engine and payer signatures.
  if (d.record && e.record_binding.status === "verified" && sha(d.record) !== d.content_sha256) fail(id, "record hash does not match content_sha256");
  if (["F1", "F2"].includes(id) && sha(d.record) === d.content_sha256) fail(id, "altered record still matches content_sha256");
  await expectSig(id, "engine", d.engine, d.content_sha256, "nirium-decision-v2:engine:", want(e.engine_signature));
  await expectSig(id, "payer", d.agent, d.content_sha256, "nirium-decision-v2:payer:", want(e.payer_signature));

  // 3. continuation: its own payer signature always verifies (the faults are in what it binds).
  if (i.continuation) {
    const k = i.continuation;
    if (sha(k.record) !== k.content_sha256) fail(id, "continuation hash does not match its record");
    await expectSig(id, "continuation", k.agent, k.content_sha256, "nirium-warn-continuation-v1:payer:", true);
  }

  // 4. verification record: valid in V9/F12, bytes broken in F37.
  if (i.verificationRecord) {
    const v = i.verificationRecord;
    const matches = sha(v.record) === v.content_sha256;
    if (matches !== (id !== "F37")) fail(id, `verification record hash ${matches ? "matches" : "does not match"}`);
    await expectSig(id, "receiver", v.receiver, v.content_sha256, "nirium-verification-v1:receiver:", true);
  }

  // 5. payment authorization hashes to the intent and is signed by the payer.
  if (i.paymentAuthorization && want(e.payment_authorization)) {
    const td = i.paymentAuthorization.typedData;
    const big = { ...td, message: { ...td.message, value: BigInt(td.message.value), validAfter: BigInt(td.message.validAfter), validBefore: BigInt(td.message.validBefore) } };
    if (hashTypedData(big) !== d.record.intent.payloadHash) fail(id, "payloadHash is not the EIP-712 digest of the authorization");
    if (!(await verifyTypedData({ address: d.record.intent.from, ...big, signature: i.paymentAuthorization.signature }))) fail(id, "authorization not signed by the payer");
  }

  // 6. anchors and freshness blocks exist exactly when the expectation says so.
  const anchored = i.chain.anchors.some((a) => a.covers === sha(d));
  if (anchored !== (e.receipt_exists_by.status === "verified")) fail(id, `anchor of document_sha256 ${anchored ? "present" : "absent"} vs expected ${e.receipt_exists_by.status}`);
  const fb = d.record?.freshness?.blockHash;
  const known = fb && i.chain.blocks.some((b) => b.hash === fb);
  if (Boolean(known) !== (e.receipt_formed_after.status === "verified")) fail(id, `freshness block ${known ? "known" : "absent"} vs expected ${e.receipt_formed_after.status}`);

  // 7. snapshot fingerprints named in the expectations are the snapshots given.
  for (const k of ["engine_trust_now", "engine_trust_at_signing"]) {
    if (e[k].snapshot && e[k].snapshot !== `sha256:${sha(i.trustSnapshot)}`) fail(id, `${k}.snapshot is not the given snapshot`);
  }

  // 9. the dependency rules in "Results": a result whose inputs failed reads not_checked.
  const order = ["envelope", "record_binding", "network", "engine_signature", "engine_outcome",
    "engine_trust_now", "engine_trust_at_signing", "historical_acceptance", "payer_signature",
    "payer_approved_after_warn", "warn_before_continuation", "payment_authorization", "facilitator_claim",
    "submission_observed", "transfer_confirmed", "transfer_time", "receipt_exists_by", "receipt_formed_after",
    "decision_before_transfer", "validity_window"];
  const st = (k) => e[k]?.status;
  const mustNC = (keys, why) => { for (const k of keys) if (k in e && st(k) !== "not_checked") fail(id, `${k} is ${st(k)}, but ${why} requires not_checked`); };
  if (st("envelope") === "failed") mustNC(order.filter((k) => k !== "envelope"), "envelope failed");
  if (st("record_binding") === "failed") mustNC(order.slice(order.indexOf("record_binding") + 1), "record_binding failed");
  if (st("engine_signature") === "failed") mustNC(["engine_outcome", "engine_trust_now", "engine_trust_at_signing", "historical_acceptance"], "engine_signature failed");
  if (["failed", "unavailable"].includes(st("payer_approved_after_warn"))) mustNC(["warn_before_continuation"], `payer_approved_after_warn ${st("payer_approved_after_warn")}`);

  // 10. not_checked only where a dependency rule asks for it. An unavailable input (hash-only
  // record_binding, a snapshot that cannot be fetched) never turns a later result into not_checked.
  const needNC = new Set();
  if (st("envelope") === "failed") order.filter((k) => k !== "envelope").forEach((k) => needNC.add(k));
  if (st("record_binding") === "failed") order.slice(order.indexOf("record_binding") + 1).forEach((k) => needNC.add(k));
  if (st("engine_signature") === "failed") ["engine_outcome", "engine_trust_now", "engine_trust_at_signing", "historical_acceptance"].forEach((k) => needNC.add(k));
  if (["failed", "unavailable"].includes(st("payer_approved_after_warn"))) needNC.add("warn_before_continuation");
  for (const k of order) if (st(k) === "not_checked" && !needNC.has(k)) fail(id, `${k} is not_checked, but no dependency rule requires it`);

  // 11. no payment presented: the payment results and validity_window are not_applicable,
  // whatever the outcome (a refusal, a WARN with no continuation, a hash-only document).
  const paymentResults = ["payment_authorization", "facilitator_claim", "submission_observed", "transfer_confirmed",
    "transfer_time", "decision_before_transfer", "validity_window"];
  if (!i.paymentAuthorization && !i.facilitatorResponse) {
    for (const k of paymentResults) if (!needNC.has(k) && st(k) !== "not_applicable") fail(id, `${k} is ${st(k)}, but no payment was presented`);
  }

  // 8. this repo's released v1 verifier rejects every v2 (or downgraded) decision document.
  const v1 = await verifyDecision(d);
  if (v1.ok) fail(id, "v1 verifier accepted the document");
  if (id === "F22") {
    const sig = v1.checks.find((x) => x.name.startsWith("EIP-191 signature"));
    if (!sig || sig.ok) fail(id, "downgrade did not fail on the v1 signature check");
  }
}
console.log(`${total - (bad ? 1 : 0) * 0} cases checked, ${bad} problem(s)`);
process.exit(bad ? 1 : 0);
