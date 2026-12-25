// verify-evm-core.mjs - read-only check of a Nirium EVM payment binding.
//
// The one verifier: the CLI (verify-evm-receipt.mjs), verifyReceipt() and the browser all run
// this file. It has no Node-only imports (no node:crypto, no fs), so it also runs in a browser:
// sha256 comes from viem (built on @noble/hashes).
//
// Format "nirium-payment-binding-v1" (fixed 26-nov-2026):
// {
//   "version": "nirium-payment-binding-v1",
//   "content_sha256": "<hex sha256 of canonical(record)>",
//   "record": {
//     "labels": ["selftest"],
//     "payment": {
//       "amount": "10000", "asset": "0x...", "decimals": 6,
//       "from": "0x..payer", "to": "0x..payTo", "tx": "0x..",
//       "locator": { "index": 17, "kind": "evm-log" },   // block-level log index
//       "network": "eip155:43113",
//       "x402": { "nonce": "0x..authNonce", "resource": "https://...", "scheme": "exact" }
//     },
//     "purpose": { "note": "...", "ref": "..." }
//   },
//   "agent": { "alg": "eip191-secp256k1", "key": "0x..payer",
//              "signature": "0x..", "statement": "nirium-audit-v1:<content_sha256>" },
//   "network": "eip155:43113"
// }
//
// canonical() = RFC 8785 (JCS), applied ONLY to `record`; values JCS cannot represent are refused.
// Optional fields inside `record` (payment.attempt, seller, response) are checked when present:
// docs/receipt-extensions-v1.md.
// --no-sig skips the `agent` block entirely (used for third-party txs we did
// not sign); the record hash and every on-chain check still run.
//
// Payers that are contract wallets (a Safe, for example) use alg "eip191-eip1271": the wallet itself
// is asked, with ERC-1271 isValidSignature, at the block of the payment. Not supported: wallets that
// are not deployed yet (ERC-6492).
// Not supported yet: seller-signed bindings (agent.key == payment.to) once that role exists.
//
// Optional "pq" block (post-quantum, ML-DSA-65): see verify-evm-pq.mjs. When present it is always
// checked; --require-pq (requirePq) also fails a receipt without one.
//
// No keys, no writes: only eth_chainId, eth_getTransactionReceipt and one eth_call each for `pq`
// and for a contract wallet's signature.

import {
  createPublicClient, http, decodeEventLog, parseAbi, getAddress,
  isAddressEqual, isHex, verifyMessage, hashMessage, sha256, stringToBytes,
} from "viem";
import { avalanche, avalancheFuji } from "viem/chains";
import { verifyPqSignature, checkPqRegistration, PQ_REGISTRY } from "./verify-evm-pq.mjs";
import { sellerSignerCheck } from "./verify-evm-seller.mjs";

export const VERSION = "nirium-payment-binding-v1";
export const STATEMENT_PREFIX = "nirium-audit-v1:";
export const EOA_ALG = "eip191-secp256k1";
export const CONTRACT_WALLET_ALG = "eip191-eip1271";
// Read as the whole 32-byte word, as USDC does: a contract that echoes the call starts with the same 4 bytes.
const ERC1271_ABI = parseAbi(["function isValidSignature(bytes32 hash, bytes signature) view returns (bytes32)"]);
const ERC1271_MAGIC = "0x1626ba7e".padEnd(66, "0");

const CHAINS = {
  "eip155:43114": { chain: avalanche, usdc: "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E" },
  "eip155:43113": { chain: avalancheFuji, usdc: "0x5425890298aed601595a70AB815c96711a31Bc65" },
};

const netOf = (network) => {
  if (typeof network !== "string" || !Object.hasOwn(CHAINS, network)) throw new Error(`unsupported network ${network}`);
  return CHAINS[network];
};
/** The viem chain of a supported CAIP-2 network; throws on any other. */
export function chainOf(network) {
  return netOf(network).chain;
}

const ABI = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
]);

