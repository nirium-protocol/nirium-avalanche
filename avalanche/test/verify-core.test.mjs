// Unit tests for verify-evm-core.mjs, the one verifier the CLI, verifyReceipt() and the browser
// share. No network: the full check runs against recorded public Fuji RPC answers for one of the
// team's self-test receipts (fixtures/fuji-sdk-selftest-rpc.json).
//
// node:crypto appears here only as the reference the code used before it moved to viem's sha256,
// so each hash test checks that the two agree.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { verifyMessage } from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { canonicalize, contentSha256, sha256Hex, verifyBinding, verifyBindingDocument, decisionCodeProblem, sellerReceiptPayload, jsonAmbiguity, chainOf, STATEMENT_PREFIX } from "../verify-evm-core.mjs";
import { computeContextHash } from "../policy/evm-policy.mjs";

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const receipts = ["2026-11-26", "2026-11-27"].flatMap((d) =>
  readdirSync(new URL(`../../evidence/${d}/`, import.meta.url)).filter((f) => f.endsWith("-binding.json"))
    .map((f) => ({ name: `${d}/${f}`, doc: read(`../../evidence/${d}/${f}`) })));
const recorded = read("../fixtures/fuji-sdk-selftest-rpc.json");
const selftest = read("../../evidence/2026-11-26/fuji-sdk-binding.json");

const nodeSha = (s) => createHash("sha256").update(s, "utf8").digest("hex");
const clone = (d) => JSON.parse(JSON.stringify(d));
const failing = (res) => res.checks.filter((c) => !c.ok).map((c) => c.name).sort();

// A fetch that answers eth_chainId and eth_getTransactionReceipt from the recording.
async function withRecordedRpc(fn) {
  const real = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    const answer = ({ id, method, params }) => {
      if (method === "eth_chainId") return { jsonrpc: "2.0", id, result: recorded.chainId };
      if (method === "eth_getTransactionReceipt") {
        return { jsonrpc: "2.0", id, result: params[0].toLowerCase() === recorded.txReceipt.transactionHash.toLowerCase() ? recorded.txReceipt : null };
      }
      throw new Error(`unexpected RPC method ${method}`);
    };
    const out = Array.isArray(body) ? body.map(answer) : answer(body);
    return new Response(JSON.stringify(out), { headers: { "content-type": "application/json" } });
  };
  try { return await fn(); } finally { globalThis.fetch = real; }
}

test("record hash matches every evidence receipt and fixture, and matches node:crypto", () => {
  const fixtures = readdirSync(new URL("../fixtures/", import.meta.url)).filter((f) => f.startsWith("june-"))
    .map((f) => ({ name: f, doc: read(`../fixtures/${f}`) }));
  assert.ok(receipts.length >= 7, `expected the evidence receipts, found ${receipts.length}`);
  for (const { name, doc } of receipts) assert.equal(contentSha256(doc.record), doc.content_sha256, name);
  for (const { name, doc } of [...receipts, ...fixtures]) {
    assert.equal(contentSha256(doc.record), nodeSha(canonicalize(doc.record)), name);
  }
});

test("sha256Hex agrees with node:crypto, including non-ASCII text", () => {
  for (const s of ["", "a", "pago de prueba ñandú", "日本語", "emoji 🧾", " ", JSON.stringify(selftest.record)]) {
    assert.equal(sha256Hex(s), nodeSha(s), JSON.stringify(s));
  }
});

test("the policy contextHash is unchanged (same value node:crypto gave)", () => {
  const cases = [["https://seller.example/paid", "GET", "0x" + "ab".repeat(32)], ["http://localhost:4021/x?y=1", "POST", "0x" + "00".repeat(32)]];
  for (const [url, method, payloadHash] of cases) {
    assert.equal(computeContextHash(url, method, payloadHash), nodeSha(JSON.stringify({ v: 1, url, method, payloadHash })));
  }
});

test("payer signatures on every evidence receipt verify", async () => {
  for (const { name, doc } of receipts) {
    const a = doc.agent;
    assert.equal(a.statement, STATEMENT_PREFIX + doc.content_sha256, name);
    assert.equal(await verifyMessage({ address: a.key, message: a.statement, signature: a.signature }), true, name);
  }
});

test("full check offline: the team's Fuji self-test receipt is VALID", async () => {
  const res = await withRecordedRpc(() => verifyBinding(clone(selftest)));
  assert.deepEqual(failing(res), []);
  assert.equal(res.ok, true);
  assert.equal(res.checks.length, 18);
});

