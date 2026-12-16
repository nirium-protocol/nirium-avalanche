// The team's own self-test of 16 Dec 2026 on Avalanche Fuji (evidence/2026-12-16), test tokens only.
import allowed from "../../../evidence/2026-12-16/allowed-decision.json" with { type: "json" };
import payment from "../../../evidence/2026-12-16/payment-binding.json" with { type: "json" };
import denied from "../../../evidence/2026-12-16/denied-decision.json" with { type: "json" };
import seal from "../../../evidence/2026-12-16/denied-decision-seal.json" with { type: "json" };
import type { CompareInput } from "./compare.ts";
export type { CompareInput };

const text = (o: unknown) => JSON.stringify(o, null, 2);
export const COMPARE_EXAMPLES: { key: "same" | "refused" | "unrelated"; input: CompareInput }[] = [
  { key: "same", input: { decision: text(allowed), payment: text(payment), seal: "" } },
  { key: "refused", input: { decision: text(denied), payment: "", seal: seal.tx } },
  { key: "unrelated", input: { decision: text(denied), payment: text(payment), seal: "" } },
];
