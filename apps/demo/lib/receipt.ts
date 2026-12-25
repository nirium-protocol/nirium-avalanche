// Runs the same verifier as `npx -p nirium-avalanche nirium-verify-evm` (nirium-avalanche/verify, the shared core) on a
// receipt the visitor pasted, and sorts the result for the page. Nothing leaves the browser except
// the RPC calls the verifier makes to the receipt's own network.

import { verifyBinding, jsonAmbiguity, type Check } from "nirium-avalanche/verify";
import { extractCid } from "./ipfs.ts";
import { NETWORKS, HASH_RE, rpcFailureOf, type RpcFailure } from "./chain.ts";

export type Input =
  | { kind: "receipt"; doc: Record<string, any>; network: string }
  | { kind: "decision"; doc: Record<string, any>; network: string }
  | { kind: "hash"; hash: string }
  | { kind: "cid"; cid: string }
  | { kind: "foreign"; family: "stellar" | "svm" }
  | { kind: "invalid"; reason: InvalidReason };
export type InvalidReason = "not-json" | "ambiguous" | "not-a-receipt" | "unknown-network" | "unrecognized";

/** Decides what was pasted: a CID (or gateway URL), a transaction hash, or a receipt. The network
 *  comes from the receipt itself, never from the page. */
export function classify(text: string): Input {
  const t = text.trim();
  if (!t) return { kind: "invalid", reason: "unrecognized" };
  if (t.startsWith("{")) {
    return readDoc(t);
  }
  const cid = extractCid(t);
  if (cid) return { kind: "cid", cid };
  if (HASH_RE.test(t)) return { kind: "hash", hash: t.toLowerCase() };
  // A base58 Solana transaction signature.
  if (/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(t)) return { kind: "foreign", family: "svm" };
  return { kind: "invalid", reason: "unrecognized" };
}

/** The text of a file or of the field, as a receipt. One that can be read in two ways is not read at all. */
export function readDoc(text: string): Input {
  let doc: any;
  try { doc = JSON.parse(text); } catch { return { kind: "invalid", reason: "not-json" }; }
  return jsonAmbiguity(text) ? { kind: "invalid", reason: "ambiguous" } : classifyDoc(doc);
}

/** Any value of the file as text to show: a field that should be text can hold a list or an object. */
export const asText = (v: unknown): string => (typeof v === "string" ? v : v === undefined || v === null ? "" : JSON.stringify(v));

/** A parsed document: a receipt for this page's networks, one for another network, or neither. */
export function classifyDoc(doc: any): Input {
  const isDecision = doc?.version === "nirium-decision-v1";
  const network = isDecision ? doc.network : doc?.record?.payment?.network ?? doc?.network;
  const known = typeof network === "string" && Object.hasOwn(NETWORKS, network);
  if (typeof network === "string" && network.startsWith("stellar:")) return { kind: "foreign", family: "stellar" };
  if (typeof network === "string" && network.startsWith("solana:")) return { kind: "foreign", family: "svm" };
  // A decision receipt (what the payer's pre-sign policy decided, refusals included) has no
  // transfer to bind to: it is checked by its hash and the payer's signature.
  if (isDecision) return known ? { kind: "decision", doc, network } : { kind: "invalid", reason: "unknown-network" };
  if (typeof doc?.record?.payment?.network !== "string") return { kind: "invalid", reason: "not-a-receipt" };
  if (!known) return { kind: "invalid", reason: "unknown-network" };
  return { kind: "receipt", doc, network };
}

/** Where a receipt or transaction of another network can be checked. */
export const FOREIGN_URL = { stellar: "https://nirium.xyz/verify", svm: "https://nirium.xyz/solana/explorer" } as const;

export type Verdict =
  | { status: "valid" | "invalid"; checks: Check[] }
  | { status: "incomplete"; checks: Check[]; failure: RpcFailure }
  | { status: "rpc-error"; failure: RpcFailure }
  | { status: "bad-input"; message: string };

/** Why the RPC left this unchecked, or null when some check really failed (that is a verdict) or none did. */
export function unanswered(checks: { ok: boolean; detail?: string; unchecked?: boolean }[]): RpcFailure | null {
  const failed = checks.filter((c) => !c.ok);
  if (!failed.length || !failed.every((c) => c.unchecked)) return null;
  return rpcFailureOf(failed[0].detail) ?? "unreachable";
}

export async function verifyReceipt(doc: unknown): Promise<Verdict> {
  let res;
  try {
    res = await verifyBinding(doc);
  } catch (e) {
    const failure = rpcFailureOf(e);
    return failure ? { status: "rpc-error", failure } : { status: "bad-input", message: String((e as Error).message) };
  }
  const failure = unanswered(res.checks);
  if (failure) return { status: "incomplete", checks: res.checks, failure };
  return { status: res.ok ? "valid" : "invalid", checks: res.checks };
}

export type CheckState = "pass" | "fail" | "unchecked";

/** How a check is shown. Nothing that did not run is shown as passed, nor as failed: nobody answered, or the file it needs was not given. */
export const stateOf = (c: { name: string; ok: boolean; unchecked?: boolean }): CheckState =>
  c.ok ? (c.name.includes("(NOT checked:") ? "unchecked" : "pass") : c.unchecked ? "unchecked" : "fail";

/** Checks the chain answers, as opposed to checks of the receipt document on its own. */
export const isChainCheck = (name: string) => /chainId|^tx |^log |^Transfer\.|AuthorizationUsed|^ERC-1271 /.test(name);

/** Key for a plain-language reason (see i18n.ts), when a check has one. */
export function reasonKey(name: string): string | null {
  if (name.startsWith("content_sha256")) return "hash";
  if (name.startsWith("agent.statement")) return "statement";
  if (/^(EIP-191|ERC-1271) signature/.test(name)) return "signature";
  if (name.startsWith("agent.key")) return "signer";
  if (name.startsWith("agent block")) return "unsigned";
  if (name.startsWith("Transfer.value") || name.startsWith("decimals")) return "amount";
  if (name.startsWith("asset is")) return "token";
  if (name.startsWith("Transfer.to")) return "destination";
  if (name.startsWith("Transfer.from")) return "authority";
  if (name.startsWith("AuthorizationUsed")) return "nonce";
  if (/^tx (receipt found|status)/.test(name)) return "tx";
  if (/^log \d+ /.test(name)) return "index";
  if (name.startsWith("pq: ML-DSA-65")) return "pqsig";
  if (name.startsWith("pq: key registered")) return "pqkey";
  return null;
}
