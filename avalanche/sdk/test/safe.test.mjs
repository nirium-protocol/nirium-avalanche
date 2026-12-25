// Payments and receipts from a Safe (a contract wallet, ERC-1271). No network: the chain's answers
// for one of the team's self-test payments on Fuji are recorded in fixtures/fuji-safe-selftest-rpc.json.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hashMessage, hashTypedData, recoverTypedDataAddress, size, slice } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { safeSigner, bindReceipt, bindDecision, verifyReceipt, verifyReceiptDocument } from "../index.mjs";
import { contentSha256, STATEMENT_PREFIX } from "../../verify-evm-core.mjs";

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const recorded = read("../../fixtures/fuji-safe-selftest-rpc.json");
const receipt = read("../../../evidence/2026-12-22/fuji-safe-binding.json");
const FUJI = "eip155:43113";
const ERC1271 = "ERC-1271 signature accepted by agent.key at the payment block";
const failing = (res) => res.checks.filter((c) => !c.ok).map((c) => c.name).sort();
const accounts = (n) => Array.from({ length: n }, () => privateKeyToAccount(generatePrivateKey()));

// The recorded chain. eth_call answers only the recorded question (wallet, hash, signature, block);
// any other gets `otherwise`, a revert unless the test says something else. `error`: every eth_call gets it.
async function withChain(fn, { otherwise, error } = {}) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    const answer = ({ id, method, params }) => {
      if (method === "eth_chainId") return { jsonrpc: "2.0", id, result: recorded.chainId };
      if (method === "eth_getTransactionReceipt") return { jsonrpc: "2.0", id, result: recorded.txReceipt };
      if (method === "eth_blockNumber") return { jsonrpc: "2.0", id, result: recorded.txReceipt.blockNumber };
      if (method === "eth_call") {
        const [{ to, data }, block] = params;
        calls.push({ to, data, block });
        const c = recorded.call;
        if (error) return { jsonrpc: "2.0", id, error };
        if (to.toLowerCase() === c.to.toLowerCase() && data === c.data && block === c.block) return { jsonrpc: "2.0", id, result: c.result };
        if (otherwise !== undefined) return { jsonrpc: "2.0", id, result: otherwise };
        return { jsonrpc: "2.0", id, error: { code: 3, message: "execution reverted: GS026" } };
      }
      throw new Error(`unexpected RPC method ${method}`);
    };
    const out = Array.isArray(body) ? body.map(answer) : answer(body);
    return new Response(JSON.stringify(out), { headers: { "content-type": "application/json" } });
  };
  try { return await fn(calls); } finally { globalThis.fetch = real; }
}

test("a receipt signed by a Safe is VALID, asked at the block of the payment", async () => {
  await withChain(async (calls) => {
    const res = await verifyReceipt(receipt);
    assert.deepEqual(failing(res), []);
    assert.equal(res.ok, true);
    // Two questions: this receipt's text, and a text nobody signed, which the wallet must refuse.
    assert.equal(calls.length, 2);
    assert.notEqual(calls[0].data, calls[1].data);
    for (const c of calls) {
      assert.equal(c.block, recorded.txReceipt.blockNumber);
      assert.equal(c.to.toLowerCase(), receipt.record.payment.from.toLowerCase());
    }
  });
});

test("each altered Safe receipt fails for its own reason", async () => {
  const STATEMENT = "agent.statement == nirium-audit-v1:<content_sha256>";
  const rehash = (d) => { d.content_sha256 = contentSha256(d.record); };
  const cases = [
    ["purpose edited", (d) => { d.record.purpose.ref = "order-99"; }, ["content_sha256 == sha256(canonical(record))"]],
    ["purpose edited, hash updated", (d) => { d.record.purpose.ref = "order-99"; rehash(d); }, [STATEMENT]],
    ["purpose edited, hash and statement updated", (d) => { d.record.purpose.ref = "order-99"; rehash(d); d.agent.statement = STATEMENT_PREFIX + d.content_sha256; }, [ERC1271]],
    ["signature altered", (d) => { const s = d.agent.signature; d.agent.signature = s.slice(0, 12) + (s[12] === "a" ? "b" : "a") + s.slice(13); }, [ERC1271]],
    ["another wallet as the signer", (d) => { d.agent.key = accounts(1)[0].address; }, ["agent.key == payment.from (payer signs)", ERC1271]],
    ["presented as an ordinary account", (d) => { d.agent.alg = "eip191-secp256k1"; }, ["EIP-191 signature by agent.key over agent.statement"]],
    ["unknown alg", (d) => { d.agent.alg = "eip1271"; }, ["agent.alg == eip191-secp256k1", "EIP-191 signature by agent.key over agent.statement"]],
  ];
  for (const [name, mutate, expected] of cases) {
    const d = structuredClone(receipt);
    mutate(d);
    assert.deepEqual(failing(await withChain(() => verifyReceipt(d))), [...expected].sort(), name);
  }
});

