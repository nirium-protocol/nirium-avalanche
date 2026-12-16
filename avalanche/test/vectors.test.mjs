// Conformance vectors (../../vectors): RFC 8785 canonical form, and receipts with the verdict the
// offline checks must give them (docs/receipt-extensions-v1.md).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { canonicalize, verifyBindingDocument, paymentAttemptOf } from "../verify-evm-core.mjs";
import { verifyDecision } from "../sdk/decision.mjs";
import { buildVectors, VECTORS_DIR } from "./vectors-build.mjs";

const JCS = new URL("../../vectors/jcs/", import.meta.url);

test("RFC 8785: every published vector canonicalizes to the expected bytes", () => {
  const names = readdirSync(new URL("input/", JCS)).filter((f) => f.endsWith(".json"));
  assert.equal(names.length, 6);
  for (const n of names) {
    const input = JSON.parse(readFileSync(new URL(`input/${n}`, JCS), "utf8"));
    const want = readFileSync(new URL(`output/${n}`, JCS));
    assert.deepEqual(Buffer.from(canonicalize(input), "utf8"), want, n);
  }
});

test("canonical form refuses what JCS cannot represent, instead of guessing", () => {
  for (const bad of [NaN, Infinity, -Infinity, [1, undefined], [1, , 2], "\ud800", "a\udfffb", { "\udc00": 1 }, 1n, () => 1, Symbol("x"), new Date(0), new Uint8Array(1)]) {
    assert.throws(() => canonicalize({ v: bad }), TypeError, String(bad?.toString?.() ?? bad));
  }
  // What it keeps: -0 is 0, an undefined property is left out (as JSON.stringify does), a paired surrogate is fine.
  assert.equal(canonicalize({ b: -0, a: undefined, c: "😀" }), '{"b":0,"c":"😀"}');
});

const vectors = readdirSync(VECTORS_DIR).filter((f) => f.endsWith(".json")).sort()
  .map((f) => JSON.parse(readFileSync(new URL(f, VECTORS_DIR), "utf8")));

test("the vector files are exactly what vectors-build.mjs produces", async () => {
  assert.deepEqual(vectors, (await buildVectors()).vectors.sort((a, b) => a.id.localeCompare(b.id)));
});

for (const v of vectors) {
  test(`vector ${v.id}: ${v.expect}`, async () => {
    const r = v.kind === "payment-binding"
      ? await verifyBindingDocument(v.doc, v.inputs ?? {})
      : await verifyDecision(v.doc);
    const failing = r.checks.filter((c) => !c.ok);
    assert.equal(r.ok, v.expect === "valid", `${v.description}\nfailing: ${JSON.stringify(failing)}`);
    if (v.expect === "invalid") assert.ok(failing.length >= 1);
  });
}

test("a decision receipt and the payment receipt of the same attempt carry the same attempt id", () => {
  const byId = Object.fromEntries(vectors.map((v) => [v.id, v]));
  const pay = byId["p02-attempt"].doc.record.payment;
  assert.equal(pay.attempt, paymentAttemptOf(pay));
  assert.equal(byId["d04-allowed-joins-payment"].doc.record.intent.attempt, pay.attempt);
  assert.notEqual(byId["d10-attempt-wrong"].doc.record.intent.attempt, pay.attempt);
});
