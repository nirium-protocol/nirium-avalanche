// The ledger date (seal), the seller's signature and the side-by-side comparison, end to end against
// a local JSON-RPC server that keeps the transactions it receives. No network.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeEventTopics, encodeAbiParameters, parseAbi, parseTransaction, keccak256, numberToHex, getAddress, recoverTransactionAddress, stringToHex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { bindReceipt, bindDecision, sealReceipt, verifySeal, compareReceipts, verifyReceipt, recoverSellerSigner, attemptOf, NETWORKS } from "../index.mjs";
import { contentSha256 } from "../../verify-evm-core.mjs";

const NETWORK = Object.keys(NETWORKS).find((n) => !NETWORKS[n].mainnet);
const MAINNET = Object.keys(NETWORKS).find((n) => NETWORKS[n].mainnet);
const CHAIN_ID = Number(NETWORK.split(":")[1]);
const USDC = getAddress(NETWORKS[NETWORK].usdc);
const ABI = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
]);
const TIME = 1797400000;
const payer = privateKeyToAccount(generatePrivateKey());
const seller = privateKeyToAccount(generatePrivateKey());
const other = privateKeyToAccount(generatePrivateKey());
const PAY_TX = "0x" + "ab".repeat(32);
const NONCE = "0x" + "cd".repeat(32);
const UNUSED = "0x" + "ce".repeat(32);
const RESOURCE = "https://seller.example/v1/report";
const ZERO32 = "0x" + "11".repeat(32);

const sent = new Map(); // hash -> { tx, status }
let nextStatus = "0x1", chainIdHex = numberToHex(CHAIN_ID), calls = 0, server, rpc;
let unanswered = null; // a method this node answers with an error of its own
const receiptOf = (hash, from, to, status, logs = []) => ({
  transactionHash: hash, transactionIndex: "0x0", blockHash: ZERO32, blockNumber: "0x10", from, to, cumulativeGasUsed: "0x1", gasUsed: "0x1",
  effectiveGasPrice: "0x1", contractAddress: null, logsBloom: "0x" + "00".repeat(256), status, type: "0x2", logs,
});
const log = (logIndex, topics, data) => ({ address: USDC, topics, data, logIndex: numberToHex(logIndex), blockNumber: "0x10", blockHash: ZERO32, transactionHash: PAY_TX, transactionIndex: "0x0", removed: false });
const paid = receiptOf(PAY_TX, other.address, USDC, "0x1", [
  log(6, encodeEventTopics({ abi: ABI, eventName: "AuthorizationUsed", args: { authorizer: payer.address, nonce: NONCE } }), "0x"),
  log(7, encodeEventTopics({ abi: ABI, eventName: "Transfer", args: { from: payer.address, to: seller.address } }), encodeAbiParameters([{ type: "uint256" }], [10000n])),
]);

