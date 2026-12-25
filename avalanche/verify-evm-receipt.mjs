#!/usr/bin/env node
// verify-evm-receipt.mjs - command line for the EVM receipt verifier.
//
// Usage:
//   node verify-evm-receipt.mjs <receipt.json> [--no-sig] [--require-pq] [--rpc <url>]
//                               [--seller-receipt <seller.json>] [--seller-signer payTo|0x...]
//                               [--response-body <file>] [--seal <tx>] [--decision <decision.json>] [--json]
//   <receipt.json> is a payment receipt or a decision receipt.
//   --seller-receipt and --response-body check record.seller and record.response against what you
//   have (docs/receipt-extensions-v1.md); without them those fields are reported as not checked.
//   --seller-signer also checks who signed the seller's EIP-712 receipt.
//   --seal checks that a transaction dates this receipt (verify-evm-seal.mjs).
//   --decision puts what the policy authorized next to what this payment receipt and the chain show.
//   For a decision receipt, the payer's nonce is also read on chain: a refusal whose nonce was used fails.
//
// Every check lives in the modules verifyReceipt() and the browser run. This file only reads the
// files, prints the checks and sets the exit code:
// 0 = every check passed and nothing differs, 1 = something failed or differs, 2 = bad input, or
// NOT CHECKED: nothing failed, but at least one check got no answer.

import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { verifyBinding, noAnswer, jsonAmbiguity } from "./verify-evm-core.mjs";
import { verifySeal } from "./verify-evm-seal.mjs";
import { verifyDecision, DECISION_VERSION } from "./sdk/decision.mjs";
import { compareReceipts } from "./sdk/compare.mjs";

export * from "./verify-evm-core.mjs";

const USAGE = "usage: node verify-evm-receipt.mjs <receipt.json> [--no-sig] [--require-pq] [--rpc url] [--seller-receipt seller.json] [--seller-signer payTo|0x...] [--response-body file] [--seal tx] [--decision decision.json] [--json]";
const VALUE_FLAGS = ["--rpc", "--seller-receipt", "--seller-signer", "--response-body", "--seal", "--decision"];
const FLAGS = ["--no-sig", "--require-pq", "--json"];

// Anyone can write a receipt, so every line goes through here before it is printed: control characters,
// line breaks and marks that are invisible or change the direction of the text are shown as \uXXXX. A
// value stays on its own line and is not mistaken for a line of this program.
const NOT_PRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const MAX_LINE = 1000;
function printable(value, max = MAX_LINE) {
  const text = String(value).replace(NOT_PRINTABLE, (c) => c.split("").map((u) => `\\u${u.charCodeAt(0).toString(16).padStart(4, "0")}`).join(""));
  return text.length > max ? `${text.slice(0, max)}... (cut)` : text;
}
const print = (line) => console.log(printable(line));
const bad = (message, usage = "") => { console.error(printable(message) + usage); process.exit(2); };
const badUsage = (message) => bad(message, `\n${USAGE}`);

function parseArgs(argv) {
  const o = {};
  let file;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (VALUE_FLAGS.includes(a)) {
      if (argv[i + 1] === undefined || argv[i + 1].startsWith("--")) badUsage(`${a} needs a value`);
      o[a] = argv[++i];
    } else if (FLAGS.includes(a)) o[a] = true;
    else if (a.startsWith("--") || file !== undefined) badUsage(`unexpected argument ${a}`);
    else file = a;
  }
  if (file === undefined) bad(USAGE);
  return { file, o };
}
const readJson = (path, what) => {
  try {
    const text = readFileSync(path, "utf8"), doc = JSON.parse(text), problem = jsonAmbiguity(text);
    if (problem) throw new Error(problem);
    return doc;
  } catch (e) { return bad(`bad ${what} file: ${e.message}`); }
};

const printChecks = (checks) => { for (const c of checks) print(`${c.ok ? "PASS" : c.unchecked ? "NOT CHECKED" : "FAIL"}  ${c.name}${c.detail ? "  [" + c.detail + "]" : ""}`); };

