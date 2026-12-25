// The result as a drawing of the mechanism: what the receipt declares on one side, what the chain
// shows on the other, and one link per thing that must match, each decided by the verifier's own
// checks (never by this file). Also the edits a visitor can make to a real receipt to watch a link
// break, re-checked with the same verifier.
import type { Check } from "nirium-avalanche/verify";
import { pqKeyId, base64ToBytes, bytesToBase64 } from "nirium-avalanche/verify/pq";
import { formatUnits, type TxView } from "./chain.ts";
import { asText, stateOf, type CheckState } from "./receipt.ts";

export type LinkKey = "content" | "payer" | "amount" | "destination" | "reference" | "where" | "pqsig" | "pqkey";
export type Link = { key: LinkKey; receipt: string; chain: string | null; ok: boolean; state: CheckState; failed: string | null };

/** Which verifier checks decide each link. A link passes only if every one of its checks ran and passed. */
const DECIDED_BY: Record<LinkKey, RegExp[]> = {
  content: [/^content_sha256 /, /^agent\.statement /],
  payer: [/^agent block|^agent\.alg /, /^agent\.key /, /^(EIP-191|ERC-1271) signature/, /^Transfer\.from /],
  amount: [/^Transfer\.value /, /^log \d+ emitted by asset/, /^asset is /, /^decimals /],
  destination: [/^Transfer\.to /],
  reference: [/^AuthorizationUsed/],
  where: [/^network == eip155:/, /^tx receipt found|^tx status/, /^log \d+ (exists|is Transfer)/],
  // Only when the receipt carries a post-quantum signature (ML-DSA-65).
  pqsig: [/^pq: ML-DSA-65 /],
  pqkey: [/^pq: key registered /],
};

const short = (v: unknown) => { const s = asText(v); return s.length > 16 ? `${s.slice(0, 6)}…${s.slice(-4)}` : s; };

export function links(doc: any, tx: TxView | null, checks: Check[]): Link[] {
  const p = doc.record.payment;
  const x = tx?.transfers.find((t) => t.logIndex === p.locator?.index) ?? null;
  // The payer can use several nonces in one transaction: show the one of this receipt when it is there.
  const used = tx?.nonces.filter((n) => n.authorizer.toLowerCase() === p.from.toLowerCase()) ?? [];
  const nonce = (used.find((n) => n.nonce === p.x402.nonce.toLowerCase()) ?? used[0])?.nonce ?? null;
  // USDC has 6 decimals, whatever the file says; a file that says something else is shown as it is.
  const usdc = (a: string) => `${formatUnits(a, 6)} USDC`;
  const pick = (key: LinkKey) => {
    const mine = checks.filter((c) => DECIDED_BY[key].some((r) => r.test(c.name)));
    const bad = mine.find((c) => stateOf(c) === "fail");
    if (bad) return { ok: false, state: "fail" as const, failed: bad.name };
    const ran = DECIDED_BY[key].every((r) => mine.some((c) => r.test(c.name) && c.ok));
    return ran ? { ok: true, state: "pass" as const, failed: null } : { ok: false, state: "unchecked" as const, failed: "not checked" };
  };
  return [
    // The content link is not on chain: its right side is the hash this browser computed.
    { key: "content", receipt: short(doc.content_sha256), chain: short(checks.find((c) => c.name.startsWith("content_sha256"))?.detail.match(/computed=(\w+)$/)?.[1] ?? ""), ...pick("content") },
    { key: "payer", receipt: short(doc.agent?.key ?? p.from), chain: x ? short(x.from) : null, ...pick("payer") },
    { key: "amount", receipt: p.decimals === 6 ? usdc(p.amount) : `${p.amount} (decimals ${short(p.decimals)})`, chain: x ? (x.usdc ? usdc(x.value) : `${x.value} (${short(x.token)})`) : null, ...pick("amount") },
    { key: "destination", receipt: short(p.to), chain: x ? short(x.to) : null, ...pick("destination") },
    { key: "reference", receipt: short(p.x402?.nonce ?? ""), chain: nonce ? short(nonce) : null, ...pick("reference") },
    { key: "where", receipt: short(p.tx), chain: tx ? `block ${tx.block}` : null, ...pick("where") },
    ...pqLinks(doc, checks, pick),
  ];
}