// RFC 8785 (JCS) for the values a receipt holds: keys sorted by UTF-16 code units, no whitespace,
// numbers and strings as ECMAScript JSON.stringify writes them. Anything JCS cannot represent is
// refused instead of guessed (docs/receipt-extensions-v1.md, section 1): a non-finite number, a
// lone surrogate, undefined inside an array (or an array hole), a function, a symbol, a bigint,
// an object that is not a plain object. An object property whose value is undefined is left out,
// as JSON.stringify does.
const LONE_SURROGATE = /\p{Cs}/u;
const refuseCanonical = (why) => { throw new TypeError(`canonical: ${why}`); };
export function canonicalize(v) {
  if (v === null) return "null";
  switch (typeof v) {
    case "boolean": return v ? "true" : "false";
    case "number": return Number.isFinite(v) ? JSON.stringify(v) : refuseCanonical(`${v} is not a finite number`);
    case "string": return LONE_SURROGATE.test(v) ? refuseCanonical("string has a lone surrogate") : JSON.stringify(v);
    case "object": break;
    default: return refuseCanonical(`a ${typeof v} cannot be in JSON`);
  }
  if (Array.isArray(v)) {
    const out = [];
    for (let i = 0; i < v.length; i++) {
      if (v[i] === undefined) refuseCanonical(`array item ${i} is undefined`);
      out.push(canonicalize(v[i]));
    }
    return "[" + out.join(",") + "]";
  }
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) refuseCanonical("only plain objects and arrays");
  return "{" + Object.keys(v).sort()
    .filter((k) => v[k] !== undefined)
    .map((k) => (LONE_SURROGATE.test(k) ? refuseCanonical("key has a lone surrogate") : JSON.stringify(k) + ":" + canonicalize(v[k])))
    .join(",") + "}";
}

/** sha256 of the UTF-8 bytes of a string, as lowercase hex without 0x. */
export function sha256Hex(s) {
  return sha256(stringToBytes(s)).slice(2);
}

/** sha256 of raw bytes, as lowercase hex without 0x. */
export function sha256BytesHex(bytes) {
  return sha256(bytes).slice(2);
}

export function contentSha256(record) {
  return sha256Hex(canonicalize(record));
}

/**
 * Why a JSON text can be read in two ways, or null. JSON.parse keeps the last of two equal keys and turns a
 * number too big for it into Infinity, so the file may show a person something other than what was signed.
 * I-JSON (RFC 7493), which JCS builds on, forbids both. For a text that JSON.parse already accepted.
 */
