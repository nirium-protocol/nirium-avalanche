// Compare page logic, no network: what is accepted in each field and the name of each result.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readInputs, rowState, runCompare, verdictOf, shown, toneOf, type Parsed, type Problem } from "./compare.ts";
import { COMPARE_EXAMPLES } from "./compare-examples.ts";
import { COMPARE_TEXT } from "./compare-text.ts";

const [same, refused] = COMPARE_EXAMPLES.map((e) => e.input);
const kind = (v: Parameters<typeof readInputs>[0]) => (readInputs(v) as { problem: Problem }).problem?.kind;

test("the examples are read, and each field refuses what does not belong in it", () => {
  for (const e of COMPARE_EXAMPLES) assert.ok("decision" in readInputs(e.input), e.key);
  assert.equal(kind({ ...same, decision: same.payment }), "not-a-decision");
  assert.equal(kind({ ...same, decision: "" }), "not-a-decision");
  assert.equal(kind({ ...same, payment: same.decision }), "not-a-payment");
  assert.equal(kind({ ...refused, seal: "0x12" }), "bad-seal");
  const twice = (text: string) => text.replace('"amount":', '"amount":"1","amount":');
  assert.equal(kind({ ...same, decision: twice(same.decision) }), "ambiguous");
  assert.equal(kind({ ...same, payment: twice(same.payment) }), "ambiguous");
  const { record, ...hashOnly } = JSON.parse(refused.decision);
  assert.equal(kind({ ...refused, decision: JSON.stringify(hashOnly) }), "hash-only");
  assert.equal(kind({ ...refused, decision: JSON.stringify({ ...hashOnly, record, network: "eip155:1" }) }), "unknown-network");
});

test("every result has one name, and a receipt that fails its own checks is never 'nothing differs'", () => {
  const ok = { ok: true, checks: [] }, bad = { ok: false, checks: [] };
  const x = (o: object) => ({ ok: true, outcome: "ALLOWED", permitted: true, related: true, unrelated: [], rows: [], differences: [], paidDespiteRefusal: false, nonce: null, decision: ok, payment: ok, ...o }) as never;
  assert.equal(verdictOf(x({})), "same");
  assert.equal(verdictOf(x({ payment: bad })), "unverified");
  assert.equal(verdictOf(x({ decision: bad })), "unverified");
  assert.equal(verdictOf(x({ differences: ["amount"] })), "differs");
  assert.equal(verdictOf(x({ related: false, unrelated: ["nonce"] })), "unrelated");
  assert.equal(verdictOf(x({ permitted: false, paidDespiteRefusal: true })), "refusal-paid");
  assert.equal(verdictOf(x({ related: null, payment: null, permitted: false, nonce: { used: false, block: 1 } })), "refusal-unpaid");
  assert.equal(verdictOf(x({ related: null, payment: null, permitted: false, nonce: { used: true, block: 1 } })), "nonce-used");
  assert.equal(verdictOf(x({ related: null, payment: null, nonce: { used: false, block: 1 } })), "no-payment");
  // No nonce was read: that is never "refused, and not paid".
  assert.equal(verdictOf(x({ related: null, payment: null, permitted: false, nonce: null })), "not-checked");
  assert.equal(verdictOf(x({ related: null, payment: null, nonce: null })), "not-checked");
});

test("a result has the good colour only when all that was given checks out", () => {
  for (const v of ["same", "refusal-unpaid", "no-payment"] as const) assert.deepEqual([toneOf(v, null), toneOf(v, { ok: true }), toneOf(v, { ok: false })], ["valid", "valid", "incomplete"], v);
  for (const v of ["differs", "refusal-paid", "unverified"] as const) assert.equal(toneOf(v, { ok: true }), "invalid", v);
  for (const v of ["nonce-used", "unrelated", "not-checked"] as const) assert.equal(toneOf(v, null), "incomplete", v);
  const row = (o: object) => rowState({ field: "resource", authorized: "https://a", receipt: "https://a", onChain: null, same: true, ...o });
  assert.deepEqual([row({}), row({ receipt: null }), row({ same: false })], ["same", "unchecked", "differs"]);
});

test("a payment the RPC could not read is reported as that, not as a receipt that does not check out", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const { id, method } = JSON.parse(String(init.body));
    return method === "eth_chainId" ? new Response(JSON.stringify({ jsonrpc: "2.0", id, result: "0xa869" }), { headers: { "content-type": "application/json" } }) : new Response("slow down", { status: 429 });
  }) as typeof fetch;
  try { assert.deepEqual(await runCompare(readInputs(same) as Parsed), { problem: { kind: "rpc", failure: "rate-limited" } }); } finally { globalThis.fetch = real; }
});

test("both languages name every result; amounts read in USDC", () => {
  assert.deepEqual(Object.keys(COMPARE_TEXT.en.verdict), Object.keys(COMPARE_TEXT.es.verdict));
  assert.equal(shown("amount", "10000"), "0.01 USDC");
  assert.equal(shown("payTo", "0xabc"), "0xabc");
  // A value of another type is shown as text, never handed to the page as an object.
  assert.equal(shown("payTo", { a: 1 }), '{"a":1}');
  assert.equal(shown("amount", ["10000"]), '["10000"]');
});