/** The two post-quantum links, only for a receipt with a `pq` block. */
function pqLinks(doc: any, checks: Check[], pick: (k: LinkKey) => Pick<Link, "ok" | "state" | "failed">): Link[] {
  if (!doc.pq) return [];
  let keyId = "";
  try { keyId = pqKeyId(doc.pq.key); } catch { keyId = ""; }
  const reg = checks.find((c) => c.name.startsWith("pq: key registered"))?.detail.match(/block (\d+) </)?.[1];
  const sigOk = checks.find((c) => c.name.startsWith("pq: ML-DSA-65"))?.ok;
  return [
    { key: "pqsig", receipt: `ML-DSA-65 ${short(doc.pq.signature)}`, chain: sigOk === undefined ? null : sigOk ? "FIPS 204: valid" : "FIPS 204: invalid", ...pick("pqsig") },
    { key: "pqkey", receipt: short(keyId), chain: reg ? `block ${reg}` : null, ...pick("pqkey") },
  ];
}

export type Edit = "amount" | "destination" | "purpose" | "pq" | "owner";

/** A copy of the receipt with one field changed after it was signed. */
export function edit(doc: any, what: Edit): any {
  const d = structuredClone(doc);
  const p = d.record.payment;
  if (what === "amount") p.amount = String(BigInt(p.amount) * 10n);
  // Paid to someone else: here, the payer's own address.
  if (what === "destination") p.to = p.from;
  if (what === "purpose") d.record.purpose = { ...(d.record.purpose ?? {}), note: "Edited after it was signed" };
  // One byte of the post-quantum signature changed.
  if (what === "pq" && d.pq?.signature) {
    const sig = base64ToBytes(d.pq.signature, "pq.signature");
    sig[200] ^= 1;
    d.pq.signature = bytesToBase64(sig);
  }
  // A contract wallet's signature is one 65-byte signature per owner: the last owner's is removed.
  if (what === "owner" && signedByWallet(d)) d.agent.signature = d.agent.signature.slice(0, -130);
  return d;
}

/** Signed by a contract wallet with at least two owner signatures (a Safe, for example). */
export const signedByWallet = (doc: any): boolean =>
  doc?.agent?.alg === "eip191-eip1271" && asText(doc.agent.signature).length >= 2 + 2 * 130;

/**
 * A fetch that answers repeated identical RPC calls from memory, so the edits re-run the real
 * verifier against the chain answers already read, without asking the RPC again.
 */
export function cachingFetch(base: typeof fetch = fetch): typeof fetch {
  const seen = new Map<string, Promise<{ status: number; body: string }>>();
  return (async (url: RequestInfo | URL, init?: RequestInit) => {
    // The key leaves out the JSON-RPC id, which some clients (viem) change on every call; the
    // answer is handed back with the id of the request that asked.
    let rpc: { id?: unknown; method?: string; params?: unknown } | null = null;
    try { rpc = typeof init?.body === "string" ? JSON.parse(init.body) : null; } catch { rpc = null; }
    const key = `${String(url)} ${rpc?.method ? JSON.stringify([rpc.method, rpc.params]) : init?.body ?? ""}`;
    if (!seen.has(key)) {
      const pending = base(url, init).then(async (r) => ({ status: r.status, body: await r.text() }));
      seen.set(key, pending);
      pending.then((r) => { if (r.status !== 200) seen.delete(key); }, () => seen.delete(key));
    }
    const r = await seen.get(key)!;
    let body = r.body;
    if (rpc?.method) { try { body = JSON.stringify({ ...JSON.parse(r.body), id: rpc.id }); } catch { /* not JSON: as is */ } }
    return new Response(body, { status: r.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

/** Runs `fn` with `f` as the global fetch (the shared verifier calls fetch directly), then restores it. */
export async function withFetch<T>(f: typeof fetch, fn: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  globalThis.fetch = f;
  try { return await fn(); } finally { globalThis.fetch = real; }
}