export function jsonAmbiguity(text) {
  const open = []; // the keys seen in each open object, null for an open array
  let expectKey = false;
  for (const [t] of text.matchAll(/"[^"\\]*(?:\\.[^"\\]*)*"?|-?\d[\d.eE+-]*|[{}[\],:]/g)) {
    if (t === "{") { open.push(new Set()); expectKey = true; }
    else if (t === "[") { open.push(null); expectKey = false; }
    else if (t === "}" || t === "]") { open.pop(); expectKey = false; }
    else if (t === ",") expectKey = !!open.at(-1);
    else if (t === ":") expectKey = false;
    else if (t[0] === '"') {
      if (!expectKey) continue;
      const key = JSON.parse(t), keys = open.at(-1);
      if (keys.has(key)) return `the key ${JSON.stringify(key)} appears twice in the same object`;
      keys.add(key);
    } else if (!Number.isFinite(Number(t))) return `the number ${t.slice(0, 40)} is too big to be read`;
  }
  return null;
}

const eqAddr = (a, b) => { try { return isAddressEqual(a, b); } catch { return false; } };

// The values a receipt is compared by, read exactly as the format writes them. BigInt("10000 "),
// BigInt("0x2710") and Number("7") all give a number, so a value in another form would match the
// chain while the file, and any page that shows it, say something else.
export const isText = (v, re) => typeof v === "string" && re.test(v);
const ADDRESS = [/^0x[0-9a-fA-F]{40}$/, "a 0x address"];
const BYTES32 = [/^0x[0-9a-fA-F]{64}$/, "0x and 64 hex characters"];
const FORMS = {
  amount: [/^(0|[1-9]\d*)$/, "a whole number of base units, as text"],
  asset: ADDRESS, from: ADDRESS, to: ADDRESS, nonce: BYTES32, tx: BYTES32,
  resource: [/^/, "text"],
};
/** The first of these fields that is not written as the format says, or null. It never quotes the file. */
export function formProblem(fields) {
  for (const [name, value] of Object.entries(fields)) {
    const [re, form] = FORMS[name];
    if (!isText(value, re)) return `${name} must be ${form}`;
  }
  return null;
}

/**
 * Why the RPC gave no answer (an HTTP error, a timeout, a busy node, a node without the state of that
 * block), or null when it did answer: "no such transaction" and a contract's revert are answers.
 * No answer is not a verdict on the receipt, so a check that got none carries `unchecked: true`.
 */
export function noAnswer(e) {
  const r = e?.walk?.((x) => /^(HttpRequest|RpcRequest|Timeout)Error$/.test(x?.name));
  if (!r || e.walk((x) => x?.name === "ExecutionRevertedError")) return null;
  return [r.shortMessage, r.status && `Status: ${r.status}`, r.details].filter(Boolean).join(" ");
}

// ---- Receipt extensions (docs/receipt-extensions-v1.md) ----------------------------------------
// Optional fields inside `record`, the same on every chain. Each one present is checked; a
// malformed one makes the receipt INVALID. None changes the version string.

const HEX64_RE = /^[0-9a-f]{64}$/;
const isStr = (v) => typeof v === "string" && v.length > 0;

// §2. One id for one payment attempt, shared by the decision receipt and the payment receipt.
// EVM values as both receipts write them: checksummed addresses, the EIP-3009 nonce in lowercase hex.
export const ATTEMPT_FIELDS = Object.freeze(["amount", "asset", "from", "network", "nonce", "resource", "to"]);
export function attemptOf(fields) {
  const picked = {};
  for (const k of ATTEMPT_FIELDS) {
    if (!isStr(fields?.[k])) throw new TypeError(`attempt: ${k} must be a non-empty string`);
    picked[k] = fields[k];
  }
  return contentSha256(picked);
}
/** attempt of a payment receipt's record.payment, or undefined when it names no paid URL ("unknown"). */
export function paymentAttemptOf(p) {
  if (!p?.x402 || !isStr(p.x402.resource) || p.x402.resource === "unknown") return undefined;
  return attemptOf({ amount: p.amount, asset: p.asset, from: p.from, network: p.network, nonce: p.x402.nonce, resource: p.x402.resource, to: p.to });
}

// §3. Refusal codes for a decision receipt: closed list, each with its outcome and evidence class.
export const DECISION_CODES = Object.freeze({
  ASSET_NOT_ALLOWED: Object.freeze({ outcomes: ["DENY"], evidence: "policy" }),
  PAYTO_NOT_ALLOWED: Object.freeze({ outcomes: ["DENY"], evidence: "policy" }),
  PAYTO_MISMATCH: Object.freeze({ outcomes: ["DENY"], evidence: "external" }),
  FEE_PAYER_NOT_ALLOWED: Object.freeze({ outcomes: ["DENY"], evidence: "policy" }),
  AMOUNT_OVER_LIMIT: Object.freeze({ outcomes: ["DENY"], evidence: "intent" }),
  NEEDS_APPROVAL: Object.freeze({ outcomes: ["WAIT"], evidence: "intent" }),
  OTHER: Object.freeze({ outcomes: ["DENY", "WAIT"], evidence: "policy" }),
});
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const HOST_RE = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
const onlyKeys = (o, allowed) => Object.keys(o).every((k) => allowed.includes(k));
const isPlain = (o) => o !== null && typeof o === "object" && !Array.isArray(o);

/** Why a decision's code/evidence pair is malformed, or null when it is fine. Used by producer and verifier. */
export function decisionCodeProblem(outcome, code, evidence) {
  if (code === undefined) return evidence === undefined ? null : "decision.evidence without decision.code";
  const spec = typeof code === "string" && Object.hasOwn(DECISION_CODES, code) ? DECISION_CODES[code] : null;
  if (!spec) return `unknown decision.code ${JSON.stringify(code)}`;
  if (!spec.outcomes.includes(outcome)) return `decision.code ${code} does not go with outcome ${outcome}`;
  if (code !== "PAYTO_MISMATCH") return evidence === undefined ? null : `decision.evidence only goes with PAYTO_MISMATCH, not ${code}`;
  if (!isPlain(evidence)) return "PAYTO_MISMATCH needs decision.evidence";
  if (!onlyKeys(evidence, ["check", "fetchedAt", "host", "source"])) return "decision.evidence has unknown fields";
  if (evidence.check !== "x402payto1") return `decision.evidence.check must be x402payto1, got ${JSON.stringify(evidence.check)}`;
  if (!isText(evidence.fetchedAt, ISO_UTC_RE) || Number.isNaN(Date.parse(evidence.fetchedAt))) return "decision.evidence.fetchedAt must be an ISO-8601 UTC time";
  if (!isText(evidence.host, HOST_RE)) return "decision.evidence.host must be a lowercase host name";
  if (evidence.source !== "dns" && evidence.source !== "site") return "decision.evidence.source must be dns or site";
  return null;
}

/** Checks of the extensions a decision record may carry (§2, §3). */
export function decisionExtensionChecks(record) {
  const checks = [];
  const add = (name, ok, detail = "") => checks.push({ name, ok: !!ok, detail });
  const i = record?.intent ?? {};
  if (i.attempt !== undefined) {
    let want = null;
    try { want = attemptOf(i); } catch (e) { add("intent.attempt == attempt(intent)", false, e.message); }
    if (want !== null) add("intent.attempt == attempt(intent)", i.attempt === want, `record=${i.attempt} computed=${want}`);
  }
  const d = record?.decision ?? {};
  if (d.code !== undefined || d.evidence !== undefined) {
    const problem = decisionCodeProblem(d.outcome, d.code, d.evidence);
    add(`decision.code ${d.code ?? "(none)"} is known and matches outcome ${d.outcome}`, problem === null, problem ?? "");
  }
  return checks;
}

function base64UrlToText(s) {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("not base64url");
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/**
 * The signed payload of an x402 Offer and Receipt receipt ({ format, payload?, signature }), or an
 * Error. Only reads it: who signed it is sellerSignerCheck (verify-evm-seller.mjs), when asked for.
 */
export function sellerReceiptPayload(receipt) {
  if (!isPlain(receipt)) return new Error("seller receipt is not an object");
  if (receipt.format === "eip712") return isPlain(receipt.payload) ? receipt.payload : new Error("eip712 receipt has no payload object");
  if (receipt.format === "jws") {
    const parts = typeof receipt.signature === "string" ? receipt.signature.split(".") : [];
    if (parts.length !== 3) return new Error("jws receipt signature is not a compact JWS");
    if (receipt.payload !== undefined) return new Error("jws receipt must not carry a separate payload");
    try {
      const text = base64UrlToText(parts[1]), payload = JSON.parse(text), problem = jsonAmbiguity(text);
      if (problem) return new Error(`jws payload: ${problem}`);
      return isPlain(payload) ? payload : new Error("jws payload is not an object");
    } catch (e) { return new Error(`jws payload unreadable (${e.message})`); }
  }
  return new Error(`seller receipt format must be jws or eip712, got ${JSON.stringify(receipt.format)}`);
}

/** What a seller's receipt says that contradicts this payment, as a list of strings (empty = consistent). */
export function sellerReceiptConflicts(payload, p) {
  const out = [];
  const resource = p.x402?.resource;
  if (payload.version !== 1) out.push(`payload.version ${JSON.stringify(payload.version)} is not 1`);
  if (payload.network !== p.network) out.push(`payload.network ${payload.network} != payment.network ${p.network}`);
  if (!eqAddr(payload.payer, p.from)) out.push(`payload.payer ${payload.payer} != payment.from ${p.from}`);
  if (isStr(resource) && resource !== "unknown" && payload.resourceUrl !== resource) out.push(`payload.resourceUrl ${payload.resourceUrl} != x402.resource ${resource}`);
  if (isStr(payload.transaction) && payload.transaction.toLowerCase() !== String(p.tx).toLowerCase()) out.push(`payload.transaction ${payload.transaction} != payment.tx ${p.tx}`);
  return out;
}

const bodyBytes = (b) => (typeof b === "string" ? stringToBytes(b) : b instanceof ArrayBuffer ? new Uint8Array(b) : b);

/**
 * Checks of the extensions a payment record may carry (§2, §4, §6).
 * @param {object} record
 * @param {object} [o] { sellerReceipt: the seller's receipt object, responseBody: bytes or string,
 *   sellerSigner: only says that the signer is checked apart (sellerSignatureChecks) }
 */
export function paymentExtensionChecks(record, { sellerReceipt, responseBody, sellerSigner } = {}) {
  const checks = [];
  const add = (name, ok, detail = "") => checks.push({ name, ok: !!ok, detail });
  const p = record?.payment ?? {};
  if (p.attempt !== undefined) {
    let want;
    try { want = paymentAttemptOf(p); } catch (e) { want = e; }
    if (want === undefined) add("payment.attempt == attempt(payment)", false, "attempt needs an x402 receipt that names its x402.resource");
    else if (want instanceof Error) add("payment.attempt == attempt(payment)", false, want.message);
    else add("payment.attempt == attempt(payment)", p.attempt === want, `record=${p.attempt} computed=${want}`);
  }

  const s = record?.seller;
  if (s !== undefined) {
    const shapeOk = isPlain(s) && onlyKeys(s, ["format", "sha256"]) && (s.format === "jws" || s.format === "eip712") && isText(s.sha256, HEX64_RE);
    add("seller is { format: jws|eip712, sha256: 64 hex }", shapeOk, JSON.stringify(s));
    add("seller goes with an x402 payment", p.x402 !== undefined);
    if (shapeOk && sellerReceipt === undefined) {
      add("seller receipt digest (NOT checked: the seller's receipt was not provided)", true, "present, not checked");
    } else if (shapeOk) {
      let digest = null;
      try { digest = contentSha256(sellerReceipt); } catch (e) { add("sha256(canonical(seller receipt)) == seller.sha256", false, e.message); }
      if (digest !== null) add("sha256(canonical(seller receipt)) == seller.sha256", digest === s.sha256, `computed=${digest}`);
      add("seller receipt format == seller.format", sellerReceipt?.format === s.format, `receipt=${sellerReceipt?.format}`);
      const payload = sellerReceiptPayload(sellerReceipt);
      const signer = sellerSigner === undefined ? " (seller signature NOT checked)" : "";
      if (payload instanceof Error) add("seller receipt payload readable", false, payload.message);
      else {
        const conflicts = sellerReceiptConflicts(payload, p);
        add(`seller receipt payload matches this payment${signer}`, conflicts.length === 0, conflicts.join("; "));
      }
    }
  }

  const r = record?.response;
  if (r !== undefined) {
    const shapeOk = isPlain(r) && onlyKeys(r, ["sha256"]) && isText(r.sha256, HEX64_RE);
    add("response is { sha256: 64 hex }", shapeOk, JSON.stringify(r));
    if (shapeOk && responseBody === undefined) add("response body hash (NOT checked: the body was not provided)", true, "present, not checked");
    else if (shapeOk) {
      const b = bodyBytes(responseBody);
      const ok = b instanceof Uint8Array;
      add("sha256(response body) == response.sha256", ok && sha256BytesHex(b) === r.sha256, ok ? `computed=${sha256BytesHex(b)}` : "body must be bytes or a string");
    }
  }
  return checks;
}

// Who signed the seller's receipt, only when the caller says which address it expects (§4).
async function sellerSignatureChecks(record, { sellerReceipt, sellerSigner }) {
  if (sellerSigner === undefined) return [];
  const missing = (why) => [{ name: "seller receipt signed by the expected address", ok: false, detail: why }];
  if (record?.seller === undefined) return missing("this receipt does not bind a seller's receipt");
  if (sellerReceipt === undefined) return missing("the seller's receipt was not provided");
  return [await sellerSignerCheck(sellerReceipt, sellerSigner, record.payment?.to)];
}

// add(name, ok, detail, unchecked): unchecked marks a check that failed only because nothing answered it.
const adder = (checks) => (name, ok, detail = "", unchecked = false) => checks.push({ name, ok: !!ok, detail, ...(unchecked ? { unchecked: true } : {}) });

// Throws when the document lacks what any check needs; returns the parts the checks use.
function parseBinding(doc) {
  const p = doc?.record?.payment;
  if (!p) throw new Error("missing record.payment");
  for (const k of ["amount", "asset", "from", "to", "tx", "network"]) {
    if (p[k] === undefined || p[k] === null || p[k] === "") throw new Error(`missing record.payment.${k}`);
  }
  if (!p.locator || p.locator.index === undefined) throw new Error("missing record.payment.locator.index");
  if (!p.x402?.nonce) throw new Error("missing record.payment.x402.nonce");
  const net = netOf(p.network);
  const { nonce, resource = "unknown" } = p.x402;
  const problem = formProblem({ amount: p.amount, asset: p.asset, from: p.from, to: p.to, tx: p.tx, nonce, resource });
  if (problem) throw new Error(`record.payment: ${problem}`);
  if (!Number.isSafeInteger(p.locator.index) || p.locator.index < 0) throw new Error("record.payment.locator.index must be a whole number");
  return { p, net };
}

// Document-level consistency (no chain).
function documentChecks(doc, { p, net }, add) {
  add("version == nirium-payment-binding-v1", doc.version === VERSION, `version=${doc.version}`);
  add("network == record.payment.network", doc.network === p.network, `doc=${doc.network} payment=${p.network}`);
  add("locator.kind == evm-log", p.locator.kind === "evm-log", `kind=${p.locator.kind}`);
  let computed;
  try { computed = contentSha256(doc.record); } catch (e) { computed = `(${e.message})`; }
  add("content_sha256 == sha256(canonical(record))", doc.content_sha256 === computed,
    `doc=${doc.content_sha256} computed=${computed}`);
  add("asset is Circle USDC for this network", eqAddr(p.asset, net.usdc), `asset=${p.asset} expected=${net.usdc}`);
  add("decimals == 6", p.decimals === 6, `decimals=${p.decimals}`);
}

/**
 * Asks a contract wallet whether `signature` is its signature over `statement` (ERC-1271, over the
 * EIP-191 hash of the statement), with the state of `blockNumber`. A wallet can change its owners
 * later: reading the payment's block keeps an old receipt valid, and keeps an owner added afterwards
 * from signing for a payment made before. Returns { ok, detail }, with `unchecked: true` when the RPC
 * gave no answer; never throws.
 */
export async function contractWalletSignature(client, { wallet, statement, signature, blockNumber }) {
  if (!isHex(signature)) return { ok: false, detail: "agent.signature is not 0x hex" };
  const ask = (text) => client.readContract({
    address: wallet, abi: ERC1271_ABI, functionName: "isValidSignature",
    args: [hashMessage(text), signature], blockNumber,
  });
  try {
    const answer = await ask(statement);
    if (answer !== ERC1271_MAGIC) return { ok: false, detail: `the wallet answered ${answer} with its state at block ${blockNumber}` };
    // A contract that accepts the same signature for a text nobody signed accepts anything, so its yes says nothing.
    const control = await ask(`${statement} (not signed)`).catch((e) => { if (noAnswer(e) !== null) throw e; });
    if (control === ERC1271_MAGIC) return { ok: false, detail: `the wallet accepts this signature for any text (block ${blockNumber}), so it does not show who wrote this one` };
    return { ok: true, detail: `the wallet accepted it with its state at block ${blockNumber}` };
  } catch (e) {
    const why = noAnswer(e);
    if (why !== null) return { ok: false, unchecked: true, detail: `NOT checked: ${why} (block ${blockNumber})` };
    return { ok: false, detail: `${e.shortMessage || e.message} (block ${blockNumber})` };
  }
}

// Payer's signature: EIP-191 by an externally owned account, or by a contract wallet (ERC-1271).
// `chain` = { client, blockNumber } when the caller reads the chain; a contract wallet's signature
// cannot be checked without it, so it fails there instead of passing unchecked.
async function agentChecks(doc, p, requireSig, add, chain) {
  if (!requireSig) {
    add("agent signature (skipped: --no-sig)", true, "NOT checked");
  } else if (!isStr(doc.agent?.signature) || !isStr(doc.agent?.key) || !isStr(doc.agent?.statement)) {
    add("agent block present", false, "agent.key, agent.statement and agent.signature are required");
  } else {
    const a = doc.agent;
    const contract = a.alg === CONTRACT_WALLET_ALG;
    if (contract) add(`agent.alg == ${CONTRACT_WALLET_ALG} (the payer is a contract wallet)`, true);
    else add("agent.alg == eip191-secp256k1", a.alg === EOA_ALG, `alg=${a.alg}`);
    add("agent.statement == nirium-audit-v1:<content_sha256>", a.statement === STATEMENT_PREFIX + doc.content_sha256,
      `statement=${a.statement}`);
    add("agent.key == payment.from (payer signs)", eqAddr(a.key, p.from), `key=${a.key}`);
    if (contract) {
      const r = chain?.blockNumber !== undefined
        ? await contractWalletSignature(chain.client, { wallet: a.key, statement: a.statement, signature: a.signature, blockNumber: chain.blockNumber })
        : { ok: false, unchecked: true, detail: chain ? "NOT checked: payment tx not read" : "NOT checked: only the wallet's contract can answer; run the full check with an RPC" };
      add("ERC-1271 signature accepted by agent.key at the payment block", r.ok, r.detail, r.unchecked);
      return;
    }
    let valid = false;
    try { valid = await verifyMessage({ address: a.key, message: a.statement, signature: a.signature }); } catch {}
    add("EIP-191 signature by agent.key over agent.statement", valid);
  }
}

/**
 * The offline part of verifyBinding: format, canonical form, hash, payer signature, the `pq`
 * signature itself and the receipt extensions. Nothing on-chain is read, so the result says only
 * that the document is well-formed and signed; `scope: "document"` says so. The conformance
 * vectors (vectors/) run this. A receipt signed by a contract wallet fails here: its signature can
 * only be checked on chain (verifyBinding).
 * @param {object} doc
 * @param {object} [o] { requireSig = true, sellerReceipt, responseBody, sellerSigner }
 */
export async function verifyBindingDocument(doc, { requireSig = true, sellerReceipt, responseBody, sellerSigner } = {}) {
  const checks = [];
  const add = adder(checks);
  let parsed;
  try { parsed = parseBinding(doc); } catch (e) {
    add("document is well-formed", false, e.message);
    return { ok: false, scope: "document", checks };
  }
  documentChecks(doc, parsed, add);
  await agentChecks(doc, parsed.p, requireSig, add);
  if (Object.prototype.hasOwnProperty.call(doc, "pq")) {
    const sig = verifyPqSignature(doc.pq, doc.content_sha256);
    add("pq: ML-DSA-65 signature over nirium-audit-v1:<content_sha256>", sig.ok, sig.error ?? "NIST FIPS 204");
  }
  checks.push(...paymentExtensionChecks(doc.record, { sellerReceipt, responseBody, sellerSigner }));
  checks.push(...await sellerSignatureChecks(doc.record, { sellerReceipt, sellerSigner }));
  return { ok: checks.every((c) => c.ok), scope: "document", checks };
}

/**
 * Full check of a payment receipt: the document (verifyBindingDocument) and the transfer on chain.
 * @param {object} [o] { requireSig = true, requirePq = false, rpc, sellerReceipt, responseBody, sellerSigner }
 *   sellerSigner: "payTo" or a 0x address; the seller's EIP-712 receipt must be signed by it.
 * @returns {Promise<{ ok, checks, transfer }>} transfer: what the chain shows at the receipt's log
 *   ({ from, to, value, asset, blockNumber, nonceUsed }), or null when there is no such transfer.
 *   When every check that is not ok has `unchecked: true`, the RPC did not answer: that is no verdict.
 */
export async function verifyBinding(doc, { requireSig = true, requirePq = false, rpc, sellerReceipt, responseBody, sellerSigner } = {}) {
  const checks = [];
  let transfer = null;
  const add = adder(checks);

  const parsed = parseBinding(doc);
  const { p, net } = parsed;
  documentChecks(doc, parsed, add);

  // Chain.
  const client = createPublicClient({ chain: net.chain, transport: http(rpc) });
  const chainId = await client.getChainId();
  add("network == eip155:<RPC chainId>", p.network === `eip155:${chainId}`, `rpc chainId=${chainId}`);

  let receipt = null;
  try {
    receipt = await client.getTransactionReceipt({ hash: p.tx });
  } catch (e) {
    const why = noAnswer(e);
    add("tx receipt found", false, why ?? (e.shortMessage || e.message), why !== null);
  }
  if (receipt) {
    add("tx status success (1)", receipt.status === "success", `status=${receipt.status} block=${receipt.blockNumber}`);

    const idx = p.locator.index;
    const amount = BigInt(p.amount);
    const log = receipt.logs.find((l) => l.logIndex === idx);
    if (!log) {
      add(`log ${idx} exists in tx`, false, `tx log indexes: ${receipt.logs.map((l) => l.logIndex).join(",")}`);
    } else {
      add(`log ${idx} emitted by asset`, eqAddr(log.address, p.asset), `emitter=${log.address}`);
      let ev = null;
      try { ev = decodeEventLog({ abi: ABI, data: log.data, topics: log.topics }); } catch {}
      const isTransfer = ev?.eventName === "Transfer";
      add(`log ${idx} is Transfer`, isTransfer, ev ? `event=${ev.eventName}` : "not decodable");
      if (isTransfer) {
        transfer = {
          from: getAddress(ev.args.from), to: getAddress(ev.args.to), value: ev.args.value.toString(),
          asset: getAddress(log.address), blockNumber: Number(receipt.blockNumber), nonceUsed: false,
        };
        add("Transfer.from == payment.from", eqAddr(ev.args.from, p.from), `log=${ev.args.from}`);
        add("Transfer.to == payment.to", eqAddr(ev.args.to, p.to), `log=${ev.args.to}`);
        add("Transfer.value == payment.amount", ev.args.value === amount, `log=${ev.args.value} record=${amount}`);
      }
    }

    const auths = receipt.logs
      .filter((l) => eqAddr(l.address, p.asset))
      .map((l) => { try { return decodeEventLog({ abi: ABI, data: l.data, topics: l.topics }); } catch { return null; } })
      .filter((e) => e?.eventName === "AuthorizationUsed");
    const match = auths.find((e) => eqAddr(e.args.authorizer, p.from)
      && e.args.nonce.toLowerCase() === p.x402.nonce.toLowerCase());
    if (transfer) transfer.nonceUsed = !!match && receipt.status === "success";
    add("AuthorizationUsed(payment.from, x402.nonce) in same tx", match,
      `found ${auths.length}: ${auths.map((e) => `${e.args.authorizer}/${e.args.nonce}`).join(" ; ") || "none"}`);
  }

  await agentChecks(doc, p, requireSig, add, { client, blockNumber: receipt?.blockNumber });

  // Post-quantum signature (optional unless requirePq): same statement as `agent`, key registered
  // by the payer in NiriumPqKeyRegistry in a block before the payment.
  const hasPq = Object.prototype.hasOwnProperty.call(doc, "pq");
  if (requirePq && !hasPq) {
    add("pq block present (--require-pq)", false, "this receipt has no post-quantum signature");
  } else if (hasPq) {
    const sig = verifyPqSignature(doc.pq, doc.content_sha256);
    add("pq: ML-DSA-65 signature over nirium-audit-v1:<content_sha256>", sig.ok, sig.error ?? "NIST FIPS 204");
    if (!PQ_REGISTRY[p.network]) {
      add("pq: key registered by the payer before the payment", false, `no NiriumPqKeyRegistry on ${p.network} yet`);
    } else if (!receipt) {
      add("pq: key registered by the payer before the payment", false, "NOT checked: payment tx not read", true);
    } else {
      let reg = null;
      try { reg = await checkPqRegistration(client, p.network, p.from, doc.pq.key, receipt.blockNumber); }
      catch (e) { const why = noAnswer(e); add("pq: key registered by the payer before the payment", false, why ?? (e.shortMessage || e.message), why !== null); }
      if (reg) {
        const r = reg.registration;
        const detail = {
          "registered-before": `registry ${r?.registry} block ${r?.blockNumber} < payment block ${receipt.blockNumber}`,
          "registered-after": `registered in block ${r?.blockNumber}, not before the payment (block ${receipt.blockNumber})`,
          "other-key": `the payer registered a different key (${r?.keyId})`,
          "not-registered": "the payer never registered a post-quantum key",
        }[reg.status];
        add("pq: key registered by the payer before the payment", reg.status === "registered-before", detail);
      }
    }
  }

  checks.push(...paymentExtensionChecks(doc.record, { sellerReceipt, responseBody, sellerSigner }));
  checks.push(...await sellerSignatureChecks(doc.record, { sellerReceipt, sellerSigner }));
  return { ok: checks.every((c) => c.ok), checks, transfer };
}
