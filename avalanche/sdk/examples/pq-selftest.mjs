// pq-selftest.mjs - post-quantum receipts on Avalanche, end to end. Team self-test, never usage.
// Fuji by default; C-Chain mainnet with --network eip155:43114 and NIRIUM_ALLOW_MAINNET=1 (real
// funds: registering the key costs gas, the $0.01 payment moves real USDC to the team's payTo).
//   1. the payer registers sha-256 of its ML-DSA-65 key in NiriumPqKeyRegistry (once; skipped if done)
//   2. pays $0.01 with x402 (PayAI) to a local x402Serve seller
//   3. bindReceipt({ signer, pqSigner }) and verifyReceipt({ requirePq: true }) must pass
//   4. tampered copies must fail: a flipped pq byte, a pq from another key, and the registered key
//      on a payment made BEFORE the registration (--before <older receipt of the same payer>)
//
//   set -a; . ~/.nirium-keys/fuji.env; set +a     # NIRIUM_EVM_PAYER_KEY, NIRIUM_EVM_PAYTO
//   NIRIUM_PQ_SEED_FILE=~/.nirium-keys/fuji-pq-payer.json node examples/pq-selftest.mjs \
//     --ref selftest-<date>-fuji-pq-01 [--before old-receipt.json] [--out-dir dir] [--new-key]
//
// The seed file holds the ML-DSA-65 seed (hex). It is created only with --new-key, mode 600, and
// never printed. Keep it out of any repo.

import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import express from "express";
import { privateKeyToAccount } from "viem/accounts";
import { createPublicClient, http, bytesToHex, hexToBytes } from "viem";
import {
  x402Serve, createX402Fetch, settlementOf, bindReceipt, verifyReceipt, createRulesPolicy,
  pqKeygen, attestPq, registerPqKey, readPqRegistration, pqKeyId, getNetwork,
} from "../index.mjs";

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? process.argv[i + 1] : d; };
const ref = arg("ref");
const outDir = arg("out-dir");
const before = arg("before");
const key = process.env.NIRIUM_EVM_PAYER_KEY;
const payTo = process.env.NIRIUM_EVM_PAYTO;
const seedFile = process.env.NIRIUM_PQ_SEED_FILE;
const network = arg("network", "eip155:43113");
const net = getNetwork(network);
const prefix = net.mainnet ? "cchain-mainnet" : "fuji";
if (net.mainnet && process.env.NIRIUM_ALLOW_MAINNET !== "1") { console.error("refusing C-Chain mainnet without NIRIUM_ALLOW_MAINNET=1 (real funds)"); process.exit(2); }
if (!ref || !key || !payTo || !seedFile) { console.error("need --ref, NIRIUM_EVM_PAYER_KEY, NIRIUM_EVM_PAYTO and NIRIUM_PQ_SEED_FILE"); process.exit(2); }

if (process.argv.includes("--new-key")) {
  // "wx": create only if absent, in one step, so an existing seed is never overwritten.
  try {
    writeFileSync(seedFile, JSON.stringify({ alg: "ml-dsa-65", network, seed: bytesToHex(pqKeygen().seed) }) + "\n", { mode: 0o600, flag: "wx" });
    console.log(`new ML-DSA-65 seed written to ${seedFile} (600)`);
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    console.log(`${seedFile} already exists; using it`);
  }
}
let seedHex;
try { seedHex = JSON.parse(readFileSync(seedFile, "utf8")).seed; }
catch (e) { console.error(`cannot read ${seedFile} (${e.code ?? e.message}); pass --new-key to create it`); process.exit(2); }
const pq = pqKeygen(hexToBytes(seedHex));
const signer = privateKeyToAccount(key);
const pub = createPublicClient({ chain: net.chain, transport: http() });
const save = (name, doc) => { if (outDir) writeFileSync(`${outDir}/${name}`, JSON.stringify(doc, null, 2) + "\n"); };
let failed = 0;
const expect = (label, res, want) => {
  const pqChecks = res.checks.filter((c) => c.name.startsWith("pq"));
  const good = res.ok === want;
  if (!good) failed++;
  console.log(`${good ? "OK " : "BAD"} ${label}: ${res.ok ? "VALID" : "INVALID"} (expected ${want ? "VALID" : "INVALID"})`);
  for (const c of pqChecks) console.log(`      ${c.ok ? "PASS" : "FAIL"} ${c.name}  [${c.detail}]`);
};

