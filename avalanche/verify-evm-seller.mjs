// verify-evm-seller.mjs - who signed the seller's own x402 receipt (Offer and Receipt extension,
// EIP-712 format). Browser-safe: no Node-only imports, no network.
//
// An EIP-712 signature does not name its signer: recovering an altered receipt still yields SOME
// address. So "the signature is valid" says nothing on its own. The caller says which address it
// expects ("payTo", or one the seller publishes) and the check is that exactly that one signed.
// How an address is tied to a seller's site is the x402 spec's section 4.5.1, not this file.

import { recoverTypedDataAddress, getAddress, isAddressEqual } from "viem";

// Normative in the x402 spec (extension-offer-and-receipt.md, 3.2 and 5.3). chainId is always 1,
// whatever network the payment is on.
const DOMAIN = Object.freeze({ name: "x402 receipt", version: "1", chainId: 1 });
const TYPES = Object.freeze({
  Receipt: [
    { name: "version", type: "uint256" }, { name: "network", type: "string" },
    { name: "resourceUrl", type: "string" }, { name: "payer", type: "string" },
    { name: "issuedAt", type: "uint256" }, { name: "transaction", type: "string" },
  ],
});
const FIELDS = TYPES.Receipt.map((f) => f.name);

/**
 * The address that signed an EIP-712 seller receipt. Throws when the receipt cannot be read.
 * The payload is used exactly as sent; only `transaction`, when absent, is "" as the spec says.
 */
export async function recoverSellerSigner(receipt) {
  if (receipt?.format !== "eip712") throw new Error(`only eip712 seller receipts are checked here, got ${JSON.stringify(receipt?.format)}`);
  const p = receipt.payload;
  if (p === null || typeof p !== "object" || Array.isArray(p)) throw new Error("eip712 receipt has no payload object");
  const extra = Object.keys(p).filter((k) => !FIELDS.includes(k));
  if (extra.length) throw new Error(`payload has fields the signature does not cover: ${extra.join(", ")}`);
  if (p.version !== 1) throw new Error(`payload.version ${JSON.stringify(p.version)} is not 1`);
  if (!Number.isSafeInteger(p.issuedAt) || p.issuedAt < 0) throw new Error("payload.issuedAt is not a unix time in seconds");
  for (const k of ["network", "resourceUrl", "payer"]) if (typeof p[k] !== "string" || !p[k]) throw new Error(`payload.${k} must be a non-empty string`);
  if (p.transaction !== undefined && typeof p.transaction !== "string") throw new Error("payload.transaction must be a string");
  if (typeof receipt.signature !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(receipt.signature)) throw new Error("signature must be 65 bytes of 0x hex");
  return recoverTypedDataAddress({
    domain: DOMAIN, types: TYPES, primaryType: "Receipt",
    message: { ...p, version: BigInt(p.version), issuedAt: BigInt(p.issuedAt), transaction: p.transaction ?? "" },
    signature: receipt.signature,
  });
}

/**
 * One check: the seller's receipt was signed by the expected address.
 * @param {object} receipt the seller's receipt object
 * @param {string} expected "payTo" or a 0x address
 * @param {string} payTo record.payment.to
 */
export async function sellerSignerCheck(receipt, expected, payTo) {
  const name = expected === "payTo" ? "seller receipt signed by payment.to" : "seller receipt signed by the expected address";
  let want;
  try { want = getAddress(expected === "payTo" ? payTo : expected); }
  catch { return { name, ok: false, detail: `expected signer must be "payTo" or a 0x address, got ${JSON.stringify(expected)}` }; }
  try {
    const signer = await recoverSellerSigner(receipt);
    return { name, ok: isAddressEqual(signer, want), detail: `recovered=${signer} expected=${want}` };
  } catch (e) { return { name, ok: false, detail: e.shortMessage || e.message }; }
}
