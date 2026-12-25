"use client";
// Receipt explorer: one field, like nirium.xyz/verify. It takes a CID (or a gateway URL), a
// transaction hash, or a receipt pasted or dropped as JSON, says what it detected, and checks
// it in the browser. A CID is fetched from public gateways directly by the browser and its bytes are
// hashed back to the CID before anything is shown. The layout follows the structure of Prova's
// Forensic Explorer (Prova-Solana/Prova, Apache-2.0): one input that detects what was pasted, then a
// detail view. No code or text was copied from it.
import { useEffect, useRef, useState } from "react";
import { usePrefs } from "../Prefs";
import { STORIES } from "@/lib/examples.ts";
import { fetchCid, type Attempt } from "@/lib/ipfs.ts";
import { asText, classify, readDoc, verifyReceipt, isChainCheck, reasonKey, stateOf, FOREIGN_URL, type Input, type InvalidReason, type Verdict } from "@/lib/receipt.ts";
import { FUJI, CCHAIN, NETWORKS, explorerTxUrl, formatUnits, lookupTransaction, rpcFailureOf, type RpcFailure, type TxView } from "@/lib/chain.ts";
import type { Check } from "nirium-avalanche/verify";
import { verifyDecision } from "nirium-avalanche/decision";
import { links, edit, cachingFetch, withFetch, signedByWallet, type Edit } from "@/lib/mechanism.ts";
import { Mechanism } from "./Mechanism";

type Source = { cid: string; gateway: string; cidCheck: boolean | null };
type Result =
  | { kind: "receipt"; network: string; verdict: Verdict; source: Source | null; original: Record<string, any>; doc: Record<string, any>; tx: TxView | null; edits: Edit[] }
  | { kind: "decision"; network: string; ok: boolean; checks: Check[]; source: Source | null; doc: Record<string, any> }
  | { kind: "unreadable"; message: string }
  | { kind: "tx"; found: TxView[]; error: RpcFailure | null }
  | { kind: "foreign"; family: "stellar" | "svm"; cid: string | null }
  | { kind: "mismatch"; cid: string; gateway: string }
  | { kind: "not-found"; cid: string; attempts: Attempt[] }
  | { kind: "invalid"; reason: InvalidReason };