async function answer(method, params) {
  calls++;
  if (method === unanswered) throw new Error("header not found");
  switch (method) {
    case "eth_chainId": return chainIdHex;
    case "eth_blockNumber": return "0x20";
    case "eth_getTransactionCount": return "0x0";
    case "eth_estimateGas": return "0x7530";
    case "eth_gasPrice": case "eth_maxPriorityFeePerGas": return "0x1";
    case "eth_getBlockByNumber": return {
      number: "0x10", hash: ZERO32, parentHash: ZERO32, timestamp: numberToHex(TIME), baseFeePerGas: "0x1", gasLimit: "0x1c9c380", gasUsed: "0x0", transactions: [],
      nonce: "0x0000000000000000", difficulty: "0x0", extraData: "0x", logsBloom: "0x" + "00".repeat(256), miner: USDC, size: "0x1", stateRoot: ZERO32, receiptsRoot: ZERO32, transactionsRoot: ZERO32, sha3Uncles: ZERO32, mixHash: ZERO32, uncles: [],
    };
    case "eth_sendRawTransaction": {
      const raw = params[0], hash = keccak256(raw), t = parseTransaction(raw);
      sent.set(hash, { status: nextStatus, from: await recoverTransactionAddress({ serializedTransaction: raw }), to: t.to, input: t.data ?? "0x", value: t.value ?? 0n });
      return hash;
    }
    case "eth_getTransactionByHash": {
      const s = sent.get(params[0]); if (!s) return null;
      return { hash: params[0], from: s.from, to: s.to, input: s.input, value: numberToHex(s.value), nonce: "0x0", gas: "0x7530", gasPrice: "0x1", maxFeePerGas: "0x1", maxPriorityFeePerGas: "0x1", blockHash: ZERO32, blockNumber: "0x10", transactionIndex: "0x0", type: "0x2", chainId: chainIdHex, v: "0x0", r: "0x1", s: "0x1", accessList: [] };
    }
    case "eth_getTransactionReceipt": {
      if (params[0] === PAY_TX) return paid;
      const s = sent.get(params[0]); return s ? receiptOf(params[0], s.from, s.to, s.status) : null;
    }
    case "eth_call": return "0x" + (params[0].data.toLowerCase().includes(NONCE.slice(2)) ? "1" : "0").padStart(64, "0");
    default: throw new Error(`unexpected ${method}`);
  }
}
before(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", async () => {
      const m = JSON.parse(body);
      const one = async (r) => { try { return { jsonrpc: "2.0", id: r.id, result: await answer(r.method, r.params ?? []) }; } catch (e) { return { jsonrpc: "2.0", id: r.id, error: { code: -32601, message: e.message } }; } };
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(Array.isArray(m) ? await Promise.all(m.map(one)) : await one(m)));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  rpc = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const policyRecord = (outcome, o = {}) => ({
  outcome,
  context: {
    url: o.resource ?? RESOURCE, method: "GET", contextHash: "a".repeat(64), requirements: { network: NETWORK },
    authorization: { verifyingContract: USDC, from: payer.address, to: o.to ?? seller.address, amount: o.amount ?? "10000", nonce: o.nonce ?? NONCE, payloadHash: "b".repeat(64) },
  },
  decision: { policyVersion: "rules-v1", ...(outcome === "DENY" ? { code: "AMOUNT_OVER_LIMIT" } : {}) },
});
const decisionDoc = async (outcome, o = {}) => (await bindDecision(policyRecord(outcome, o), { signer: payer, ref: "order-1", hashOnly: o.hashOnly })).doc;
const paymentDoc = (o = {}) => bindReceipt({ tx: PAY_TX, network: NETWORK, ref: "order-1", resource: RESOURCE, rpcUrl: rpc, signer: payer, ...o });
const failing = (r) => r.checks.filter((c) => !c.ok).map((c) => c.name);

test("sealReceipt dates a refusal: the input is its statement, and verifySeal reads the block's time", async () => {
  const doc = await decisionDoc("DENY", { nonce: UNUSED });
  const seal = await sealReceipt({ doc, account: payer, rpcUrl: rpc });
  const tx = sent.get(seal.tx);
  assert.equal(tx.input, stringToHex(`nirium-audit-v1:${doc.content_sha256}`));
  assert.equal(tx.value, 0n);
  assert.equal(getAddress(tx.to), payer.address, "sent to itself: nobody else is involved");
  assert.equal(seal.timestamp, TIME);
  assert.equal(seal.time, new Date(TIME * 1000).toISOString());
  assert.equal(seal.byPayer, true);
  const v = await verifySeal(doc, { tx: seal.tx, rpc });
  assert.equal(v.ok, true, failing(v).join());
  // A hash-only copy has the same content_sha256, so the same seal dates it.
  const { record, ...hashOnly } = doc;
  assert.equal((await verifySeal(hashOnly, { tx: seal.tx, rpc })).ok, true);
  assert.equal((await verifySeal(hashOnly, { tx: seal.tx, rpc, record })).ok, true);
});

test("a seal fails for another receipt, a changed record, a failed or missing transaction, another network", async () => {
  const doc = await decisionDoc("DENY", { nonce: UNUSED });
  const { tx } = await sealReceipt({ doc, account: payer, rpcUrl: rpc });
  const no = async (d, o, re) => { const v = await verifySeal(d, { rpc, ...o }); assert.equal(v.ok, false); assert.equal(v.seal, null); assert.match(failing(v).join("|"), re); };
  await no(await decisionDoc("WAIT"), { tx }, /statement/);
  await no({ ...doc, content_sha256: "0".repeat(64) }, { tx }, /statement/);
  await no(doc, { tx: PAY_TX.replace("ab", "ac") }, /tx found/);
  await no(doc, { tx: "0x12" }, /32-byte/);
  await no(doc, { tx, network: "eip155:999999" }, /network supported/);
  await no(doc, { tx, network: "constructor" }, /network supported/);
  await no(doc, { tx, network: MAINNET }, /chainId/);
  const changed = structuredClone(doc); changed.record.purpose.ref = "order-2";
  const v = await verifySeal(changed, { tx, rpc });
  assert.equal(v.ok, false); assert.match(failing(v).join(), /canonical/);
  // An RPC that does not answer is an error, not a verdict about the seal.
  await assert.rejects(verifySeal(doc, { tx, rpc: "http://127.0.0.1:1" }));
});

