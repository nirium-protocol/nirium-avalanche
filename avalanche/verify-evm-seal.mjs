// verify-evm-seal.mjs - a ledger date for a receipt. Browser-safe, read-only.
//
// A seal is an ordinary transaction whose input is exactly the UTF-8 text of the statement the
// receipt signs, "nirium-audit-v1:<content_sha256>". No contract and no new field in the receipt:
// the seal is named apart, by its transaction hash, so the receipt's bytes and CID do not change.
//
// What it shows: the record already existed when that block was produced. What it does not show:
// when the record was first written, or that it is true. It matters most for a refusal, which has no
// payment on chain to date it.

import { createPublicClient, http, stringToHex, isAddressEqual } from "viem";
import { STATEMENT_PREFIX, contentSha256, chainOf, isText } from "./verify-evm-core.mjs";

const HASH = /^[0-9a-f]{64}$/;

/** The transaction input that seals a receipt. */
export function sealInput(contentSha) {
  if (!HASH.test(String(contentSha))) throw new Error("seal: content_sha256 must be 64 lowercase hex characters");
  return stringToHex(STATEMENT_PREFIX + contentSha);
}

/**
 * Checks that transaction `tx` seals this receipt. It does NOT check the receipt itself: run
 * verifyBinding or verifyDecision for that.
 * @param {object} doc a payment or decision receipt
 * @param {object} o { tx, network = doc.network, rpc, record (for a hash-only decision receipt) }
 * @returns {Promise<{ ok, checks, seal: null | { tx, network, from, byPayer, blockNumber, timestamp, time } }>}
 */
export async function verifySeal(doc, { tx, network = doc?.network, rpc, record = doc?.record } = {}) {
  const checks = [];
  const add = (name, ok, detail = "") => { checks.push({ name, ok: !!ok, detail }); return !!ok; };
  const done = (seal = null) => ({ ok: checks.every((c) => c.ok), checks, seal });

  if (!add("seal: content_sha256 is 64 hex", isText(doc?.content_sha256, HASH))) return done();
  if (record !== undefined) {
    let computed;
    try { computed = contentSha256(record); } catch (e) { computed = `(${e.message})`; }
    add("seal: content_sha256 == sha256(canonical(record))", computed === doc.content_sha256, `computed=${computed}`);
  }
  if (!add("seal: tx is a 0x 32-byte hash", /^0x[0-9a-fA-F]{64}$/.test(String(tx)), String(tx))) return done();
  let chain;
  try { chain = chainOf(network); } catch (e) { add("seal: network supported", false, e.message); return done(); }

  const client = createPublicClient({ chain, transport: http(rpc) });
  const chainId = await client.getChainId();
  if (!add("seal: network == eip155:<RPC chainId>", network === `eip155:${chainId}`, `rpc chainId=${chainId}`)) return done();
  const NOT_FOUND = new Set(["TransactionNotFoundError", "TransactionReceiptNotFoundError"]);
  let sent, receipt;
  try { [sent, receipt] = await Promise.all([client.getTransaction({ hash: tx }), client.getTransactionReceipt({ hash: tx })]); }
  catch (e) {
    if (!NOT_FOUND.has(e?.name)) throw e; // an RPC that does not answer is not a missing seal
    add("seal: tx found in a block", false, e.shortMessage || e.message);
    return done();
  }
  add("seal: tx status success (1)", receipt.status === "success", `status=${receipt.status} block=${receipt.blockNumber}`);
  const same = add("seal: tx input is exactly this receipt's statement", sent.input.toLowerCase() === sealInput(doc.content_sha256),
    `input is ${(sent.input.length - 2) / 2} bytes`);
  if (!same || receipt.status !== "success") return done();

  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  const payer = record?.payment?.from ?? record?.intent?.from ?? doc.agent?.key;
  let byPayer = false;
  try { byPayer = isAddressEqual(sent.from, payer); } catch {}
  const timestamp = Number(block.timestamp);
  const time = new Date(timestamp * 1000).toISOString();
  // Anyone may seal a receipt: the date is the block's either way. Who sent it is said, not judged.
  add(`seal: the record existed by ${time}`, true, `block ${receipt.blockNumber}, sent by ${sent.from} (${byPayer ? "the payer" : "not the payer"})`);
  return done({ tx, network, from: sent.from, byPayer, blockNumber: Number(receipt.blockNumber), timestamp, time });
}
