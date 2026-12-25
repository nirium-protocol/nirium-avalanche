// Types for the parts of the nirium-avalanche package (plain .mjs) this app uses.
declare module "nirium-avalanche/verify" {
  /** unchecked: the check is not ok only because the RPC gave no answer. */
  export type Check = { name: string; ok: boolean; detail: string; unchecked?: boolean };
  export function verifyBinding(doc: unknown, opts?: { requireSig?: boolean; rpc?: string }): Promise<{ ok: boolean; checks: Check[] }>;
  export function contentSha256(record: unknown): string;
  export function jsonAmbiguity(text: string): string | null;
  export const VERSION: string;
}

declare module "nirium-avalanche/verify/pq" {
  export function pqKeyId(publicKey: Uint8Array | string): string;
  export function base64ToBytes(s: string, label?: string): Uint8Array;
  export function bytesToBase64(b: Uint8Array): string;
}

declare module "nirium-avalanche/decision" {
  export const DECISION_VERSION: string;
  export function verifyDecision(doc: unknown, opts?: { record?: unknown }): Promise<{ ok: boolean; checks: { name: string; ok: boolean; detail?: string }[] }>;
}

declare module "nirium-avalanche/compare" {
  type Check = { name: string; ok: boolean; detail?: string; unchecked?: boolean };
  export type Comparison = {
    ok: boolean; outcome: string; permitted: boolean; related: boolean | null; unrelated: string[];
    rows: { field: "amount" | "payTo" | "resource"; authorized: string; receipt: string | null; onChain: string | null; same: boolean }[];
    differences: string[]; paidDespiteRefusal: boolean; nonce: { used: boolean; block: number } | null;
    decision: { ok: boolean; checks: Check[] }; payment: { ok: boolean; checks: Check[] } | null;
  };
  export function compareReceipts(o: { decision: unknown; decisionRecord?: unknown; payment?: unknown; rpc?: string }): Promise<Comparison>;
}

declare module "nirium-avalanche/verify/seal" {
  export type SealResult = {
    ok: boolean; checks: { name: string; ok: boolean; detail?: string }[];
    seal: null | { tx: string; network: string; from: string; byPayer: boolean; blockNumber: number; timestamp: number; time: string };
  };
  export function verifySeal(doc: unknown, o: { tx: string; network?: string; rpc?: string; record?: unknown }): Promise<SealResult>;
}