test("full check offline: each altered field fails for its own reason", async () => {
  const STATEMENT = "agent.statement == nirium-audit-v1:<content_sha256>";
  const HASH = "content_sha256 == sha256(canonical(record))";
  const rehash = (d) => { d.content_sha256 = contentSha256(d.record); return d; };
  const AUTH = "AuthorizationUsed(payment.from, x402.nonce) in same tx";
  const other = privateKeyToAccount(generatePrivateKey()).address;
  const cases = [
    ["amount +1, hash not updated", (d) => { d.record.payment.amount = "10001"; }, [HASH, "Transfer.value == payment.amount"]],
    ["amount +1, hash updated", (d) => { d.record.payment.amount = "10001"; rehash(d); }, [STATEMENT, "Transfer.value == payment.amount"]],
    ["destination changed, hash updated", (d) => { d.record.payment.to = other; rehash(d); }, [STATEMENT, "Transfer.to == payment.to"]],
    ["purpose edited, hash not updated", (d) => { d.record.purpose.note = "something else"; }, [HASH]],
    ["purpose edited, hash updated", (d) => { d.record.purpose.ref = "order-99"; rehash(d); }, [STATEMENT]],
    ["nonce changed, hash updated", (d) => { d.record.payment.x402.nonce = "0x" + "11".repeat(32); rehash(d); }, [STATEMENT, AUTH]],
    ["log index moved, hash updated", (d) => { d.record.payment.locator.index = 0; rehash(d); }, [STATEMENT, "log 0 is Transfer"]],
    ["signature altered", (d) => { const s = d.agent.signature; d.agent.signature = s.slice(0, 10) + (s[10] === "a" ? "b" : "a") + s.slice(11); },
      ["EIP-191 signature by agent.key over agent.statement"]],
  ];
  for (const [name, mutate, expected] of cases) {
    const d = clone(selftest);
    mutate(d);
    const res = await withRecordedRpc(() => verifyBinding(d));
    assert.equal(res.ok, false, name);
    assert.deepEqual(failing(res), [...expected].sort(), name);
  }
});

test("values are read exactly as the format writes them, even when the payer signed another form", async () => {
  const payer = privateKeyToAccount(generatePrivateKey());
  const signed = async (mutate) => {
    const d = clone(selftest), p = d.record.payment;
    p.from = payer.address; mutate(p);
    d.content_sha256 = contentSha256(d.record);
    const statement = STATEMENT_PREFIX + d.content_sha256;
    d.agent = { alg: d.agent.alg, key: payer.address, signature: await payer.signMessage({ message: statement }), statement };
    d.network = p.network;
    return d;
  };
  const { amount, to, tx, locator, x402 } = selftest.record.payment;
  const asked = await verifyBindingDocument(await signed(() => {}));
  assert.deepEqual(failing(asked), []);
  const cases = [
    ...[`${amount} `, ` ${amount}`, `${amount}\n`, `0${amount}`, "0x" + Number(amount).toString(16), Number(amount), [amount], true, "1e4", "-1", "+1"].map((v) => ["amount", (p) => { p.amount = v; }]),
    ...[String(locator.index), [locator.index], true, null, -1, 1.5, 2 ** 53].map((v) => ["index", (p) => { p.locator.index = v; }]),
    ...[to.slice(2), `${to} `, [to], { a: 1 }].map((v) => ["to", (p) => { p.to = v; }]),
    ...[tx.slice(0, -2), tx.replace("0x", "0X"), [tx]].map((v) => ["tx", (p) => { p.tx = v; }]),
    ...[x402.nonce.replace("0x", "0X"), [x402.nonce], 7].map((v) => ["nonce", (p) => { p.x402.nonce = v; }]),
    ...[["https://seller.example"], 7].map((v) => ["resource", (p) => { p.x402.resource = v; }]),
    ...["constructor", "__proto__", "toString", [selftest.network]].map((v) => ["unsupported network", (p) => { p.network = v; }]),
  ];
  for (const [what, mutate] of cases) {
    const d = await signed(mutate), name = `${what} ${JSON.stringify(d.record.payment)}`;
    const offline = await verifyBindingDocument(d);
    assert.deepEqual(failing(offline), ["document is well-formed"], name);
    assert.match(offline.checks[0].detail, new RegExp(what), name);
    await assert.rejects(withRecordedRpc(() => verifyBinding(d)), new RegExp(what), name);
  }
  for (const n of ["constructor", "__proto__", [selftest.network]]) assert.throws(() => chainOf(n), /unsupported network/);
});

test("a decision code is one of the list, not any name an object has", () => {
  for (const code of ["constructor", "__proto__", "toString", "hasOwnProperty", ["OTHER"], null, 1, ""]) assert.match(decisionCodeProblem("DENY", code), /unknown decision\.code/, JSON.stringify(code));
  assert.equal(decisionCodeProblem("DENY", "OTHER"), null);
});

