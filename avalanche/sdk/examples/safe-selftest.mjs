// safe-selftest.mjs - a payment from a Safe, end to end: a seller charging with x402Serve,
// the Safe paying with createX402Fetch under a policy, and a receipt the Safe's owners sign. Then the
// cases that must fail. Team self-test; never usage. Fuji by default; C-Chain mainnet with
// --network eip155:43114 and NIRIUM_ALLOW_MAINNET=1 (real funds).
//
//   set -a; . <fuji.env>; set +a      # NIRIUM_EVM_PAYTO
//   NIRIUM_SAFE=0x... NIRIUM_SAFE_OWNER_KEYS=0x..,0x.. node examples/safe-selftest.mjs --ref selftest-<date>-fuji-safe-01 [--out-dir dir]
//
// The Safe needs 0.01 USDC and no gas: the facilitator sends the transaction.

import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import express from "express";
import { privateKeyToAccount } from "viem/accounts";
import { x402Serve, createX402Fetch, settlementOf, bindReceipt, verifyReceipt, createRulesPolicy, safeSigner, getNetwork } from "../index.mjs";

const arg = (k) => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const ref = arg("ref"), dir = arg("out-dir");
const { NIRIUM_EVM_PAYTO: payTo, NIRIUM_SAFE: safe, NIRIUM_SAFE_OWNER_KEYS: keys } = process.env;
if (!ref || !payTo || !safe || !keys) { console.error("need --ref, NIRIUM_EVM_PAYTO, NIRIUM_SAFE and NIRIUM_SAFE_OWNER_KEYS"); process.exit(2); }
const network = arg("network") ?? "eip155:43113";
const { mainnet } = getNetwork(network);
if (mainnet && process.env.NIRIUM_ALLOW_MAINNET !== "1") { console.error("refusing C-Chain mainnet without NIRIUM_ALLOW_MAINNET=1 (real funds)"); process.exit(2); }
const prefix = mainnet ? "cchain-mainnet-safe" : "fuji-safe";
const owners = keys.split(",").map((k) => privateKeyToAccount(k.trim()));

const app = express();
app.use(x402Serve({ payTo, network, routes: { "GET /data": { price: "$0.01", description: "Nirium Safe selftest resource" } } }));
app.get("/data", (req, res) => res.json({ ok: true, at: new Date().toISOString() }));
const server = createServer(app);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}/data`;

const save = (name, doc) => { if (dir) writeFileSync(`${dir}/${prefix}-${name}`, JSON.stringify(doc, null, 2) + "\n"); };
let bad = 0;
const expect = async (label, want, doc) => {
  const v = await verifyReceipt(doc);
  const failed = v.checks.filter((c) => !c.ok).map((c) => c.name);
  if (v.ok !== want) bad++;
  console.log(`${label}: ${v.ok ? "VALID" : "INVALID"} (${v.checks.filter((c) => c.ok).length}/${v.checks.length})${failed.length ? "  failed: " + failed.join("; ") : ""}`);
};

try {
  const signer = safeSigner({ address: safe, owners, network });
  const pay = createX402Fetch({
    signer, network, maxAmountPerPayment: "10000", allowMainnet: mainnet,
    policy: createRulesPolicy({ maxAmount: "10000", allowPayTo: [payTo], onDecision: (r) => console.log(`policy ${r.outcome}`) }),
  });
  const res = await pay(url);
  const s = settlementOf(res);
  console.log(`HTTP ${res.status}  tx=${s?.transaction}`);
  if (!s) throw new Error("nothing settled");
  const o = { tx: s.transaction, network, ref, resource: url, note: "Nirium selftest: payment from a Safe", labels: ["selftest"] };
  const receipt = await bindReceipt({ ...o, signer });
  save("binding.json", receipt);
  await expect("receipt signed by the Safe", true, receipt);

  const edited = structuredClone(receipt); edited.record.purpose.ref = "order-99";
  await expect("purpose edited after signing", false, edited);
  save("tampered-record.json", edited);
  const flipped = structuredClone(receipt); const g = flipped.agent.signature;
  flipped.agent.signature = g.slice(0, 12) + (g[12] === "a" ? "b" : "a") + g.slice(13);
  await expect("one character of the owners' signatures changed", false, flipped);
  const one = structuredClone(receipt); one.agent.signature = await safeSigner({ address: safe, owners: owners.slice(0, 1), network }).signMessage({ message: one.agent.statement });
  await expect("signed by one owner only", false, one);
  save("one-owner.json", one);
  const plain = structuredClone(receipt); plain.agent.alg = "eip191-secp256k1"; plain.agent.signature = await owners[0].signMessage({ message: plain.agent.statement });
  await expect("an owner's plain signature instead of the Safe's", false, plain);
  const refused = await bindReceipt({ ...o, signer: safeSigner({ address: safe, owners: owners.slice(0, 1), network }) }).then(() => "", (e) => e.message);
  console.log(`bindReceipt with one owner: ${refused || "ACCEPTED (unexpected)"}`); if (!refused) bad++;
  process.exitCode = bad ? 1 : 0;
} finally {
  server.close();
}
