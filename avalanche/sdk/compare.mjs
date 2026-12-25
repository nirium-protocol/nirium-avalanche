// compareReceipts(): what the payer's policy authorized, what was paid, and what differs.
//
// Input: a decision receipt and, if there is one, the payment receipt. Both are checked in full,
// then the authorized terms, the payment receipt and the transfer on chain are put side by side.
// It reports differences. It does not say who is right. Browser-safe, read-only.
//
// Two receipts belong together when payer, network, token and x402 nonce are the same: the nonce is
// what the payer's key authorizes once. The attempt id also covers amount, payTo and URL, so it would
// call a changed amount "another attempt" instead of showing it.

import { createPublicClient, http, parseAbi, isAddressEqual } from "viem";
import { verifyBinding, chainOf } from "../verify-evm-core.mjs";
import { verifyDecision } from "./decision.mjs";
import { NETWORKS } from "./networks.mjs";

const ABI = parseAbi(["function authorizationState(address authorizer, bytes32 nonce) view returns (bool)"]);
const addr = (a, b) => { try { return isAddressEqual(a, b); } catch { return false; } };
const low = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const same = (a, b) => String(a) === String(b);
/** Outcomes that let a payment be signed. Every other one refuses it. */
const PERMITS = new Set(["ALLOWED", "SIGNED"]);

/**
 * @param {object} o { decision, decisionRecord (for a hash-only decision), payment, rpc }
 * @returns {Promise<{
 *   ok,            // both documents verify, they belong together, nothing differs, no refusal was paid
 *   outcome,       // the decision's outcome
 *   permitted,     // whether that outcome lets a payment be signed
 *   related,       // null without a payment receipt
 *   unrelated,     // fields that make them two different payments
 *   rows,          // [{ field, authorized, receipt, onChain, same }]; null where that side does not say
 *   differences,   // names of the rows that differ
 *   paidDespiteRefusal,
 *   nonce,         // without a payment receipt: { used, block }, read from the USDC contract, or null when
 *                  // the decision names another token: then nothing says whether it was paid, and ok is false
 *   decision, payment // the full check of each: { ok, checks }
 * }>}
 */
export async function compareReceipts({ decision, decisionRecord, payment, rpc } = {}) {
  const d = await verifyDecision(decision, { record: decisionRecord });
  const intent = (decision?.record ?? decisionRecord)?.intent;
  const outcome = (decision?.record ?? decisionRecord)?.decision?.outcome;
  if (!intent) throw new Error("compareReceipts: the decision receipt is hash-only; pass its record as decisionRecord");
  const permitted = PERMITS.has(outcome);
  const out = { ok: false, outcome, permitted, related: null, unrelated: [], rows: [], differences: [], paidDespiteRefusal: false, nonce: null, decision: d, payment: null };

  if (!payment) {
    // authorizationState is true when the nonce was used OR cancelled by the payer: either way no
    // payment with this nonce can settle later. False means it has not settled up to this block.
    const chain = chainOf(intent.network);
    // Only Circle's contract is asked. The decision names the token, and any other contract may answer anything.
    if (!addr(intent.asset, NETWORKS[intent.network].usdc)) return out;
    const client = createPublicClient({ chain, transport: http(rpc) });
    const chainId = await client.getChainId();
    if (intent.network !== `eip155:${chainId}`) throw new Error(`RPC chainId ${chainId} does not match ${intent.network}`);
    const blockNumber = await client.getBlockNumber();
    const used = await client.readContract({ address: intent.asset, abi: ABI, functionName: "authorizationState", args: [intent.from, intent.nonce], blockNumber });
    out.nonce = { used, block: Number(blockNumber) };
    out.ok = d.ok && (permitted || !used);
    return out;
  }

  const v = await verifyBinding(payment, { rpc });
  out.payment = v;
  const p = payment.record.payment;
  const t = v.transfer ?? null;
  if (!low(intent.network, p.network)) out.unrelated.push("network");
  if (!addr(intent.from, p.from)) out.unrelated.push("from");
  if (!addr(intent.asset, p.asset)) out.unrelated.push("asset");
  if (!low(intent.nonce, p.x402?.nonce)) out.unrelated.push("nonce");
  out.related = out.unrelated.length === 0;
  if (!out.related) return out;

  const row = (field, authorized, receipt, onChain, eq) =>
    out.rows.push({ field, authorized, receipt, onChain, same: (receipt === null || eq(authorized, receipt)) && (onChain === null || eq(authorized, onChain)) });
  row("amount", intent.amount, p.amount, t ? t.value : null, same);
  row("payTo", intent.to, p.to, t ? t.to : null, addr);
  row("resource", intent.resource, p.x402.resource === "unknown" ? null : p.x402.resource, null, same);
  out.differences = out.rows.filter((r) => !r.same).map((r) => r.field);
  // Only a transfer really read on chain, with this nonce, counts as paid.
  out.paidDespiteRefusal = !permitted && !!t?.nonceUsed;
  out.ok = d.ok && v.ok && out.differences.length === 0 && !out.paidDespiteRefusal;
  return out;
}