test("a JSON text that can be read in two ways is named; every receipt we publish says one thing", () => {
  for (const t of ['{"a":1,"a":2}', '{"a":1,"\\u0061":2}', '{"x":[{"a":1,"b":2,"a":3}]}', '{"__proto__":1,"__proto__":2}', '{ "a" : 1 , "a" : 2 }']) { JSON.parse(t); assert.match(String(jsonAmbiguity(t)), /appears twice/, t); }
  for (const t of ['{"n":1e400}', '{"n":[-1e999]}']) { JSON.parse(t); assert.match(String(jsonAmbiguity(t)), /too big/, t); }
  for (const t of ['{"a":1,"b":{"a":1}}', '[{"a":1},{"a":1}]', '{"a":"\\"a\\":1,\\"a\\":2"}', '{"a":{},"b":[],"c":"}{,"}', '{"m":1e3,"k":-0,"b":1e21}', '"x"', "null", JSON.stringify({ t: "x".repeat(2e5) + '\\"' })]) { JSON.parse(t); assert.equal(jsonAmbiguity(t), null, t.slice(0, 60)); }
  const evidence = new URL("../../evidence/", import.meta.url);
  const files = readdirSync(evidence, { recursive: true }).map(String).filter((f) => f.endsWith(".json"));
  assert.ok(files.length > 20, `${files.length} files`);
  for (const f of files) assert.equal(jsonAmbiguity(readFileSync(new URL(f.replaceAll("\\", "/"), evidence), "utf8")), null, f);
  const jws = (payload) => ({ format: "jws", signature: `e30.${Buffer.from(payload).toString("base64url")}.AA` });
  assert.deepEqual(sellerReceiptPayload(jws('{"payer":"a"}')), { payer: "a" });
  assert.match(sellerReceiptPayload(jws('{"payer":"a","payer":"b"}')).message, /appears twice/);
});

test("an RPC that does not answer leaves a check unchecked; a check that really failed is still a failure", async () => {
  const real = globalThis.fetch;
  // The network is answered; the transaction is not.
  const without = (fail) => async (_url, init) => {
    const { id, method } = JSON.parse(init.body);
    return method === "eth_chainId" ? new Response(JSON.stringify({ jsonrpc: "2.0", id, result: recorded.chainId }), { headers: { "content-type": "application/json" } }) : fail(id);
  };
  const error = (code, message) => (id) => new Response(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }), { headers: { "content-type": "application/json" } });
  const forged = clone(selftest); forged.record.payment.to = forged.record.payment.from;
  try {
    for (const fail of [() => new Response("busy", { status: 503 }), error(-32000, "header not found"), error(-32603, "missing trie node 12 (path )")]) {
      globalThis.fetch = without(fail);
      const failed = (await verifyBinding(clone(selftest))).checks.filter((c) => !c.ok);
      assert.deepEqual(failed.map((c) => [c.name, c.unchecked]), [["tx receipt found", true]]);
      const bad = (await verifyBinding(forged)).checks.filter((c) => !c.ok && !c.unchecked);
      assert.deepEqual(bad.map((c) => c.name), ["content_sha256 == sha256(canonical(record))"]);
    }
  } finally { globalThis.fetch = real; }
  // "There is no such transaction" is an answer.
  const gone = clone(selftest); gone.record.payment.tx = "0x" + "ab".repeat(32);
  const found = (await withRecordedRpc(() => verifyBinding(gone))).checks.find((c) => c.name === "tx receipt found");
  assert.deepEqual([found.ok, "unchecked" in found], [false, false]);
});

test("browser-safe: the verifier, receipt and policy modules use nothing Node-only, and load with browser exports", () => {
  const files = ["../verify-evm-core.mjs", "../sdk/receipt.mjs", "../sdk/networks.mjs", "../policy/evm-policy.mjs", "../policy/rules-policy.mjs"];
  for (const f of files) {
    // Comments may name what the file avoids, so only code is searched.
    const src = readFileSync(new URL(f, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    assert.doesNotMatch(src, /from\s+["']node:|import\(["']node:|require\(|\bBuffer\b|\bprocess\./, f);
  }
  const urls = files.map((f) => new URL(f, import.meta.url).href);
  const script = `
    for (const u of ${JSON.stringify(urls)}) await import(u);
    const m = await import(${JSON.stringify(urls[0])});
    const doc = ${JSON.stringify(selftest)};
    if (m.contentSha256(doc.record) !== doc.content_sha256) throw new Error("hash");
    console.log("ok");`;
  const r = spawnSync(process.execPath, ["--conditions=browser", "--input-type=module", "-e", script], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "ok");
});
