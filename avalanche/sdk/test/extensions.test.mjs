// Receipt extensions end to end (docs/receipt-extensions-v1.md): the producers (bindReceipt,
// decisionRecord, the rules policy) and the I/O of the payout-proof check, offline.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { encodeEventTopics, encodeAbiParameters, parseAbi, numberToHex, getAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  bindReceipt, verifyReceipt, verifyReceiptDocument, sellerReceiptOf, createRulesPolicy,
  decisionRecord, bindDecision, verifyDecision, NETWORKS,
} from "../index.mjs";
import { checkPayToProof, dohResolver, fetchPayToFile, normalizeTxtData, payToProofMessage } from "../../policy/payto-proof.mjs";
import { contentSha256 } from "../../verify-evm-core.mjs";

const NETWORK = Object.keys(NETWORKS).find((n) => !NETWORKS[n].mainnet);
const CHAIN_ID = Number(NETWORK.split(":")[1]);
const USDC = getAddress(NETWORKS[NETWORK].usdc);
const ABI = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
]);
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
async function listen(s) { await new Promise((r) => s.listen(0, "127.0.0.1", r)); return `http://127.0.0.1:${s.address().port}`; }

const payer = privateKeyToAccount(generatePrivateKey());
const payTo = privateKeyToAccount(generatePrivateKey()).address;
const TX = "0x" + "ab".repeat(32);
const NONCE = "0x" + "cd".repeat(32);

// A local RPC with one settled x402 payment: AuthorizationUsed and Transfer from USDC, as EIP-3009 emits them.
async function fakeRpc() {
  const log = (logIndex, topics, data) => ({
    address: USDC, topics, data, logIndex: numberToHex(logIndex), blockNumber: "0x10", blockHash: "0x" + "11".repeat(32),
    transactionHash: TX, transactionIndex: "0x0", removed: false,
  });
  const receipt = {
    transactionHash: TX, transactionIndex: "0x0", blockHash: "0x" + "11".repeat(32), blockNumber: "0x10", from: payer.address, to: USDC,
    cumulativeGasUsed: "0x1", gasUsed: "0x1", effectiveGasPrice: "0x1", contractAddress: null, logsBloom: "0x" + "00".repeat(256),
    status: "0x1", type: "0x2",
    logs: [
      log(6, encodeEventTopics({ abi: ABI, eventName: "AuthorizationUsed", args: { authorizer: payer.address, nonce: NONCE } }), "0x"),
      log(7, encodeEventTopics({ abi: ABI, eventName: "Transfer", args: { from: payer.address, to: payTo } }), encodeAbiParameters([{ type: "uint256" }], [10000n])),
    ],
  };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const m = JSON.parse(body);
      const reply = (one) => {
        const result = one.method === "eth_chainId" ? numberToHex(CHAIN_ID)
          : one.method === "eth_blockNumber" ? "0x20"
          : one.method === "eth_getTransactionReceipt" && one.params[0] === TX ? receipt : null;
        return { jsonrpc: "2.0", id: one.id, result };
      };
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(Array.isArray(m) ? m.map(reply) : reply(m)));
    });
  });
  return { server, url: await listen(server) };
}

