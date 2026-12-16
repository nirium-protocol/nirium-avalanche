// sealReceipt(): gives a receipt a ledger date, with one transaction from the caller's own account.
//
//   const doc = (await bindDecision(refusal, { signer: account, ref: "order-42" })).doc;
//   const seal = await sealReceipt({ doc, account });             // { tx, time, ... }: keep seal.tx
//   const { ok } = await verifySeal(doc, { tx: seal.tx });
//
// The account sends 0 to itself, with the receipt's statement as the input, and pays its own gas.
// Nirium sends nothing and holds no key. The hash becomes public and tied to the sending address
// for good: seal only what may be linked to it. What a seal shows: ../verify-evm-seal.mjs.

import { createPublicClient, createWalletClient, http } from "viem";
import { contentSha256 } from "../verify-evm-core.mjs";
import { sealInput, verifySeal } from "../verify-evm-seal.mjs";
import { getNetwork } from "./networks.mjs";

export { sealInput, verifySeal };

/**
 * @param {object} o
 * @param {object} o.doc        a payment or decision receipt (a hash-only one works too)
 * @param {object} o.account    viem account that sends the transaction
 * @param {string} [o.network]  default doc.network
 * @param {string} [o.rpcUrl]
 * @param {boolean} [o.allowMainnet] a mainnet seal costs real gas: it needs true
 * @returns {Promise<{ tx, network, from, byPayer, blockNumber, timestamp, time }>}
 */
export async function sealReceipt({ doc, account, network = doc?.network, rpcUrl, allowMainnet = false } = {}) {
  const net = getNetwork(network);
  if (net.mainnet && allowMainnet !== true) throw new Error(`sealReceipt: ${network} is mainnet and costs real gas; pass allowMainnet: true`);
  if (!account || typeof account.signTransaction !== "function") throw new Error("sealReceipt: account must be a viem account that can send a transaction");
  if (doc?.record !== undefined && contentSha256(doc.record) !== doc.content_sha256) throw new Error("sealReceipt: content_sha256 is not the hash of this record");
  const data = sealInput(doc?.content_sha256);
  const pub = createPublicClient({ chain: net.chain, transport: http(rpcUrl) });
  const chainId = await pub.getChainId();
  if (`eip155:${chainId}` !== network) throw new Error(`RPC chainId ${chainId} does not match ${network}`);
  const wallet = createWalletClient({ chain: net.chain, account, transport: http(rpcUrl) });
  const tx = await wallet.sendTransaction({ to: account.address, value: 0n, data });
  // From here the transaction exists: every error names it, so nobody pays twice for one seal.
  try {
    const receipt = await pub.waitForTransactionReceipt({ hash: tx, timeout: 120_000, pollingInterval: 2_000 });
    if (receipt.status !== "success") throw new Error(`status ${receipt.status}`);
    const v = await verifySeal(doc, { tx, network, rpc: rpcUrl });
    if (!v.ok) throw new Error(v.checks.filter((c) => !c.ok).map((c) => `${c.name} ${c.detail}`).join("; "));
    return v.seal;
  } catch (e) { throw new Error(`sealReceipt: tx ${tx} was sent but not confirmed as a seal: ${e.shortMessage || e.message}. Check it with verifySeal before sending another.`); }
}