test("sealReceipt: someone else may seal, a reverted tx is reported with its hash, mainnet needs a yes", async () => {
  const doc = await decisionDoc("DENY", { nonce: UNUSED });
  assert.equal((await sealReceipt({ doc, account: other, rpcUrl: rpc })).byPayer, false);
  nextStatus = "0x0";
  try { await assert.rejects(sealReceipt({ doc, account: payer, rpcUrl: rpc }), /tx 0x[0-9a-f]{64} was sent but not confirmed/); } finally { nextStatus = "0x1"; }
  const before = sent.size;
  await assert.rejects(sealReceipt({ doc, account: payer, rpcUrl: rpc, network: MAINNET }), /allowMainnet/);
  await assert.rejects(sealReceipt({ doc, account: payer, rpcUrl: rpc, network: MAINNET, allowMainnet: true }), /does not match/);
  const changed = structuredClone(doc); changed.record.purpose.ref = "x";
  await assert.rejects(sealReceipt({ doc: changed, account: payer, rpcUrl: rpc }), /not the hash/);
  await assert.rejects(sealReceipt({ doc, rpcUrl: rpc }), /viem account/);
  assert.equal(sent.size, before, "none of these sent anything");
});

const sellerPayload = { version: 1, network: NETWORK, resourceUrl: RESOURCE, payer: payer.address, issuedAt: 1797399990, transaction: PAY_TX };
const TYPES = { Receipt: [["version", "uint256"], ["network", "string"], ["resourceUrl", "string"], ["payer", "string"], ["issuedAt", "uint256"], ["transaction", "string"]].map(([name, type]) => ({ name, type })) };
const signSeller = async (account, payload = sellerPayload) => ({
  format: "eip712", payload,
  signature: await account.signTypedData({ domain: { name: "x402 receipt", version: "1", chainId: 1 }, types: TYPES, primaryType: "Receipt", message: { ...payload, version: BigInt(payload.version), issuedAt: BigInt(payload.issuedAt), transaction: payload.transaction ?? "" } }),
});

test("a receipt signed with the official x402 library recovers to its signer", async () => {
  // Made with signReceiptEIP712 of @x402/extensions 2.34.0 and the test key sha256("nirium receipt vectors: payer").
  const { receipt, signer } = OFFICIAL;
  assert.equal(await recoverSellerSigner(receipt), signer);
  assert.notEqual(await recoverSellerSigner({ ...receipt, payload: { ...receipt.payload, issuedAt: receipt.payload.issuedAt + 1 } }), signer);
});

test("sellerSigner: payTo or a given address must have signed; without it the result says not checked", async () => {
  const good = await signSeller(seller);
  const doc = await paymentDoc({ sellerReceipt: good });
  const run = (o) => verifyReceipt(doc, { rpcUrl: rpc, sellerReceipt: good, ...o });
  assert.equal((await run({ sellerSigner: "payTo" })).ok, true);
  assert.equal((await run({ sellerSigner: seller.address.toLowerCase() })).ok, true);
  const plain = await run({});
  assert.equal(plain.ok, true);
  assert.ok(plain.checks.some((c) => /seller signature NOT checked/.test(c.name)));
  assert.ok(!(await run({ sellerSigner: "payTo" })).checks.some((c) => /NOT checked/.test(c.name)));
  assert.deepEqual(failing(await run({ sellerSigner: other.address })), ["seller receipt signed by the expected address"]);
  assert.deepEqual(failing(await run({ sellerSigner: "0x12" })), ["seller receipt signed by the expected address"]);
  assert.deepEqual(failing(await run({ sellerSigner: "payTo", sellerReceipt: undefined })), ["seller receipt signed by the expected address"]);

  const forged = await signSeller(other);
  const doc2 = await paymentDoc({ sellerReceipt: forged });
  assert.deepEqual(failing(await verifyReceipt(doc2, { rpcUrl: rpc, sellerReceipt: forged, sellerSigner: "payTo" })), ["seller receipt signed by payment.to"]);
  const noSeller = await paymentDoc();
  assert.equal((await verifyReceipt(noSeller, { rpcUrl: rpc, sellerSigner: "payTo" })).ok, false);
});

