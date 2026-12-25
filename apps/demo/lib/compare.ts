// The logic of the compare page: reads what was pasted, runs the library and names the result.
// Nothing leaves the browser except the read-only RPC calls to the receipts' own network.
import { compareReceipts, type Comparison } from "nirium-avalanche/compare";
import { verifySeal, type SealResult } from "nirium-avalanche/verify/seal";
import { classify, asText, unanswered } from "./receipt.ts";
import { HASH_RE, formatUnits, rpcFailureOf, type RpcFailure } from "./chain.ts";

export type CompareInput = { decision: string; payment: string; seal: string };
type PlainProblem = "not-a-decision" | "hash-only" | "not-a-payment" | "bad-seal" | "unknown-network" | "ambiguous";
export type Problem =
  | { kind: PlainProblem }
  | { kind: "rpc"; failure: RpcFailure }
  | { kind: "bad-input"; message: string };
export type VerdictKey = "unverified" | "unrelated" | "refusal-paid" | "differs" | "same" | "nonce-used" | "refusal-unpaid" | "no-payment" | "not-checked";
export type Parsed = { decision: any; payment: any | undefined; sealTx: string; network: string };
export type CompareResult = { verdict: VerdictKey; comparison: Comparison; seal: SealResult | null; sealTx: string; network: string };

export function readInputs(v: CompareInput): Parsed | { problem: Problem } {
  const no = (kind: PlainProblem) => ({ problem: { kind } as Problem });
  const d = classify(v.decision);
  if (d.kind === "invalid" && (d.reason === "unknown-network" || d.reason === "ambiguous")) return no(d.reason);
  if (d.kind !== "decision") return no("not-a-decision");
  if (!d.doc.record?.intent) return no("hash-only");
  let payment: any;
  if (v.payment.trim()) {
    const p = classify(v.payment);
    if (p.kind === "invalid" && (p.reason === "unknown-network" || p.reason === "ambiguous")) return no(p.reason);
    if (p.kind !== "receipt") return no("not-a-payment");
    payment = p.doc;
  }
  const sealTx = v.seal.trim();
  if (sealTx && !HASH_RE.test(sealTx)) return no("bad-seal");
  return { decision: d.doc, payment, sealTx, network: d.network };
}

/** One name for what the comparison shows. Order matters: a receipt that fails its own checks comes first. */
export function verdictOf(x: Comparison): VerdictKey {
  if (!x.decision.ok) return "unverified";
  if (x.related === false) return "unrelated";
  if (x.payment && !x.payment.ok) return "unverified";
  if (x.paidDespiteRefusal) return "refusal-paid";
  if (x.differences.length) return "differs";
  if (x.related) return "same";
  if (!x.nonce) return "not-checked";
  if (!x.permitted) return x.nonce.used ? "nonce-used" : "refusal-unpaid";
  return "no-payment";
}

/** The colour of a result: never the good one when the transaction given to date the decision does not date it. */
export function toneOf(verdict: VerdictKey, seal: { ok: boolean } | null): "valid" | "invalid" | "incomplete" {
  if (verdict === "differs" || verdict === "refusal-paid" || verdict === "unverified") return "invalid";
  if (verdict === "nonce-used" || verdict === "unrelated" || verdict === "not-checked") return "incomplete";
  return seal && !seal.ok ? "incomplete" : "valid";
}

/** A field that neither the payment receipt nor the chain states was not compared. */
export const rowState = (w: Comparison["rows"][number]) => (!w.same ? "differs" : w.receipt === null && w.onChain === null ? "unchecked" : "same");

export async function runCompare(p: Parsed): Promise<CompareResult | { problem: Problem }> {
  try {
    const [comparison, seal] = await Promise.all([
      compareReceipts({ decision: p.decision, payment: p.payment }),
      p.sealTx ? verifySeal(p.decision, { tx: p.sealTx }) : Promise.resolve(null),
    ]);
    const failure = comparison.decision.ok && comparison.related !== false ? unanswered(comparison.payment?.checks ?? []) : null;
    if (failure) return { problem: { kind: "rpc", failure } };
    return { verdict: verdictOf(comparison), comparison, seal, sealTx: p.sealTx, network: p.network };
  } catch (e) {
    const failure = rpcFailureOf(e);
    if (failure) return { problem: { kind: "rpc", failure } };
    return { problem: { kind: "bad-input", message: String((e as Error)?.message ?? e).split("\n")[0] } };
  }
}

/** USDC units for the amount; anything else as it is. */
export const shown = (field: string, value: unknown) => (field === "amount" && /^\d+$/.test(asText(value)) ? `${formatUnits(asText(value), 6)} USDC` : asText(value));