function printComparison(c) {
  console.log("");
  print(`DECISION ${c.outcome}${c.permitted ? "" : " (refused: nothing was to be signed)"}`);
  if (c.related === null) {
    if (c.nonce) print(c.nonce.used ? `The nonce was used or cancelled on chain (read at block ${c.nonce.block}).` : `No payment with this nonce settled up to block ${c.nonce.block}.`);
    return;
  }
  if (!c.related) { print(`These receipts are about different payments (${c.unrelated.join(", ")} differ).`); return; }
  for (const r of c.rows) {
    print(`${r.same ? "SAME" : "DIFF"}  ${r.field}  authorized=${r.authorized}  receipt=${r.receipt ?? "(not stated)"}${r.field === "resource" ? "" : `  chain=${r.onChain ?? "(no transfer found)"}`}`);
  }
  if (c.paidDespiteRefusal) console.log("DIFF  the decision refused this payment and it settled on chain");
}

async function main() {
  const { file, o } = parseArgs(process.argv.slice(2));
  const doc = readJson(file, "receipt");
  const rpc = o["--rpc"];
  const isDecision = doc?.version === DECISION_VERSION;
  if (isDecision) {
    const not = ["--no-sig", "--require-pq", "--seller-receipt", "--seller-signer", "--response-body", "--decision"].filter((f) => o[f] !== undefined);
    if (not.length) bad(`${not.join(", ")}: only for a payment receipt`);
  }
  const opts = { requireSig: !o["--no-sig"], requirePq: !!o["--require-pq"], rpc, sellerSigner: o["--seller-signer"] };
  if (o["--seller-receipt"]) opts.sellerReceipt = readJson(o["--seller-receipt"], "--seller-receipt");
  if (o["--response-body"]) { try { opts.responseBody = new Uint8Array(readFileSync(o["--response-body"])); } catch (e) { bad(`bad --response-body file: ${e.message}`); } }
  const decision = o["--decision"] ? readJson(o["--decision"], "--decision") : undefined;

  const res = { ok: true, checks: [] };
  let differs = false;
  const take = (r, prefix = "") => { res.ok &&= r.ok; res.checks.push(...r.checks.map((c) => (prefix ? { ...c, name: prefix + c.name } : c))); };
  try {
    if (isDecision) {
      take(await verifyDecision(doc));
      // A hash-only decision names no nonce: there is nothing to look up.
      if (doc.record) {
        const c = res.comparison = await compareReceipts({ decision: doc, rpc });
        if (c.nonce) differs = !c.ok;
        else take({ ok: false, checks: [{ name: "the nonce was looked up in the USDC contract", ok: false, detail: "NOT checked: the decision names another token", unchecked: true }] });
      }
    } else take(await verifyBinding(doc, opts));
    if (decision) {
      res.comparison = await compareReceipts({ decision, payment: doc, rpc });
      take(res.comparison.decision, "decision: ");
      differs = res.comparison.related !== true || res.comparison.differences.length > 0 || res.comparison.paidDespiteRefusal;
    }
    if (o["--seal"]) { const s = await verifySeal(doc, { tx: o["--seal"], rpc }); take(s); res.seal = s.seal; }
  } catch (e) {
    const why = noAnswer(e);
    if (why === null) bad(`bad input: ${e.message}`);
    take({ ok: false, checks: [{ name: "the RPC answered", ok: false, detail: why, unchecked: true }] });
  }
  res.ok &&= !differs;
  // One check that really failed is a verdict, whatever was left unanswered.
  const notChecked = !res.ok && !differs && res.checks.every((c) => c.ok || c.unchecked);

  // The same JSON value: only how the invisible characters inside its strings are written changes.
  if (o["--json"]) console.log(JSON.stringify(res, null, 2).split("\n").map((l) => printable(l, Infinity)).join("\n"));
  else {
    printChecks(res.checks);
    if (res.comparison && !notChecked) printComparison(res.comparison);
    console.log(`RESULT: ${res.ok ? "VALID" : notChecked ? "NOT CHECKED" : "INVALID"}`);
  }
  process.exit(res.ok ? 0 : notChecked ? 2 : 1);
}

// Run main() when executed directly, including through the npm bin symlink: compare real paths,
// or a symlinked call would skip main() and exit 0 without checking anything.
const invokedPath = (() => { try { return realpathSync(process.argv[1]); } catch { return undefined; } })();
if (invokedPath && realpathSync(fileURLToPath(import.meta.url)) === invokedPath) main();