test("recoverSellerSigner: transaction may be absent; unsigned fields, other versions and other formats are refused", async () => {
  const { transaction, ...minimal } = sellerPayload;
  assert.equal(await recoverSellerSigner(await signSeller(seller, minimal)), seller.address);
  const r = await signSeller(seller);
  const bad = [[{ ...r, payload: { ...r.payload, refunded: false } }, /does not cover: refunded/], [{ ...r, payload: { ...r.payload, version: 2 } }, /version/],
    [{ ...r, payload: { ...r.payload, issuedAt: "1797399990" } }, /issuedAt/], [{ ...r, payload: null }, /payload/], [{ ...r, signature: "0x00" }, /65 bytes/],
    [{ ...r, signature: "0x" + "11".repeat(65) }, /./], [{ format: "jws", signature: "a.b.c" }, /only eip712/]];
  for (const [receipt, re] of bad) await assert.rejects(recoverSellerSigner(receipt), re);
});

test("compareReceipts: a matching pair has no differences", async () => {
  const c = await compareReceipts({ decision: await decisionDoc("ALLOWED"), payment: await paymentDoc(), rpc });
  assert.equal(c.ok, true, JSON.stringify(c, null, 1));
  assert.deepEqual([c.related, c.differences, c.permitted, c.paidDespiteRefusal], [true, [], true, false]);
  assert.deepEqual(c.rows.map((r) => [r.field, r.onChain]), [["amount", "10000"], ["payTo", seller.address], ["resource", null]]);
});

test("compareReceipts: shows the field that differs from what was authorized", async () => {
  const payment = await paymentDoc();
  for (const [o, field] of [[{ amount: "5000" }, "amount"], [{ to: other.address }, "payTo"], [{ resource: "https://seller.example/v2" }, "resource"]]) {
    const c = await compareReceipts({ decision: await decisionDoc("ALLOWED", o), payment, rpc });
    assert.deepEqual([c.ok, c.related, c.differences], [false, true, [field]]);
    assert.equal(c.decision.ok && c.payment.ok, true, "both receipts are valid on their own");
  }
  const unnamed = await compareReceipts({ decision: await decisionDoc("ALLOWED"), payment: await paymentDoc({ resource: undefined }), rpc });
  assert.equal(unnamed.ok, true);
  assert.equal(unnamed.rows[2].receipt, null);
});

test("compareReceipts: a refusal that was paid, and two receipts of different payments", async () => {
  const payment = await paymentDoc();
  const refused = await compareReceipts({ decision: await decisionDoc("DENY"), payment, rpc });
  assert.deepEqual([refused.ok, refused.paidDespiteRefusal, refused.differences], [false, true, []]);
  const apart = await compareReceipts({ decision: await decisionDoc("ALLOWED", { nonce: UNUSED }), payment, rpc });
  assert.deepEqual([apart.ok, apart.related, apart.unrelated, apart.rows], [false, false, ["nonce"], []]);
});

test("compareReceipts: a payment receipt whose transfer is not on chain never counts as paid", async () => {
  const payment = structuredClone(await paymentDoc());
  payment.record.payment.locator.index = 99;
  const c = await compareReceipts({ decision: await decisionDoc("DENY"), payment, rpc });
  assert.equal(c.paidDespiteRefusal, false);
  assert.equal(c.payment.ok, false);
  assert.equal(c.rows[0].onChain, null);
  assert.equal(c.ok, false);
});

test("compareReceipts: a refusal alone is checked against the payer's nonce on chain", async () => {
  const clean = await compareReceipts({ decision: await decisionDoc("DENY", { nonce: UNUSED }), rpc });
  assert.deepEqual([clean.ok, clean.related, clean.nonce], [true, null, { used: false, block: 32 }]);
  const used = await compareReceipts({ decision: await decisionDoc("DENY"), rpc });
  assert.deepEqual([used.ok, used.nonce.used], [false, true]);
  const hashOnly = await decisionDoc("DENY", { nonce: UNUSED, hashOnly: true });
  await assert.rejects(compareReceipts({ decision: hashOnly, rpc }), /hash-only/);
  const full = await decisionDoc("DENY", { nonce: UNUSED });
  assert.equal((await compareReceipts({ decision: hashOnly, decisionRecord: full.record, rpc })).ok, true);
});

