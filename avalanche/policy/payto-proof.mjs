// Payout proofs before signing (docs/receipt-extensions-v1.md, section 5).
//
// Checks that the payTo of a 402 is an address the seller publishes, following the draft x402
// Payout Proofs (version "x402payto1", https://github.com/x402-foundation/x402/issues/4320). Not a
// standard yet. A seller who publishes nothing is never blocked: only `mismatch` is a verdict.
//
// Sources, for the exact host of the paid URL:
//   DNS TXT at _x402-payto.<host>, through DNS over HTTPS (DNS decides when it has any proof);
//   https://<host>/.well-known/x402-payto.json, no redirects, at most 64 KB, at most 20 entries.
//
// Outcomes: verified | mismatch | forwarded | absent | malformed | unchecked. `history` is always
// "none" (this verifier keeps no history, so it never reports `held`). A forwarded list (relays) is
// read from the file and checked: valid | invalid | unproven-signer, reported as `forwardedList`.
// Limits of this version: the exact host only (no parent domains, no Public Suffix List, so a proof
// published only on a parent domain reads `absent`), no history (the hold is not applied).
// Signatures (EIP-191 for 0x addresses) are checked and reported, and never change the outcome. A 0x
// signature that recovers to another address is `unverifiable`: the address may be a contract wallet
// (ERC-1271), which needs a chain read this module does not do. Proofs of other families (Solana...)
// never match an EVM payTo, so their signatures are not read here (`unverifiable`).
//
// No Node-only APIs. fetch, the DNS resolver and the clock are injectable for tests.

import { recoverMessageAddress, stringToBytes } from "viem";

export const PAYTO_PROOF_VERSION = "x402payto1";
export const PAYTO_OUTCOMES = Object.freeze(["verified", "mismatch", "forwarded", "absent", "malformed", "unchecked"]);
const MAX_FILE_BYTES = 64 * 1024;
const MAX_ENTRIES = 20;
const NAMESPACE_RE = /^[-a-z0-9]{3,8}$/;
const EVM_RE = /^0x[0-9a-fA-F]{40}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

const isEvm = (a) => EVM_RE.test(a);
export const sameAddress = (a, b) => (isEvm(a) && isEvm(b) ? a.toLowerCase() === b.toLowerCase() : a === b);

/** The chain family of the quote: the CAIP-2 namespace, else eip155 for a 0x address, else null (unknown). */
export function quoteFamily(payTo, network) {
  if (typeof network === "string" && network.includes(":")) return network.split(":")[0];
  return isEvm(payTo) ? "eip155" : null;
}

const proofFamily = (p) => p.namespace ?? (isEvm(p.address) ? "eip155" : null);

// One proof's namespace rules (shared by DNS `n` and file `namespace`). Returns an error string or null.
function namespaceProblem(address, namespace) {
  if (namespace === undefined) return null;
  if (!NAMESPACE_RE.test(namespace)) return `namespace ${JSON.stringify(namespace)} is not a CAIP-2 namespace`;
  if (namespace === "eip155" && !isEvm(address)) return "namespace eip155 on an address that is not 0x";
  return null;
}

/**
 * Parses one TXT record text (already joined and unquoted). Returns null when it is not an
 * x402payto1 record (ignored), { proof } or { malformed: reason }.
 */
export function parseTxtRecord(text) {
  const fields = {};
  for (const part of String(text).split(";")) {
    const i = part.indexOf("=");
    if (i < 0) { if (part.trim()) fields[part.trim().toLowerCase()] = ""; continue; }
    fields[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim();
  }
  if (fields.v !== PAYTO_PROOF_VERSION) return null;
  if (!fields.a) return { malformed: "record has no a=" };
  const ns = fields.n;
  const problem = namespaceProblem(fields.a, ns);
  if (problem) return { malformed: problem };
  if (fields.s && !fields.d) return { malformed: "s= without d=" };
  return { proof: { address: fields.a, namespace: ns, issued: fields.d || undefined, signature: fields.s || undefined } };
}

/** DNS-over-HTTPS answers print TXT data quoted (RFC 1035) or bare: returns the joined, unquoted text. */
export function normalizeTxtData(data) {
  const s = String(data).trim();
  if (!s.startsWith('"')) return s;
  // One pass, no backtracking: each quoted string is read once; an unterminated one is ignored.
  let out = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '"') continue;
    let j = i + 1;
    let part = "";
    for (; j < s.length && s[j] !== '"'; j++) {
      if (s[j] === "\\" && j + 1 < s.length) {
        const d = s.slice(j + 1, j + 4);
        if (/^\d{3}$/.test(d)) { part += String.fromCharCode(Number(d)); j += 3; }
        else { part += s[j + 1]; j += 1; }
      } else {
        part += s[j];
      }
    }
    if (j >= s.length) break;
    out += part;
    i = j;
  }
  return out;
}

