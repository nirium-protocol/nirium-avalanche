// A small reference policy engine, for demos and tests. Real deployments plug in their own.
//
// Rules, checked against what is actually about to be signed (context.authorization):
//   - the token must be in `allowAssets` (if given),                      DENY ASSET_NOT_ALLOWED
//   - the destination must be in `allowPayTo` (if given),                 DENY PAYTO_NOT_ALLOWED
//   - amount > `maxAmount` gives DENY,                                    DENY AMOUNT_OVER_LIMIT
//   - with `payToProof`, the payTo must not contradict the seller's published payout proofs
//     (policy/payto-proof.mjs): a `mismatch` gives                        DENY PAYTO_MISMATCH
//     with `evidence` (what was read, where, when); every other outcome lets the next rule decide,
//   - amount > `approvalAbove` (and <= maxAmount) gives WAIT: a person has to approve it,
//                                                                         WAIT NEEDS_APPROVAL
//   - anything else gives ALLOW, bound to this authorization, valid for `ttlMs`.
// The codes are the closed list of docs/receipt-extensions-v1.md, section 3; a decision receipt
// (sdk/decision.mjs) records them.

import { getAddress } from "viem";
import { checkPayToProof } from "./payto-proof.mjs";

/**
 * @param {object} cfg
 * @param {boolean|object} [cfg.payToProof] off by default. true, or { fetch, resolveTxt, now } for
 *   checkPayToProof, to read the seller's payout proofs (DNS over HTTPS and its well-known file)
 *   before each payment. Every DENY/WAIT/ALLOW then carries `payToProof` with what was found.
 */
export function createRulesPolicy({
  maxAmount, approvalAbove, allowPayTo, allowAssets, ttlMs = 30_000, policyVersion = "rules-v1",
  now = Date.now, onDecision, payToProof = false,
} = {}) {
  if (maxAmount === undefined) throw new Error("createRulesPolicy: maxAmount (atomic units) is required");
  const max = BigInt(maxAmount);
  const approval = approvalAbove === undefined ? undefined : BigInt(approvalAbove);
  const payTo = allowPayTo ? new Set(allowPayTo.map((a) => getAddress(a))) : undefined;
  const assets = allowAssets ? new Set(allowAssets.map((a) => getAddress(a))) : undefined;
  const proofOpts = payToProof === true ? {} : payToProof || null;

  return {
    now,
    onDecision,
    async evaluate(ctx, { signal } = {}) {
      const a = ctx.authorization;
      const amount = BigInt(a.amount);
      if (assets && !assets.has(getAddress(a.verifyingContract))) return { decision: "DENY", code: "ASSET_NOT_ALLOWED", reason: "token not allowed", policyVersion };
      if (payTo && !payTo.has(getAddress(a.to))) return { decision: "DENY", code: "PAYTO_NOT_ALLOWED", reason: "destination not allowed", policyVersion };
      if (amount > max) return { decision: "DENY", code: "AMOUNT_OVER_LIMIT", reason: `amount ${amount} above limit ${max}`, policyVersion };

      let proof;
      if (proofOpts) {
        proof = await checkPayToProof(
          { url: ctx.url, payTo: getAddress(a.to), network: ctx.requirements?.network },
          { now: proofOpts.now ?? now, ...proofOpts, signal },
        );
        if (proof.outcome === "mismatch") {
          return {
            decision: "DENY", code: "PAYTO_MISMATCH", policyVersion, payToProof: proof,
            reason: `payTo is not in the payout proofs ${proof.host} publishes (${proof.source === "dns" ? "DNS" : "well-known file"})`,
            evidence: { check: "x402payto1", fetchedAt: proof.fetchedAt, host: proof.host, source: proof.source },
          };
        }
      }
      const seen = proof ? { payToProof: proof } : {};
      if (approval !== undefined && amount > approval) return { decision: "WAIT", code: "NEEDS_APPROVAL", reason: `amount ${amount} needs approval (above ${approval})`, policyVersion, ...seen };
      return { decision: "ALLOW", contextHash: ctx.contextHash, expiresAt: now() + ttlMs, policyVersion, ...seen };
    },
  };
}