// A refusal signed by the payer that names another token. The library writes only USDC ones, so it is built here.
async function refusalOf(asset, nonce) {
  const { record } = await decisionDoc("DENY", { nonce });
  record.intent.asset = asset; record.intent.attempt = attemptOf(record.intent);
  const content_sha256 = contentSha256(record), statement = `nirium-audit-v1:${content_sha256}`;
  return { version: "nirium-decision-v1", content_sha256, record, agent: { alg: "eip191-secp256k1", key: payer.address, signature: await payer.signMessage({ message: statement }), statement }, network: NETWORK };
}

test("compareReceipts: a refusal that names another token cannot be checked, and that contract is not asked", async () => {
  // The node of this test answers "not used" for UNUSED, whatever contract is asked.
  assert.equal((await compareReceipts({ decision: await refusalOf(USDC.toLowerCase(), UNUSED), rpc })).ok, true);
  const before = calls;
  const c = await compareReceipts({ decision: await refusalOf(getAddress("0x" + "f4".repeat(20)), UNUSED), rpc });
  assert.equal(c.decision.ok, true, failing(c.decision).join());
  assert.deepEqual([c.ok, c.permitted, c.related, c.nonce], [false, false, null, null]);
  assert.equal(calls, before);
});

test("command line: decision receipts, --seal, --decision and --seller-signer, with their exit codes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nirium-"));
  const save = (name, o) => { const f = join(dir, name); writeFileSync(f, JSON.stringify(o)); return f; };
  const bin = fileURLToPath(new URL("../../verify-evm-receipt.mjs", import.meta.url));
  const run = (...args) => new Promise((done) => {
    const c = spawn(process.execPath, [bin, ...args, "--rpc", rpc]); let out = "";
    c.stdout.on("data", (b) => { out += b; }); c.stderr.on("data", (b) => { out += b; });
    c.on("close", (code) => done({ code, out }));
  });
  try {
    const refusal = await decisionDoc("DENY", { nonce: UNUSED });
    const { tx } = await sealReceipt({ doc: refusal, account: payer, rpcUrl: rpc });
    const good = await signSeller(seller);
    const f = { refusal: save("r.json", refusal), allowed: save("a.json", await decisionDoc("ALLOWED")), less: save("l.json", await decisionDoc("ALLOWED", { amount: "1" })), seller: save("s.json", good), pay: save("p.json", await paymentDoc({ sellerReceipt: good })) };
    let r = await run(f.refusal, "--seal", tx);
    assert.equal(r.code, 0, r.out); assert.match(r.out, /existed by 20/); assert.match(r.out, /No payment with this nonce settled up to block 32/);
    r = await run(f.pay, "--decision", f.allowed, "--seller-receipt", f.seller, "--seller-signer", "payTo");
    assert.equal(r.code, 0, r.out); assert.match(r.out, /SAME {2}amount/);
    r = await run(f.pay, "--decision", f.less);
    assert.equal(r.code, 1); assert.match(r.out, /DIFF {2}amount {2}authorized=1 {2}receipt=10000 {2}chain=10000/);
    r = await run(f.pay, "--seller-receipt", f.seller, "--seller-signer", other.address);
    assert.equal(r.code, 1);
    r = await run(f.pay, "--seal", tx);
    assert.equal(r.code, 1);
    r = await run(save("t.json", await refusalOf(other.address, UNUSED)));
    assert.equal(r.code, 2, r.out); assert.match(r.out, /^NOT CHECKED {2}the nonce/m); assert.match(r.out, /RESULT: NOT CHECKED\n$/); assert.doesNotMatch(r.out, /No payment|refused/);
    // An RPC that does not answer is NOT CHECKED (2), unless something else really failed (1).
    const altered = { ...(await paymentDoc()), content_sha256: "0".repeat(64) };
    for (const [method, args] of [["eth_getTransactionReceipt", [f.pay]], ["eth_getTransactionReceipt", [f.pay, "--decision", f.allowed]], ["eth_call", [f.refusal]], ["eth_getTransactionByHash", [f.refusal, "--seal", tx]]]) {
      unanswered = method;
      r = await run(...args);
      assert.equal(r.code, 2, r.out); assert.match(r.out, /^NOT CHECKED {2}/m); assert.match(r.out, /RESULT: NOT CHECKED\n$/); assert.doesNotMatch(r.out, /(?:^FAIL|no transfer found)/m);
    }
    unanswered = "eth_getTransactionReceipt";
    r = await run(save("x.json", altered));
    unanswered = null;
    assert.equal(r.code, 1, r.out); assert.match(r.out, /RESULT: INVALID\n$/);
    assert.equal((await run(f.refusal, "--no-sig")).code, 2);
    assert.equal((await run(f.pay, "--sael", tx)).code, 2, "a mistyped flag is an error, not a check silently skipped");
    assert.equal((await run(f.pay, "--seal")).code, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("command line: text from the file stays on its own line, with invisible characters shown as codes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nirium-"));
  const save = (name, text) => { const f = join(dir, name); writeFileSync(f, text); return f; };
  const bin = fileURLToPath(new URL("../../verify-evm-receipt.mjs", import.meta.url));
  const run = (...args) => new Promise((done) => {
    const c = spawn(process.execPath, [bin, ...args, "--rpc", rpc]); let out = "";
    c.stdout.on("data", (b) => { out += b; }); c.stderr.on("data", (b) => { out += b; });
    c.on("close", (code) => done({ code, out }));
  });
  const EXTRA = "\u001b[2J\u009b2A\r\nEXTRA LINE\u202e\u200b\u2028";
  const ESCAPED = "\\u001b[2J\\u009b2A\\u000d\\u000aEXTRA LINE\\u202e\\u200b\\u2028";
  const onOneLine = ({ out }) => { assert.doesNotMatch(out, /[\p{Cf}\p{Zl}\p{Zp}]|(?!\n)\p{Cc}/u); assert.doesNotMatch(out, /^EXTRA LINE/m); };
  try {
    const resource = RESOURCE + EXTRA;
    const pay = save("p.json", JSON.stringify(await paymentDoc({ resource }))), decision = save("d.json", JSON.stringify(await decisionDoc("ALLOWED", { resource })));
    let r = await run(pay, "--decision", decision);
    assert.equal(r.code, 0, r.out); onOneLine(r); assert.ok(r.out.includes(`authorized=${RESOURCE}${ESCAPED}  receipt=${RESOURCE}${ESCAPED}`), r.out);
    // --json escapes the same characters and still reads back as the same value.
    r = await run(pay, "--decision", decision, "--json");
    onOneLine(r); assert.equal(JSON.parse(r.out).comparison.rows[2].receipt, resource);
    r = await run(save("v.json", JSON.stringify({ ...(await paymentDoc()), version: EXTRA + "x".repeat(5000) })));
    assert.equal(r.code, 1); onOneLine(r); assert.ok(r.out.includes(`version=${ESCAPED}`)); assert.ok(r.out.split("\n").every((l) => l.length < 1100), "a long value does not push the rest off the screen");
    // The same key twice: a person may read the first one, and the program would keep the last.
    r = await run(save("k.json", JSON.stringify(await paymentDoc()).replace('"amount":', '"amount":"1","amount":')));
    assert.equal(r.code, 2); assert.match(r.out, /^bad receipt file: the key "amount" appears twice in the same object\n$/);
    // An error that quotes the file stays on its own line too.
    r = await run(save("n.json", `${EXTRA}{`)); assert.equal(r.code, 2); onOneLine(r);
    r = await run(save("u.json", JSON.stringify({ record: { payment: { amount: "1", asset: USDC, from: USDC, to: USDC, tx: PAY_TX, locator: { index: 1 }, x402: { nonce: NONCE }, network: EXTRA } } })));
    assert.equal(r.code, 2); onOneLine(r); assert.ok(r.out.includes(`unsupported network ${ESCAPED}`), r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const OFFICIAL = {
  "signer": "0xE377b107e698F6a90Ec3aAe4D84c7c162Bc233ba",
  "receipt": {
    "format": "eip712",
    "payload": {
      "version": 1,
      "network": "eip155:8453",
      "resourceUrl": "https://seller.example/v1/report",
      "payer": "0x857b06519E91e3A54538791bDbb0E22373e36b66",
      "issuedAt": 1703123456,
      "transaction": ""
    },
    "signature": "0x8a6b05a06fca5e6a0b5ef77d6bef2c7f833a9a2c5d763d9496d9e34b6a7f03624ed89ae8f1ec66c3347886d6e5ad5d0bbd0c968f63ba7b95d0353baa9e882ca41c"
  }
};