/** Parses the well-known file body (already JSON-parsed). Returns { proofs, forwarded } or { malformed }. */
export function parsePayToFile(body, host) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return { malformed: "file is not a JSON object" };
  if (body.version !== 1) return { malformed: `file version ${JSON.stringify(body.version)} is not 1` };
  if (typeof body.domain !== "string" || body.domain.toLowerCase() !== host) return { malformed: `file domain ${JSON.stringify(body.domain)} is not ${host}` };
  if (!Array.isArray(body.payTo)) return { malformed: "file has no payTo list" };
  const proofs = [];
  for (const e of body.payTo.slice(0, MAX_ENTRIES)) {
    const entry = typeof e === "string" ? { address: e } : e;
    if (!entry || typeof entry.address !== "string" || !entry.address) return { malformed: "a payTo entry has no address" };
    const ns = entry.namespace ?? (typeof entry.network === "string" && entry.network.includes(":") ? entry.network.split(":")[0] : undefined);
    const problem = namespaceProblem(entry.address, ns);
    if (problem) return { malformed: problem };
    proofs.push({ address: entry.address, namespace: ns, issued: entry.issued, signature: entry.signature });
  }
  return { proofs, forwarded: body.forwarded, domain: body.domain.toLowerCase() };
}

const MAX_FORWARDED = 256;
const utf8Compare = (a, b) => {
  const x = stringToBytes(a), y = stringToBytes(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] - y[i];
  return x.length - y.length;
};

/** The message a forwarded list signs (spec section 4.4): 0x lower-cased, de-duplicated, sorted by UTF-8 bytes. */
export function forwardedListMessage(domain, issued, addresses) {
  const lines = [...new Set(addresses.map((a) => (isEvm(a) ? a.toLowerCase() : a)))].sort(utf8Compare);
  return `x402 payout forwarding\n\nDomain: ${domain.toLowerCase()}\nIssued: ${issued}\nForwarded:\n${lines.join("\n")}`;
}

/**
 * Status of a host's forwarded list: "valid" | "invalid" | "unproven-signer". `own` is the host's
 * proof set at the deciding level; only a 0x signer in it can sign the list (EIP-191).
 */
export async function forwardedListStatus(fwd, domain, own, now = Date.now()) {
  if (!fwd || typeof fwd !== "object" || !Array.isArray(fwd.addresses)) return "invalid";
  if (fwd.addresses.length > MAX_FORWARDED) return "invalid";
  if (!fwd.addresses.every((a) => typeof a === "string" && a.length > 0)) return "invalid";
  if (typeof fwd.signer !== "string" || !isEvm(fwd.signer)) return "invalid";
  if (!own.some((p) => sameAddress(p.address, fwd.signer))) return "unproven-signer";
  if (typeof fwd.signature !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(fwd.signature)) return "invalid";
  if (!DATE_RE.test(String(fwd.issued ?? "")) || Number.isNaN(Date.parse(`${fwd.issued}T00:00:00Z`))) return "invalid";
  if (Date.parse(`${fwd.issued}T00:00:00Z`) > now + DAY_MS) return "invalid";
  try {
    return (await evmRecover(forwardedListMessage(domain, fwd.issued, fwd.addresses), fwd.signature)) === fwd.signer.toLowerCase() ? "valid" : "invalid";
  } catch { return "invalid"; }
}

/** The message a payout proof signs (spec section 4). */
export function payToProofMessage(domain, address, issued) {
  const a = isEvm(address) ? address.toLowerCase() : address;
  return `x402 payout verification\n\nDomain: ${domain.toLowerCase()}\nPay-to: ${a}\nIssued: ${issued}`;
}

