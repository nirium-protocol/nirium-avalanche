// safeSigner(): pay with x402 and sign receipts from a Safe (a multi-owner contract wallet).
//
// USDC on Avalanche accepts an EIP-3009 payment from a contract wallet when the wallet confirms the
// signature through ERC-1271. A Safe does so when enough owners signed its own message, not the
// payment itself: one owner's plain signature, which is what an x402 client makes by default, is
// rejected. This signer makes the owners' signatures the Safe expects.
//
// The owners sign here, off chain; nothing is sent. Safe v1.3.0 or later with its default fallback
// handler. Owners must be ordinary accounts that sign EIP-712 (a viem account, for example).

import { concat, getAddress, hashMessage, hashTypedData } from "viem";
import { getNetwork } from "./networks.mjs";

const SAFE_MESSAGE = { SafeMessage: [{ name: "message", type: "bytes" }] };

/**
 * @param {object} o
 * @param {string} o.address  the Safe
 * @param {{address: string, signTypedData: Function}[]} o.owners  owners that sign, at least the Safe's threshold
 * @param {"eip155:43113"|"eip155:43114"} o.network
 * @returns {{address: string, contractWallet: true, signMessage: Function, signTypedData: Function}}
 *   for createX402Fetch({ signer }) and bindReceipt({ signer })
 */
export function safeSigner({ address, owners, network }) {
  const safe = getAddress(address);
  const chainId = getNetwork(network).chain.id;
  if (!Array.isArray(owners) || owners.length === 0) throw new Error("safeSigner: owners (at least the Safe's threshold) are required");
  for (const w of owners) if (typeof w?.signTypedData !== "function") throw new Error("safeSigner: each owner needs address and signTypedData()");
  // The Safe reads the signatures in ascending order of owner address and refuses a repeated one.
  const sorted = [...owners].sort((a, b) => (a.address.toLowerCase() < b.address.toLowerCase() ? -1 : 1));
  if (new Set(sorted.map((w) => w.address.toLowerCase())).size !== sorted.length) throw new Error("safeSigner: the same owner twice");
  const sign = async (hash) => {
    const typed = { domain: { chainId, verifyingContract: safe }, types: SAFE_MESSAGE, primaryType: "SafeMessage", message: { message: hash } };
    const parts = [];
    for (const w of sorted) parts.push(await w.signTypedData(typed));
    return concat(parts);
  };
  return {
    address: safe,
    contractWallet: true,
    signMessage: ({ message }) => sign(hashMessage(message)),
    signTypedData: (typedData) => sign(hashTypedData(typedData)),
  };
}