test("only the ERC-1271 value counts: no code, another value or a plain true are refused", async () => {
  const d = structuredClone(receipt);
  d.agent.signature = "0x" + "11".repeat(130);
  for (const otherwise of ["0x", "0xffffffff" + "0".repeat(56), "0x" + "1".padStart(64, "0"), "0x1626ba7e" + "f".repeat(56)]) {
    assert.deepEqual(failing(await withChain(() => verifyReceipt(d), { otherwise })), [ERC1271], otherwise);
  }
});

test("a contract that accepts any text does not show who wrote this receipt", async () => {
  for (const signature of [receipt.agent.signature, "0x", "0x" + "11".repeat(130)]) {
    const d = structuredClone(receipt);
    d.agent.signature = signature;
    const res = await withChain(() => verifyReceipt(d), { otherwise: "0x1626ba7e" + "0".repeat(56) });
    assert.deepEqual(failing(res), [ERC1271], signature);
    assert.match(res.checks.find((c) => c.name === ERC1271).detail, /accepts this signature for any text/);
  }
});

test("a node that cannot answer for the wallet is not a refusal; the wallet's own revert is, whatever its text says", async () => {
  const check = async (error) => (await withChain(() => verifyReceipt(receipt), { error })).checks.find((c) => c.name === ERC1271);
  for (const error of [{ code: -32000, message: "missing trie node 12 (path )" }, { code: -32005, message: "limit exceeded" }]) {
    const c = await check(error);
    assert.deepEqual([c.ok, c.unchecked], [false, true], error.message);
    assert.match(c.detail, /^NOT checked/);
  }
  const c = await check({ code: 3, message: "execution reverted: HTTP request failed. Status: 429" });
  assert.deepEqual([c.ok, "unchecked" in c], [false, false]);
});

test("offline, a contract wallet's signature is reported as NOT checked and does not pass", async () => {
  const res = await verifyReceiptDocument(receipt);
  assert.deepEqual(failing(res), [ERC1271]);
  assert.match(res.checks.find((c) => c.name === ERC1271).detail, /^NOT checked/);
  assert.equal((await verifyReceiptDocument(receipt, { requireSignature: false })).ok, true);
});

test("safeSigner: the owners sign the Safe's own message, in address order", async () => {
  const [safe, ...owners] = accounts(4);
  const s = safeSigner({ address: safe.address, owners, network: FUJI });
  const typed = { domain: { name: "USD Coin", version: "2", chainId: 43113, verifyingContract: safe.address }, types: { T: [{ name: "a", type: "uint256" }] }, primaryType: "T", message: { a: 1n } };
  for (const [signature, hash] of [[await s.signMessage({ message: "hi" }), hashMessage("hi")], [await s.signTypedData(typed), hashTypedData(typed)]]) {
    assert.equal(size(signature), 65 * 3);
    const found = [];
    for (let i = 0; i < 3; i++) {
      found.push(await recoverTypedDataAddress({
        domain: { chainId: 43113, verifyingContract: safe.address }, types: { SafeMessage: [{ name: "message", type: "bytes" }] },
        primaryType: "SafeMessage", message: { message: hash }, signature: slice(signature, i * 65, (i + 1) * 65),
      }));
    }
    assert.deepEqual(found, owners.map((w) => w.address).sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1)));
  }
  assert.throws(() => safeSigner({ address: safe.address, owners: [], network: FUJI }), /threshold/);
  assert.throws(() => safeSigner({ address: safe.address, owners: [owners[0], owners[0]], network: FUJI }), /same owner twice/);
});

test("bindReceipt refuses signatures the Safe does not accept, instead of writing a receipt nobody can verify", async () => {
  const p = receipt.record.payment;
  const signer = safeSigner({ address: p.from, owners: accounts(2), network: FUJI });
  await withChain(() => assert.rejects(bindReceipt({ tx: p.tx, network: FUJI, ref: "order-1", signer }), /wallet does not accept this signature/));
});

test("bindDecision refuses a contract wallet: that format is checked offline", async () => {
  const signer = safeSigner({ address: receipt.record.payment.from, owners: accounts(2), network: FUJI });
  const usdc = "0x5425890298aed601595a70AB815c96711a31Bc65";
  const r = { outcome: "DENY", decision: { policyVersion: "1", reason: "over limit" }, context: { url: "https://seller.example/paid", method: "GET", contextHash: "ab".repeat(32), requirements: { network: FUJI },
    authorization: { from: signer.address, to: signer.address, amount: "10000", nonce: "0x" + "11".repeat(32), payloadHash: "0x" + "22".repeat(32), verifyingContract: usdc } } };
  await assert.rejects(bindDecision(r, { signer, ref: "order-1" }), /contract wallet/);
});