async function evmRecover(message, sigHex) {
  return (await recoverMessageAddress({ message, signature: sigHex })).toLowerCase();
}

/** "valid" | "invalid" | "unverifiable" | "none", for one proof. Never changes the outcome. */
export async function proofSignatureStatus(proof, domain, now = Date.now()) {
  if (!proof.signature) return "none";
  if (!DATE_RE.test(String(proof.issued ?? "")) || Number.isNaN(Date.parse(`${proof.issued}T00:00:00Z`))) return "invalid";
  if (Date.parse(`${proof.issued}T00:00:00Z`) > now + DAY_MS) return "invalid";
  if (!isEvm(proof.address)) return "unverifiable";
  if (!/^0x[0-9a-fA-F]{130}$/.test(proof.signature)) return "invalid";
  try {
    return (await evmRecover(payToProofMessage(domain, proof.address, proof.issued), proof.signature)) === proof.address.toLowerCase() ? "valid" : "unverifiable";
  } catch { return "invalid"; }
}

/**
 * The verdict from proofs already collected (no network; async only for signature recovery).
 * @param {object} i
 * @param {string} i.host     lowercase host of the paid URL
 * @param {string} i.payTo
 * @param {string|null} [i.network] CAIP-2 of the quote
 * @param {{status: "ok", records: string[]} | {status: "nxdomain"} | {status: "error", detail?: string}} i.dns
 * @param {{status: "ok", body: any} | {status: "absent", detail?: string} | {status: "error", detail?: string} | {status: "malformed", detail: string}} [i.file]
 * @param {number} [i.now] epoch ms, for the signature date rule
 */
export async function evaluatePayToProofs({ host, payTo, network = null, dns, file, now = Date.now() }) {
  const result = (outcome, extra = {}) => ({ outcome, host, history: "none", forwardedList: "none", ...extra });
  if (!dns || dns.status === "error") return result("unchecked", { detail: `DNS lookup inconclusive${dns?.detail ? ` (${dns.detail})` : ""}` });

  let list, source, domain;
  const parsed = dns.status === "ok" ? dns.records.map(parseTxtRecord).filter(Boolean) : [];
  const dnsProofs = parsed.filter((r) => r.proof).map((r) => r.proof);
  const parsedFile = file?.status === "ok" ? parsePayToFile(file.body, host) : null;
  if (dnsProofs.length) {
    list = dnsProofs; source = "dns"; domain = host;
  } else if (parsed.length) {
    return result("malformed", { source: "dns", detail: parsed.find((r) => r.malformed).malformed });
  } else {
    if (!file) return result("unchecked", { detail: "the well-known file was not fetched" });
    if (file.status === "error") return result("unchecked", { detail: `well-known file: ${file.detail ?? "fetch failed"}` });
    if (file.status === "absent") return result("absent", { detail: file.detail ?? "no proof published" });
    if (file.status === "malformed") return result("malformed", { source: "site", detail: file.detail });
    if (parsedFile.malformed) return result("malformed", { source: "site", detail: parsedFile.malformed });
    list = parsedFile.proofs; source = "site"; domain = parsedFile.domain;
  }

  // The host's forwarded list (relays) lives in the file, signed by a wallet proven at the deciding level.
  const fwd = parsedFile && !parsedFile.malformed && parsedFile.forwarded !== undefined ? parsedFile.forwarded : undefined;
  const forwardedList = fwd === undefined ? "none" : await forwardedListStatus(fwd, parsedFile.domain, list, now);

  const qf = quoteFamily(payTo, network);
  const counting = list.filter((p) => { const pf = proofFamily(p); return pf === null || qf === null || pf === qf; });
  if (!counting.length) return result("absent", { source, forwardedList, detail: "no proof in the payTo's chain family" });
  const match = counting.find((p) => sameAddress(p.address, payTo));
  if (match) {
    const signature = await proofSignatureStatus(match, domain, now);
    return result("verified", { source, level: signature === "valid" ? `${source}_signed` : source, issued: match.issued, signature, forwardedList });
  }
  if (forwardedList === "valid" && fwd.addresses.some((a) => sameAddress(a, payTo))) {
    return result("forwarded", { source, forwardedList, detail: "payTo is in the host's signed forwarded list (it pays it on someone's behalf)" });
  }
  return result("mismatch", { source, forwardedList, detail: `payTo is not among the ${counting.length} published address(es) in its family` });
}