// 1. Registration (once).
let reg = await readPqRegistration(pub, network, signer.address);
if (!reg) {
  const r = await registerPqKey({ account: signer, publicKey: pq.publicKey, network });
  console.log(`registered keyId ${r.keyId} for ${signer.address}: tx ${r.tx} block ${r.blockNumber}`);
  reg = await readPqRegistration(pub, network, signer.address);
} else {
  console.log(`already registered: keyId ${reg.keyId} block ${reg.blockNumber}`);
}
if (reg.keyId.toLowerCase() !== pqKeyId(pq.publicKey)) { console.error("the registered key is not the key in the seed file"); process.exit(1); }

// 2-3. Pay, bind with pq, verify.
const app = express();
app.use(x402Serve({ payTo, network, routes: { "GET /data": { price: "$0.01", description: "Nirium pq selftest resource" } } }));
app.get("/data", (req, res) => res.json({ ok: true, at: new Date().toISOString() }));
const server = createServer(app);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
try {
  const pay = createX402Fetch({
    signer, network, maxAmountPerPayment: "10000", allowMainnet: net.mainnet,
    policy: createRulesPolicy({ maxAmount: "10000", allowPayTo: [payTo] }),
  });
  const res = await pay(`http://127.0.0.1:${server.address().port}/data`);
  const s = settlementOf(res);
  if (!s) throw new Error(`nothing settled (HTTP ${res.status})`);
  console.log(`paid: tx ${s.transaction}`);
  const doc = await bindReceipt({
    tx: s.transaction, network, ref, signer, pqSigner: pq, labels: ["selftest"],
    resource: "nirium-pq-selftest", note: `Nirium post-quantum receipt selftest on Avalanche ${net.mainnet ? "C-Chain mainnet" : "Fuji"}`,
  });
  save(`${prefix}-pq-binding.json`, doc);
  expect("receipt with pq, --require-pq", await verifyReceipt(doc, { requirePq: true }), true);

  // 4. Tampered copies.
  const sig = Buffer.from(doc.pq.signature, "base64"); sig[200] ^= 1;
  const flipped = { ...doc, pq: { ...doc.pq, signature: sig.toString("base64") } };
  save(`${prefix}-pq-tampered-signature.json`, flipped);
  expect("pq signature with one byte flipped", await verifyReceipt(flipped, { requirePq: true }), false);

  const otherKey = { ...doc, pq: attestPq(doc.content_sha256, pqKeygen()) };
  save(`${prefix}-pq-other-key.json`, otherKey);
  expect("valid ML-DSA signature from a key the payer never registered", await verifyReceipt(otherKey, { requirePq: true }), false);

  const noPq = { ...doc }; delete noPq.pq;
  expect("same receipt without pq, --require-pq", await verifyReceipt(noPq, { requirePq: true }), false);
  expect("same receipt without pq, default", await verifyReceipt(noPq), true);

  if (before) {
    const old = JSON.parse(readFileSync(before, "utf8"));
    const late = { ...old, pq: attestPq(old.content_sha256, pq) };
    save(`${prefix}-pq-registered-after.json`, late);
    expect("registered key on a payment made before the registration", await verifyReceipt(late, { requirePq: true }), false);
  }
} finally {
  server.close();
}
console.log(failed ? `${failed} unexpected result(s)` : "all results as expected");
process.exit(failed ? 1 : 0);