const short = (s: string) => (s.length > 20 ? `${s.slice(0, 8)}…${s.slice(-6)}` : s);
const host = (url: string) => url.replace(/^https:\/\//, "");

export function Explorer() {
  const { lang, t } = usePrefs();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<null | "fetching" | "checking">(null);
  const [result, setResult] = useState<Result | null>(null);
  const [dragging, setDragging] = useState(false);
  const resultRef = useRef<HTMLElement>(null);
  const fetchRef = useRef<typeof fetch | null>(null);
  const [rechecking, setRechecking] = useState(false);
  const detected = text.trim() ? classify(text) : null;

  async function checkDoc(c: Input, source: Source | null, firstEdit?: Edit) {
    if (c.kind === "foreign") return setResult({ kind: "foreign", family: c.family, cid: source?.cid ?? null });
    if (c.kind === "decision") {
      setBusy("checking");
      let v;
      try { v = await verifyDecision(c.doc); } catch (e) { return setResult({ kind: "unreadable", message: String((e as Error).message) }); }
      return setResult({ kind: "decision", network: c.network, ok: v.ok, checks: v.checks.map((k) => ({ ...k, detail: k.detail ?? "" })), source, doc: c.doc });
    }
    if (c.kind !== "receipt") return setResult({ kind: "invalid", reason: c.kind === "invalid" ? c.reason : "not-a-receipt" });
    setBusy("checking");
    // One caching fetch per receipt: the edits below re-run the verifier on the answers read here.
    const f = cachingFetch();
    fetchRef.current = f;
    const [verdict, tx] = await withFetch(f, () => Promise.all([
      verifyReceipt(c.doc),
      lookupTransaction(c.doc.record.payment.tx, c.network).catch(() => null),
    ]));
    const base = { kind: "receipt" as const, network: c.network, verdict, source, original: c.doc, doc: c.doc, tx, edits: [] as Edit[] };
    setResult(base);
    if (firstEdit) await applyEdits(base, [firstEdit]);
  }

  async function applyEdits(r: Extract<Result, { kind: "receipt" }>, edits: Edit[]) {
    setRechecking(true);
    try {
      const doc = edits.reduce((d, e) => edit(d, e), r.original);
      const verdict = await withFetch(fetchRef.current ?? fetch, () => verifyReceipt(doc));
      setResult({ ...r, doc, verdict, edits });
    } finally {
      setRechecking(false);
    }
  }

  function onEdit(e: Edit | null) {
    if (result?.kind !== "receipt") return;
    const edits = e === null ? [] : result.edits.includes(e) ? result.edits.filter((x) => x !== e) : [...result.edits, e];
    applyEdits(result, edits);
  }

  async function run(input = text, firstEdit?: Edit) {
    const c = classify(input);
    setResult(null);
    if (c.kind === "invalid") return setResult({ kind: "invalid", reason: c.reason });
    if (c.kind === "foreign") return setResult({ kind: "foreign", family: c.family, cid: null });
    try {
      if (c.kind === "receipt" || c.kind === "decision") return await checkDoc(c, null, firstEdit);
      if (c.kind === "cid") {
        setBusy("fetching");
        const got = await fetchCid(c.cid);
        if (got.status === "mismatch") return setResult({ kind: "mismatch", cid: c.cid, gateway: got.gateway });
        if (got.status === "not-found") return setResult({ kind: "not-found", cid: c.cid, attempts: got.attempts });
        return await checkDoc(readDoc(new TextDecoder().decode(got.bytes)), { cid: c.cid, gateway: got.gateway, cidCheck: got.cidCheck }, firstEdit);
      }
      setBusy("checking");
      const found: TxView[] = [];
      let error: RpcFailure | null = null;
      for (const network of [FUJI, CCHAIN]) {
        try { const v = await lookupTransaction(c.hash, network); if (v) found.push(v); }
        catch (e) { error = rpcFailureOf(e) ?? "unreachable"; }
      }
      setResult({ kind: "tx", found, error });
    } finally {
      setBusy(null);
    }
  }

  // Shareable: /explorer?cid=Qm… runs once on load.
  useEffect(() => {
    const cid = new URLSearchParams(location.search).get("cid");
    if (cid) { setText(cid); run(cid); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function onDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    const content = (await file.text()).trim();
    setText(content);
    run(content);
  }

  function open(value: string, firstEdit?: Edit) {
    setText(value);
    run(value, firstEdit);
    resultRef.current?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  }

  return (
    <main className="wrap">
      <section className="hero">
        <p className="badge">{t.eyebrow}</p>
        <h1 className="display">{t.titlePre} <em>{t.titleEm}</em></h1>
        <p className="lead">{t.intro}</p>
      </section>

      <form className="card search" onSubmit={(e) => { e.preventDefault(); run(); }}
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={onDrop}>
        <label className="label" htmlFor="q">{t.inputLabel}</label>
        <div className={`row${dragging ? " over" : ""}`}>
          <input id="q" className="field" type="text" autoComplete="off" autoCapitalize="off" spellCheck={false} enterKeyHint="go"
            value={text} placeholder={t.placeholder} onChange={(e) => setText(e.target.value)} aria-describedby="q-hint" disabled={!!busy} />
          <button className="btn" type="submit" disabled={!!busy || !text.trim()}>{busy ? t.checking : t.check} <span aria-hidden="true">→</span></button>
        </div>
        <p id="q-hint" className="hint detect" aria-live="polite">{detected ? t.detected[detected.kind === "foreign" ? `foreign-${detected.family}` : detected.kind] : t.drop}</p>
      </form>

      <section aria-labelledby="ex-title" className="stories">
        <h2 id="ex-title" className="label">{t.examples}</h2>
        <ul>
          {STORIES.map((s) => (
            <li key={s.title.en}>
              <button type="button" className="story" onClick={() => open(s.cid, "edit" in s ? s.edit : undefined)} disabled={!!busy}>
                <span className="story-title">{s.title[lang]}</span>
                <span className="story-text">{s.text[lang]}</span>
                <span className="story-meta"><span className="tag">{t.selftest}</span><span className="mono">{short(s.cid)}</span></span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section ref={resultRef} className="result" aria-live="polite" aria-busy={!!busy}>
        {busy && <div className="card working"><span className="spinner" aria-hidden="true" />{busy === "fetching" ? t.fetching : t.checking}</div>}
        {!busy && result && <ResultView result={result} onEdit={onEdit} rechecking={rechecking} />}
      </section>
    </main>
  );
}

function SourceLine({ source }: { source: Source | null }) {
  const { t } = usePrefs();
  if (!source) return null;
  const ok = source.cidCheck === true;
  return (
    <p className={`source ${ok ? "pass" : "warn"}`}>
      <Mark ok={ok} /> {ok ? t.cidMatch : t.cidUnchecked} <span className="mono">{short(source.cid)}</span> · {t.servedBy} <span className="mono">{host(source.gateway)}</span>
    </p>
  );
}

function ResultView({ result, onEdit, rechecking }: { result: Result; onEdit: (e: Edit | null) => void; rechecking: boolean }) {
  const { t } = usePrefs();
  if (result.kind === "invalid") return <p className="card note">{t.invalidInput[result.reason]}</p>;
  if (result.kind === "unreadable") return <p className="card note">{t.badInput} <span className="mono">{result.message}</span></p>;
  if (result.kind === "tx") return <TxResult result={result} />;
  if (result.kind === "foreign") {
    const href = result.cid ? `${FOREIGN_URL[result.family]}?cid=${encodeURIComponent(result.cid)}` : FOREIGN_URL[result.family];
    return <p className="card note">{t.foreign[result.family]} <a href={href}>{t.foreignLink[result.family]} →</a></p>;
  }
  if (result.kind === "mismatch") return <div className="card note bad"><p className="verdict invalid"><Mark ok={false} /> {t.fail}</p><p>{t.mismatch.replace("{gateway}", host(result.gateway)).replace("{cid}", result.cid)}</p></div>;
  if (result.kind === "not-found") return (
    <div className="card note">
      <p>{t.notFound}</p>
      <ul className="attempts mono">{result.attempts.map((a) => <li key={a.gateway}>{host(a.gateway)}: {a.status}</li>)}</ul>
      <pre className="cmd"><code>curl -sL https://nirium.myfilebase.com/ipfs/{result.cid} -o receipt.json && npx -p nirium-avalanche nirium-verify-evm receipt.json</code></pre>
    </div>
  );
  if (result.kind === "decision") return <DecisionResult result={result} />;
  const v = result.verdict;
  if (v.status === "rpc-error") return <p className="card note warn">{t.rpcError[v.failure]}</p>;
  if (v.status === "bad-input") return <p className="card note">{t.badInput} <span className="mono">{v.message}</span></p>;
  const label = v.status === "valid" ? t.valid : v.status === "invalid" ? t.invalid : t.incomplete;
  const lead = v.status === "incomplete" ? `${t.incompleteLead} ${t.rpcError[v.failure]}` : v.status === "valid" ? (v.checks.some((c) => stateOf(c) === "unchecked") ? t.validPartLead : t.validLead) : t.invalidLead;
  return (
    <div>
      <SourceLine source={result.source} />
      <p className={`verdict ${v.status}`}><Mark ok={v.status === "incomplete" ? null : v.status === "valid"} /> {label} <span className="net">{NETWORKS[result.network].name}</span>{result.edits.length > 0 && <span className="net edited">{t.mech.edited}</span>}</p>
      <p>{result.edits.length ? t.mech.editedLead : lead}</p>
      <Mechanism links={links(result.doc, result.tx, v.checks)} network={NETWORKS[result.network].name} purpose={asText(result.doc.record?.purpose?.note) || null}
        edits={result.edits} onEdit={onEdit} rechecking={rechecking} owners={signedByWallet(result.original)} />
      <details className="all-checks">
        <summary>{t.mech.allChecks.replace("{n}", String(v.checks.length))}</summary>
        <CheckGroup title={t.groupReceipt} checks={v.checks.filter((c) => !isChainCheck(c.name))} />
        <CheckGroup title={t.groupChain} checks={v.checks.filter((c) => isChainCheck(c.name))} />
      </details>
    </div>
  );
}

function CheckGroup({ title, checks }: { title: string; checks: Check[] }) {
  const { t } = usePrefs();
  if (!checks.length) return null;
  return (
    <section className="group">
      <h3>{title}</h3>
      <ol className="checks">
        {checks.map((c, i) => {
          const state = stateOf(c), why = state === "fail" && reasonKey(c.name);
          return (
            <li key={i} className={state}>
              <span className="state"><Mark ok={state === "unchecked" ? null : c.ok} /> {state === "pass" ? t.pass : state === "fail" ? t.fail : t.incomplete}</span>
              <span className="mono name">{c.name}</span>
              {why && <span className="why">{t.reasons[why]}</span>}
              {c.detail && <span className="mono detail">{c.detail}</span>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function TxResult({ result }: { result: Extract<Result, { kind: "tx" }> }) {
  const { lang, t } = usePrefs();
  return (
    <div>
      {result.error && <p className="card note warn">{t.rpcError[result.error]}</p>}
      {!result.found.length && !result.error && <p className="card note">{t.txNotFound}</p>}
      {result.found.map((v) => (
        <article key={v.network} className="group">
          <h3>{t.txTitle} <span className="net">{t.txOn} {NETWORKS[v.network].name}</span></h3>
          <p>{t.txLead}</p>
          {v.failed && <p className="note warn">{t.txFailed}</p>}
          {!v.transfers.length && <p className="note">{t.txNone}</p>}
          <dl className="facts mono">
            <dt>{t.txBlock}</dt><dd>{v.block}</dd>
            <dt>{t.txTime}</dt><dd>{v.blockTime ? new Date(v.blockTime * 1000).toLocaleString(lang) : "n/a"}</dd>
            {v.nonces.flatMap((n, i) => [<dt key={`nt${i}`}>{t.txNonce}</dt>, <dd key={`nd${i}`} title={n.nonce}>{short(n.nonce)}</dd>])}
          </dl>
          {v.transfers.map((x) => (
            <dl key={x.logIndex} className="facts mono transfer">
              <dt>logIndex</dt><dd>{x.logIndex}</dd>
              <dt>{t.txFrom}</dt><dd title={x.from}>{short(x.from)}</dd>
              <dt>{t.txTo}</dt><dd title={x.to}>{short(x.to)}</dd>
              <dt>{t.txAmount}</dt><dd>{x.usdc ? `${formatUnits(x.value, 6)} USDC` : `${x.value} (${t.rawUnits}, ${short(x.token)})`}</dd>
            </dl>
          ))}
          <a href={explorerTxUrl(v.hash, v.network)} target="_blank" rel="noreferrer">{t.explorerLink}</a>
        </article>
      ))}
    </div>
  );
}

export function Mark({ ok }: { ok: boolean | null }) {
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14">
      {ok === null ? <path d="M3 7h8" stroke="currentColor" strokeWidth="2" /> : ok ? <path d="M2.5 7.5 5.5 10.5 11.5 3.5" fill="none" stroke="currentColor" strokeWidth="2" /> : <path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="2" />}
    </svg>
  );
}

function DecisionResult({ result }: { result: Extract<Result, { kind: "decision" }> }) {
  const { t } = usePrefs();
  const r = result.doc.record ?? {};
  const i = r.intent ?? {};
  const outcome = asText(r.decision?.outcome);
  const usdc = asText(i.asset).toLowerCase() === NETWORKS[result.network].usdc;
  const lead = !result.ok ? t.decision.invalidLead : outcome === "DENY" ? t.decision.deny : outcome === "WAIT" ? t.decision.wait : t.decision.other;
  return (
    <div>
      <SourceLine source={result.source} />
      <p className={`verdict ${result.ok ? "valid" : "invalid"}`}><Mark ok={result.ok} /> {result.ok ? t.valid : t.invalid} <span className="net">{NETWORKS[result.network].name}</span><span className="net">{outcome}</span></p>
      <p>{lead}</p>
      <dl className="facts mono">
        <dt>{t.decision.outcome}</dt><dd>{outcome}</dd>
        {r.decision?.reason && <><dt>{t.decision.reason}</dt><dd>{asText(r.decision.reason)}</dd></>}
        {r.decision?.policyVersion && <><dt>{t.decision.policy}</dt><dd>{asText(r.decision.policyVersion)}</dd></>}
        <dt>{t.decision.amount}</dt><dd>{i.amount === undefined ? "" : usdc ? `${formatUnits(asText(i.amount), 6)} USDC` : `${asText(i.amount)} (${t.rawUnits}, ${short(asText(i.asset))})`}</dd>
        <dt>{t.decision.to}</dt><dd title={asText(i.to)}>{short(asText(i.to))}</dd>
        <dt>{t.decision.from}</dt><dd title={asText(i.from)}>{short(asText(i.from))}</dd>
        <dt>{t.decision.resource}</dt><dd>{asText(i.resource)}</dd>
        {r.purpose?.note && <><dt>{t.decision.purpose}</dt><dd>{asText(r.purpose.note)}</dd></>}
        {r.purpose?.ref && <><dt>{t.decision.ref}</dt><dd>{asText(r.purpose.ref)}</dd></>}
      </dl>
      <p className="note">{t.decision.noChain}</p>
      <CheckGroup title={t.groupReceipt} checks={result.checks} />
    </div>
  );
}