/** DNS over HTTPS (JSON API). Returns the `dns` input of evaluatePayToProofs. */
export function dohResolver({ url = "https://cloudflare-dns.com/dns-query", fetch: f = globalThis.fetch } = {}) {
  return async (name, { signal } = {}) => {
    try {
      const res = await f(`${url}?name=${encodeURIComponent(name)}&type=TXT`, { headers: { accept: "application/dns-json" }, signal });
      if (!res.ok) return { status: "error", detail: `DoH HTTP ${res.status}` };
      const body = await res.json();
      const answers = Array.isArray(body.Answer) ? body.Answer : [];
      if (body.Status === 0) return { status: "ok", records: answers.filter((a) => a.type === 16).map((a) => normalizeTxtData(a.data)) };
      if (body.Status === 3) return answers.some((a) => a.type === 5) ? { status: "error", detail: "dangling CNAME (NXDOMAIN at its target)" } : { status: "nxdomain" };
      return { status: "error", detail: `DNS status ${body.Status}` };
    } catch (e) { return { status: "error", detail: e?.message ?? String(e) }; }
  };
}

async function readCapped(res) {
  const len = Number(res.headers?.get?.("content-length"));
  if (Number.isFinite(len) && len > MAX_FILE_BYTES) throw new Error(`file larger than ${MAX_FILE_BYTES} bytes`);
  if (res.body?.getReader) {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_FILE_BYTES) { try { await reader.cancel(); } catch {} throw new Error(`file larger than ${MAX_FILE_BYTES} bytes`); }
      chunks.push(value);
    }
    const all = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) { all.set(c, o); o += c.length; }
    return new TextDecoder().decode(all);
  }
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.length > MAX_FILE_BYTES) throw new Error(`file larger than ${MAX_FILE_BYTES} bytes`);
  return new TextDecoder().decode(buf);
}

/** Fetches https://<host>/.well-known/x402-payto.json. Returns the `file` input of evaluatePayToProofs. */
export async function fetchPayToFile(origin, { fetch: f = globalThis.fetch, signal } = {}) {
  let res;
  try {
    res = await f(`${origin}/.well-known/x402-payto.json`, { redirect: "manual", headers: { accept: "application/json" }, signal });
  } catch (e) { return { status: "error", detail: e?.message ?? String(e) }; }
  if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) return { status: "absent", detail: "redirect not followed" };
  if (res.status >= 500) return { status: "error", detail: `HTTP ${res.status}` };
  if (res.status !== 200) return { status: "absent", detail: `HTTP ${res.status}` };
  try {
    return { status: "ok", body: JSON.parse(await readCapped(res)) };
  } catch (e) { return { status: "malformed", detail: e?.message ?? String(e) }; }
}

/**
 * Checks the payTo of one 402 against the seller's payout proofs.
 * @param {{url: string, payTo: string, network?: string}} q
 * @param {object} [o] { fetch, resolveTxt, now, signal }
 * @returns {Promise<{outcome, host, history, source?, level?, issued?, signature?, detail?, fetchedAt}>}
 */
export async function checkPayToProof({ url, payTo, network }, { fetch: f = globalThis.fetch, resolveTxt, now = Date.now, signal } = {}) {
  let u;
  try { u = new URL(url); } catch { return { outcome: "unchecked", host: "", history: "none", detail: "the paid URL is not a URL", fetchedAt: new Date(now()).toISOString() }; }
  const host = u.hostname.toLowerCase();
  const fetchedAt = new Date(now()).toISOString();
  if (u.protocol !== "https:") return { outcome: "unchecked", host, history: "none", detail: "payout proofs are only read for https URLs", fetchedAt };
  const resolve = resolveTxt ?? dohResolver({ fetch: f });
  const dns = await resolve(`_x402-payto.${host}`, { signal });
  const file = dns.status === "error" ? undefined : await fetchPayToFile(`https://${u.host}`, { fetch: f, signal });
  return { ...(await evaluatePayToProofs({ host, payTo, network, dns, file, now: now() })), fetchedAt };
}