test("bindReceipt binds attempt, the seller's receipt and the response; the verifier checks each", async () => {
  const { server, url } = await fakeRpc();
  try {
    const resource = "https://seller.example/v1/market";
    const base = await bindReceipt({ tx: TX, network: NETWORK, ref: "order-1", resource, rpcUrl: url, signer: payer });
    const p = base.record.payment;
    assert.match(p.attempt, /^[0-9a-f]{64}$/);
    assert.equal((await verifyReceipt(base, { rpcUrl: url })).ok, true);

    const payload = { version: 1, network: NETWORK, resourceUrl: resource, payer: payer.address.toLowerCase(), issuedAt: 1765843200, transaction: TX };
    const jws = { format: "jws", signature: `${b64url({ alg: "ES256K", kid: "did:web:seller.example#k" })}.${b64url(payload)}.sig` };
    const body = new TextEncoder().encode('{"price":1}');
    const doc = await bindReceipt({ tx: TX, network: NETWORK, ref: "order-1", resource, rpcUrl: url, signer: payer, sellerReceipt: jws, responseBody: body });
    assert.deepEqual(doc.record.seller, { format: "jws", sha256: contentSha256(jws) });
    assert.match(doc.record.response.sha256, /^[0-9a-f]{64}$/);
    assert.equal(doc.record.payment.attempt, p.attempt);

    const full = await verifyReceipt(doc, { rpcUrl: url, sellerReceipt: jws, responseBody: body });
    assert.equal(full.ok, true, JSON.stringify(full.checks.filter((c) => !c.ok)));
    assert.equal((await verifyReceiptDocument(doc, { sellerReceipt: jws, responseBody: body })).ok, true);
    assert.equal((await verifyReceiptDocument(doc, { sellerReceipt: jws, responseBody: "x" })).ok, false);
    assert.equal((await verifyReceiptDocument(doc, { sellerReceipt: { ...jws, signature: jws.signature + "x" } })).ok, false);

    const other = (o) => ({ format: "eip712", payload: { ...payload, ...o }, signature: "0x00" });
    await assert.rejects(bindReceipt({ tx: TX, network: NETWORK, ref: "o", resource, rpcUrl: url, sellerReceipt: other({ payer: payTo }) }), /does not match this payment/);
    await assert.rejects(bindReceipt({ tx: TX, network: NETWORK, ref: "o", resource, rpcUrl: url, sellerReceipt: other({ transaction: "0x" + "ee".repeat(32) }) }), /does not match this payment/);
    await assert.rejects(bindReceipt({ tx: TX, network: NETWORK, ref: "o", resource, rpcUrl: url, sellerReceipt: other({ resourceUrl: "https://z" }) }), /does not match this payment/);
    await assert.rejects(bindReceipt({ tx: TX, network: NETWORK, ref: "o", resource, rpcUrl: url, sellerReceipt: { format: "jws", signature: "a.b" } }), /compact JWS/);
    await assert.rejects(bindReceipt({ tx: TX, network: NETWORK, ref: "o", resource, rpcUrl: url, responseBody: 42 }), /responseBody must be/);

    // Without the paid URL ("unknown") there is no attempt.
    const noRes = await bindReceipt({ tx: TX, network: NETWORK, ref: "o", rpcUrl: url });
    assert.equal(noRes.record.payment.x402.resource, "unknown");
    assert.equal(noRes.record.payment.attempt, undefined);
  } finally { server.close(); }
});

test("sellerReceiptOf reads the Offer and Receipt receipt from PAYMENT-RESPONSE", () => {
  const receipt = { format: "eip712", payload: { version: 1 }, signature: "0x00" };
  const settle = { success: true, transaction: TX, network: NETWORK, payer: payer.address, extensions: { "offer-receipt": { info: { receipt } } } };
  const res = new Response("{}", { headers: { "PAYMENT-RESPONSE": Buffer.from(JSON.stringify(settle)).toString("base64") } });
  assert.deepEqual(sellerReceiptOf(res), receipt);
  const none = new Response("{}", { headers: { "PAYMENT-RESPONSE": Buffer.from(JSON.stringify({ ...settle, extensions: {} })).toString("base64") } });
  assert.equal(sellerReceiptOf(none), undefined);
  assert.equal(sellerReceiptOf(new Response("{}")), undefined);
});

// ---- Payout proofs ---------------------------------------------------------------------------

function fakeNet({ txt = {}, files = {}, status = {} } = {}) {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push({ url: String(url), redirect: init.redirect });
    const u = new URL(url);
    if (u.hostname === "cloudflare-dns.com") {
      const name = u.searchParams.get("name");
      if (status[name] !== undefined) return Response.json({ Status: status[name], Answer: status[name] === 3 && txt[name] === "cname" ? [{ type: 5, data: "gone.example." }] : [] });
      return Response.json({ Status: 0, Answer: (txt[name] ?? []).map((data) => ({ name, type: 16, data })) });
    }
    const file = files[`${u.host}${u.pathname}`];
    if (file === undefined) return new Response("not found", { status: 404 });
    if (typeof file === "number") return new Response("", { status: file, headers: file < 400 ? { location: "https://elsewhere.example/" } : {} });
    return new Response(typeof file === "string" ? file : JSON.stringify(file), { status: 200 });
  };
  return { fetch: f, calls };
}
const SELLER = privateKeyToAccount(generatePrivateKey());
const ATTACKER = privateKeyToAccount(generatePrivateKey()).address;
const URL_PAID = "https://seller.example/v1/market";
const NOW = () => Date.parse("2026-12-16T18:00:00Z");
const dnsName = "_x402-payto.seller.example";
const wk = "seller.example/.well-known/x402-payto.json";

