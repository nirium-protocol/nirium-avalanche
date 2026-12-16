#!/usr/bin/env node
// verify-evm-receipt.mjs - command line for the EVM receipt verifier.
//
// Usage:
//   node verify-evm-receipt.mjs <binding.json> [--no-sig] [--require-pq] [--rpc <url>]
//                               [--seller-receipt <seller.json>] [--response-body <file>] [--json]
//   --seller-receipt and --response-body check record.seller and record.response against what you
//   have (docs/receipt-extensions-v1.md); without them those fields are reported as not checked.
//
// Every check lives in verify-evm-core.mjs, the same file verifyReceipt() and the browser run.
// This file only reads the receipt, prints the checks and sets the exit code:
// 0 = every check passed, 1 = at least one failed, 2 = bad input.

import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { verifyBinding } from "./verify-evm-core.mjs";

export * from "./verify-evm-core.mjs";

async function main() {
  const args = process.argv.slice(2);
  const valueFlags = ["--rpc", "--seller-receipt", "--response-body"];
  const valueOf = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  const isValue = (i) => valueFlags.some((f) => args[i - 1] === f);
  const file = args.find((a, i) => !a.startsWith("--") && !isValue(i));
  if (!file) { console.error("usage: node verify-evm-receipt.mjs <binding.json> [--no-sig] [--require-pq] [--rpc url] [--seller-receipt seller.json] [--response-body file] [--json]"); process.exit(2); }
  const opts = { requireSig: !args.includes("--no-sig"), requirePq: args.includes("--require-pq"), rpc: valueOf("--rpc") };
  try {
    if (valueOf("--seller-receipt")) opts.sellerReceipt = JSON.parse(readFileSync(valueOf("--seller-receipt"), "utf8"));
    if (valueOf("--response-body")) opts.responseBody = new Uint8Array(readFileSync(valueOf("--response-body")));
  } catch (e) { console.error(`bad --seller-receipt or --response-body file: ${e.message}`); process.exit(2); }
  let doc;
  try { doc = JSON.parse(readFileSync(file, "utf8")); } catch (e) { console.error(`bad binding file: ${e.message}`); process.exit(2); }
  let res;
  try { res = await verifyBinding(doc, opts); } catch (e) { console.error(`bad input: ${e.message}`); process.exit(2); }
  if (args.includes("--json")) console.log(JSON.stringify(res, null, 2));
  else {
    for (const c of res.checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.detail ? "  [" + c.detail + "]" : ""}`);
    console.log(res.ok ? "RESULT: VALID" : "RESULT: INVALID");
  }
  process.exit(res.ok ? 0 : 1);
}

// Run main() when executed directly, including through the npm bin symlink: compare real paths,
// or a symlinked call would skip main() and exit 0 without checking anything.
const invokedPath = (() => { try { return realpathSync(process.argv[1]); } catch { return undefined; } })();
if (invokedPath && realpathSync(fileURLToPath(import.meta.url)) === invokedPath) main();
