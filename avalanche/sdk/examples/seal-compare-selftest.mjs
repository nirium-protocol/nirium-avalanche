// seal-compare-selftest.mjs - on Avalanche Fuji, end to end:
//   1. a buyer pays $0.01 through a policy that allows it; the policy's decision and the payment
//      each get a receipt, and compareReceipts finds no difference between them;
//   2. the same buyer, with a $0.005 limit, refuses the next payment; the refusal gets a receipt
//      and a ledger date (sealReceipt), and its nonce is checked as unused on chain.
// Team self-test with test tokens; never usage.
//
//   set -a; . ~/.nirium-keys/fuji.env; set +a; node examples/seal-compare-selftest.mjs --ref selftest-<date>-fuji-seal [--out-dir dir]

import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import express from "express";
import { privateKeyToAccount } from "viem/accounts";
import {
  x402Serve, createX402Fetch, settlementOf, bindReceipt, bindDecision, collectDecisions, createRulesPolicy,
  sealReceipt, verifySeal, compareReceipts,
} from "../index.mjs";

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? process.argv[i + 1] : d; };
const ref = arg("ref");
const outDir = arg("out-dir");
const rpcUrl = process.env.NIRIUM_EVM_RPC;
const key = process.env.NIRIUM_EVM_PAYER_KEY;
const payTo = process.env.NIRIUM_EVM_PAYTO;
const network = "eip155:43113";
if (!ref || !key || !payTo) { console.error("need --ref, NIRIUM_EVM_PAYER_KEY and NIRIUM_EVM_PAYTO"); process.exit(2); }

const app = express();
app.use(x402Serve({ payTo, network, routes: { "GET /data": { price: "$0.01", description: "Nirium seal and compare selftest resource" } } }));
app.get("/data", (req, res) => res.json({ ok: true }));
const server = createServer(app);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}/data`;
const save = (name, o) => { if (outDir) { writeFileSync(`${outDir}/${name}`, JSON.stringify(o, null, 2) + "\n"); console.log(`wrote ${outDir}/${name}`); } };
const must = (ok, what, detail) => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}`); if (!ok) throw new Error(`${what}: ${JSON.stringify(detail)}`); };

try {
  const signer = privateKeyToAccount(key);
  const attempt = async (rules) => {
    const seen = collectDecisions();
    const pay = createX402Fetch({ signer, network, maxAmountPerPayment: "10000", policy: createRulesPolicy({ ...rules, allowPayTo: [payTo], onDecision: seen.onDecision }) });
    let res = null;
    try { res = await pay(url); } catch (e) { console.log(`payment refused (${e?.code ?? e?.name ?? "error"})`); }
    return { records: seen.records, settlement: res && settlementOf(res) };
  };

  const paid = await attempt({ maxAmount: "10000" });
  if (!paid.settlement?.transaction) throw new Error("the allowed payment did not settle");
  console.log(`paid: ${paid.settlement.transaction}`);
  const signed = paid.records.find((r) => r.outcome === "SIGNED") ?? paid.records.find((r) => r.outcome === "ALLOWED");
  const allowed = (await bindDecision(signed, { signer, ref, labels: ["selftest"] })).doc;
  const payment = await bindReceipt({ tx: paid.settlement.transaction, network, ref, resource: url, signer, rpcUrl, labels: ["selftest"], note: "Team self-test: seal and compare" });
  const pair = await compareReceipts({ decision: allowed, payment, rpc: rpcUrl });
  must(pair.ok && pair.related, "authorized == paid, read from the chain", pair);
  save("allowed-decision.json", allowed);
  save("payment-binding.json", payment);

  const refused = await attempt({ maxAmount: "5000" });
  if (refused.settlement) throw new Error("the refused payment settled, this must not happen");
  const deny = (await bindDecision(refused.records.find((r) => r.outcome === "DENY"), { signer, ref: `${ref}-deny`, labels: ["selftest"], note: "Refused before signing: $0.01 is above the $0.005 limit" })).doc;
  const seal = await sealReceipt({ doc: deny, account: signer, rpcUrl });
  console.log(`sealed: ${seal.tx} block ${seal.blockNumber} ${seal.time}`);
  must((await verifySeal(deny, { tx: seal.tx, rpc: rpcUrl })).ok, "the refusal existed by the seal's block");
  must(!(await verifySeal(allowed, { tx: seal.tx, rpc: rpcUrl })).ok, "the same transaction does not date another receipt");
  const alone = await compareReceipts({ decision: deny, rpc: rpcUrl });
  must(alone.ok && alone.nonce.used === false, "no payment with the refused nonce settled", alone);
  save("denied-decision.json", deny);
  save("denied-decision-seal.json", seal);
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  server.close();
}