test("payout proofs: DNS decides, the file is the fallback, absent never blocks", async () => {
  const q = (payTo, net) => checkPayToProof({ url: URL_PAID, payTo, network: NETWORK }, { ...net, now: NOW });
  assert.equal((await q(SELLER.address, fakeNet())).outcome, "absent");

  const a = SELLER.address;
  let r = await q(a.toLowerCase(), fakeNet({ txt: { [dnsName]: [`"v=x402payto1; a=${a.slice(0, 20)}" "${a.slice(20)}"`] } }));
  assert.deepEqual([r.outcome, r.source, r.signature], ["verified", "dns", "none"], "0x addresses compare case-insensitively");

  r = await q(ATTACKER, fakeNet({ txt: { [dnsName]: [`v=x402payto1; a=${a}`] }, files: { [wk]: { version: 1, domain: "seller.example", payTo: [ATTACKER] } } }));
  assert.deepEqual([r.outcome, r.source], ["mismatch", "dns"]);

  // Only a Solana proof: an EVM payTo reads absent, not mismatch.
  assert.equal((await q(ATTACKER, fakeNet({ txt: { [dnsName]: ["v=x402payto1; a=Hv2N2XJT9QXNZeo7FjtNZdL3Ms4iqj1mKy75dGCh57Ru; n=solana"] } }))).outcome, "absent");

  const n = fakeNet({ files: { [wk]: { version: 1, domain: "seller.example", payTo: [a] } } });
  r = await q(ATTACKER, n);
  assert.deepEqual([r.outcome, r.source], ["mismatch", "site"]);
  assert.ok(n.calls.some((c) => c.url.endsWith("/.well-known/x402-payto.json") && c.redirect === "manual"));
  assert.equal((await q(a, fakeNet({ files: { [wk]: 302 } }))).outcome, "absent");
  assert.equal((await q(a, fakeNet({ files: { [wk]: 503 } }))).outcome, "unchecked");
  assert.equal((await q(a, fakeNet({ files: { [wk]: "x".repeat(70_000) } }))).outcome, "malformed");
  assert.equal((await q(a, fakeNet({ files: { [wk]: { version: 1, domain: "other.example", payTo: [a] } } }))).outcome, "malformed");

  assert.equal((await q(ATTACKER, fakeNet({ status: { [dnsName]: 2 }, files: { [wk]: { version: 1, domain: "seller.example", payTo: [a] } } }))).outcome, "unchecked");
  assert.equal((await q(ATTACKER, fakeNet({ status: { [dnsName]: 3 }, txt: { [dnsName]: "cname" } }))).outcome, "unchecked");
  assert.equal((await q(ATTACKER, fakeNet({ status: { [dnsName]: 3 } }))).outcome, "absent");
  assert.equal((await checkPayToProof({ url: "http://seller.example/x", payTo: a, network: NETWORK }, { fetch: fakeNet().fetch })).outcome, "unchecked");
});

