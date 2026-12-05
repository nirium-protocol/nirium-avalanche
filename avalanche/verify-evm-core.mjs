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
// canonical() = keys sorted recursively, no whitespace, values as JSON.stringify
// writes them; applied ONLY to `record`.
// --no-sig skips the `agent` block entirely (used for third-party txs we did
// not sign); the record hash and every on-chain check still run.
//
// Not supported yet: payers that are smart wallets (ERC-1271/6492)
// need publicClient.verifyMessage instead of the standalone ECDSA verifyMessage.
// Not supported yet: seller-signed bindings (agent.key == payment.to) once that role exists.
//
// Optional "pq" block (post-quantum, ML-DSA-65): see verify-evm-pq.mjs. When present it is always
// checked; --require-pq (requirePq) also fails a receipt without one.
//
// No keys, no writes: only eth_chainId, eth_getTransactionReceipt and, for `pq`, one eth_call.

import {
  createPublicClient, http, decodeEventLog, parseAbi, getAddress,
  isAddressEqual, verifyMessage, sha256, stringToBytes,
} from "viem";
import { avalanche, avalancheFuji } from "viem/chains";
import { verifyPqSignature, checkPqRegistration, PQ_REGISTRY } from "./verify-evm-pq.mjs";

export const VERSION = "nirium-payment-binding-v1";
export const STATEMENT_PREFIX = "nirium-audit-v1:";

const CHAINS = {
  "eip155:43114": { chain: avalanche, usdc: "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E" },
  "eip155:43113": { chain: avalancheFuji, usdc: "0x5425890298aed601595a70AB815c96711a31Bc65" },
};

const ABI = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
]);

export function canonicalize(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(canonicalize).join(",") + "]";
  return "{" + Object.keys(v).sort()
    .filter((k) => v[k] !== undefined)
    .map((k) => JSON.stringify(k) + ":" + canonicalize(v[k])).join(",") + "}";
}

/** sha256 of the UTF-8 bytes of a string, as lowercase hex without 0x. */
export function sha256Hex(s) {
  return sha256(stringToBytes(s)).slice(2);
}

export function contentSha256(record) {
  return sha256Hex(canonicalize(record));
}

const eqAddr = (a, b) => { try { return isAddressEqual(a, b); } catch { return false; } };

export async function verifyBinding(doc, { requireSig = true, requirePq = false, rpc } = {}) {
  const checks = [];
  const add = (name, ok, detail = "") => checks.push({ name, ok: !!ok, detail });

  const p = doc?.record?.payment;
  if (!p) throw new Error("missing record.payment");
  for (const k of ["amount", "asset", "from", "to", "tx", "network"]) {
    if (p[k] === undefined || p[k] === null || p[k] === "") throw new Error(`missing record.payment.${k}`);
  }
  if (!p.locator || p.locator.index === undefined) throw new Error("missing record.payment.locator.index");
  if (!p.x402?.nonce) throw new Error("missing record.payment.x402.nonce");
  const net = CHAINS[p.network];
  if (!net) throw new Error(`unsupported network ${p.network}`);

  // Document-level consistency.
  add("version == nirium-payment-binding-v1", doc.version === VERSION, `version=${doc.version}`);
  add("network == record.payment.network", doc.network === p.network, `doc=${doc.network} payment=${p.network}`);
  add("locator.kind == evm-log", p.locator.kind === "evm-log", `kind=${p.locator.kind}`);
  const computed = contentSha256(doc.record);
  add("content_sha256 == sha256(canonical(record))", doc.content_sha256 === computed,
    `doc=${doc.content_sha256} computed=${computed}`);
  add("asset is Circle USDC for this network", eqAddr(p.asset, net.usdc), `asset=${p.asset} expected=${net.usdc}`);
  add("decimals == 6", p.decimals === 6, `decimals=${p.decimals}`);

  // Chain.
  const client = createPublicClient({ chain: net.chain, transport: http(rpc) });
  const chainId = await client.getChainId();
  add("network == eip155:<RPC chainId>", p.network === `eip155:${chainId}`, `rpc chainId=${chainId}`);

  let receipt = null;
  try {
    receipt = await client.getTransactionReceipt({ hash: p.tx });
  } catch (e) {
    add("tx receipt found", false, e.shortMessage || e.message);
  }
  if (receipt) {
    add("tx status success (1)", receipt.status === "success", `status=${receipt.status} block=${receipt.blockNumber}`);

    const idx = Number(p.locator.index);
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
      && e.args.nonce.toLowerCase() === String(p.x402.nonce).toLowerCase());
    add("AuthorizationUsed(payment.from, x402.nonce) in same tx", match,
      `found ${auths.length}: ${auths.map((e) => `${e.args.authorizer}/${e.args.nonce}`).join(" ; ") || "none"}`);
  }

  // Agent signature (payer).
  if (!requireSig) {
    add("agent signature (skipped: --no-sig)", true, "NOT checked");
  } else if (!doc.agent?.signature || !doc.agent?.key || !doc.agent?.statement) {
    add("agent block present", false, "agent.key, agent.statement and agent.signature are required");
  } else {
    const a = doc.agent;
    add("agent.alg == eip191-secp256k1", a.alg === "eip191-secp256k1", `alg=${a.alg}`);
    add("agent.statement == nirium-audit-v1:<content_sha256>", a.statement === STATEMENT_PREFIX + doc.content_sha256,
      `statement=${a.statement}`);
    add("agent.key == payment.from (payer signs)", eqAddr(a.key, p.from), `key=${a.key}`);
    let valid = false;
    try { valid = await verifyMessage({ address: a.key, message: a.statement, signature: a.signature }); } catch {}
    add("EIP-191 signature by agent.key over agent.statement", valid);
  }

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
      add("pq: key registered by the payer before the payment", false, "payment tx not found");
    } else {
      let reg = null;
      try { reg = await checkPqRegistration(client, p.network, p.from, doc.pq.key, receipt.blockNumber); }
      catch (e) { add("pq: key registered by the payer before the payment", false, e.shortMessage || e.message); }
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

  return { ok: checks.every((c) => c.ok), checks };
}