test("payout proofs: EIP-191 signatures and forwarded lists are checked; a signature never changes the outcome", async () => {
  const a = SELLER.address;
  const sig = await SELLER.signMessage({ message: payToProofMessage("seller.example", a, "2026-12-01") });
  const q = (payTo, txt, files) => checkPayToProof({ url: URL_PAID, payTo, network: NETWORK }, { fetch: fakeNet({ txt: { [dnsName]: txt }, files }).fetch, now: NOW });
  let r = await q(a, [`v=x402payto1; a=${a}; d=2026-12-01; s=${sig}`]);
  assert.deepEqual([r.outcome, r.signature, r.level], ["verified", "valid", "dns_signed"]);
  r = await q(a, [`v=x402payto1; a=${a}; d=2026-12-02; s=${sig}`]);
  assert.deepEqual([r.outcome, r.signature], ["verified", "unverifiable"], "recovers to another address: may be a contract wallet");
  r = await q(a, [`v=x402payto1; a=${a}; d=2027-01-01; s=${sig}`]);
  assert.deepEqual([r.outcome, r.signature], ["verified", "invalid"], "Issued more than a day in the future");

  // A relay: payees in a list signed by the wallet DNS proves read `forwarded`, others `mismatch`.
  const payee = privateKeyToAccount(generatePrivateKey()).address;
  const { forwardedListMessage } = await import("../../policy/payto-proof.mjs");
  const fsig = await SELLER.signMessage({ message: forwardedListMessage("seller.example", "2026-12-01", [payee]) });
  const files = { [wk]: { version: 1, domain: "seller.example", payTo: [a], forwarded: { addresses: [payee], issued: "2026-12-01", signer: a, signature: fsig } } };
  r = await q(payee, [`v=x402payto1; a=${a}`], files);
  assert.deepEqual([r.outcome, r.forwardedList], ["forwarded", "valid"]);
  r = await q(ATTACKER, [`v=x402payto1; a=${a}`], files);
  assert.deepEqual([r.outcome, r.forwardedList], ["mismatch", "valid"]);
});

test("normalizeTxtData and the DoH resolver handle both ways resolvers print TXT data", async () => {
  assert.equal(normalizeTxtData('"v=x402payto1; a=ab" "cd"'), "v=x402payto1; a=abcd");
  assert.equal(normalizeTxtData('"a\\"b\\\\c\\059d"'), 'a"b\\c;d');
  assert.equal(normalizeTxtData("v=x402payto1; a=abcd"), "v=x402payto1; a=abcd");
  assert.equal((await dohResolver({ fetch: async () => { throw new Error("offline"); } })("_x402-payto.a.example")).status, "error");
  assert.equal((await fetchPayToFile("https://a.example", { fetch: async () => { throw new Error("offline"); } })).status, "error");
});

test("rules policy: a payout-proof mismatch is DENY PAYTO_MISMATCH with evidence, and its decision receipt verifies", async () => {
  const net = fakeNet({ txt: { [dnsName]: [`v=x402payto1; a=${SELLER.address}`] } });
  const policy = createRulesPolicy({ maxAmount: "20000", approvalAbove: "5000", payToProof: { fetch: net.fetch }, now: NOW });
  const ctx = (to, amount = "1000") => ({
    url: URL_PAID, method: "GET", contextHash: "c".repeat(64), requirements: { network: NETWORK },
    authorization: { amount, verifyingContract: USDC, from: payer.address, to, nonce: NONCE, payloadHash: "d".repeat(64) },
  });

  const deny = await policy.evaluate(ctx(ATTACKER));
  assert.deepEqual([deny.decision, deny.code], ["DENY", "PAYTO_MISMATCH"]);
  assert.deepEqual(deny.evidence, { check: "x402payto1", fetchedAt: "2026-12-16T18:00:00.000Z", host: "seller.example", source: "dns" });
  const rec = { outcome: "DENY", context: ctx(ATTACKER), decision: deny };
  const { doc, record } = await bindDecision(rec, { signer: payer, ref: "order-9" });
  assert.equal(record.decision.code, "PAYTO_MISMATCH");
  const v = await verifyDecision(doc);
  assert.equal(v.ok, true, JSON.stringify(v.checks.filter((c) => !c.ok)));

  assert.equal((await policy.evaluate(ctx(SELLER.address))).decision, "ALLOW");
  const wait = await policy.evaluate(ctx(SELLER.address, "10000"));
  assert.deepEqual([wait.decision, wait.code, wait.payToProof.outcome], ["WAIT", "NEEDS_APPROVAL", "verified"]);
  const calls = net.calls.length;
  await createRulesPolicy({ maxAmount: "20000" }).evaluate(ctx(ATTACKER));
  assert.equal(net.calls.length, calls, "off by default: no lookups");

  assert.throws(() => decisionRecord({ ...rec, decision: { ...deny, code: "NEEDS_APPROVAL" } }), /does not go with outcome DENY/);
  assert.throws(() => decisionRecord({ ...rec, decision: { ...deny, evidence: undefined } }), /needs decision.evidence/);
});
