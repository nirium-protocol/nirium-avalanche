"use client";
// Authorized vs. paid: a decision receipt, the payment receipt it led to (if there is one) and the
// transaction that dates the decision (if it was sealed), checked in the browser with the library's
// compareReceipts and verifySeal. It shows what differs and decides nothing about who is right.
import { useRef, useState } from "react";
import { usePrefs } from "../Prefs";
import { COMPARE_TEXT } from "@/lib/compare-text.ts";
import { COMPARE_EXAMPLES, type CompareInput } from "@/lib/compare-examples.ts";
import { readInputs, runCompare, shown, type CompareResult, type Problem } from "@/lib/compare.ts";
import { NETWORKS, explorerTxUrl } from "@/lib/chain.ts";
import { asText } from "@/lib/receipt.ts";

const short = (s: string) => (s.length > 24 && !s.startsWith("http") ? `${s.slice(0, 10)}…${s.slice(-6)}` : s);

export function Compare() {
  const { lang, t } = usePrefs();
  const c = COMPARE_TEXT[lang];
  const [input, setInput] = useState<CompareInput>({ decision: "", payment: "", seal: "" });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CompareResult | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const resultRef = useRef<HTMLElement>(null);

  async function run(values: CompareInput) {
    setResult(null);
    setProblem(null);
    const read = readInputs(values);
    if ("problem" in read) return setProblem(read.problem);
    setBusy(true);
    try {
      const r = await runCompare(read);
      if ("problem" in r) setProblem(r.problem); else setResult(r);
    } finally {
      setBusy(false);
      resultRef.current?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "nearest" });
    }
  }
  const area = (key: "decision" | "payment") => (
    <>
      <label htmlFor={`cmp-${key}`}>{c[key]}</label>
      <textarea id={`cmp-${key}`} rows={5} spellCheck={false} autoCapitalize="off" autoComplete="off" value={input[key]} placeholder={c.paste}
        onChange={(e) => setInput({ ...input, [key]: e.target.value })} disabled={busy} />
    </>
  );

  return (
    <main className="wrap">
      <section className="hero">
        <p className="badge">{c.badge}</p>
        <h1 className="display">{c.titlePre} <em>{c.titleEm}</em></h1>
        <p className="lead">{c.intro}</p>
      </section>

      <section aria-labelledby="cmp-ex" className="stories">
        <h2 id="cmp-ex" className="label">{c.examples}</h2>
        <ul>
          {COMPARE_EXAMPLES.map((e) => (
            <li key={e.key}>
              <button type="button" className="story" disabled={busy} onClick={() => { setInput(e.input); run(e.input); }}>
                <span className="story-title">{c.example[e.key].title}</span>
                <span className="story-text">{c.example[e.key].text}</span>
                <span className="story-meta"><span className="tag">{t.selftest}</span></span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      <form className="panel" onSubmit={(e) => { e.preventDefault(); run(input); }}>
        {area("decision")}
        {area("payment")}
        <label htmlFor="cmp-seal">{c.seal}</label>
        <input id="cmp-seal" className="mono" type="text" spellCheck={false} autoCapitalize="off" autoComplete="off" value={input.seal} placeholder="0x…"
          onChange={(e) => setInput({ ...input, seal: e.target.value })} disabled={busy} />
        <button className="primary" type="submit" disabled={busy || !input.decision.trim()}>{busy ? c.working : c.run}</button>
      </form>

      <section ref={resultRef} className="result" aria-live="polite" aria-busy={busy}>
        {busy && <div className="card working"><span className="spinner" aria-hidden="true" />{c.working}</div>}
        {problem && <p className="card note warn">{problem.kind === "rpc" ? t.rpcError[problem.failure] : c.problems[problem.kind]}{"message" in problem && <> <span className="mono">{problem.message}</span></>}</p>}
        {result && <ResultView r={result} />}
      </section>
    </main>
  );
}

function ResultView({ r }: { r: CompareResult }) {
  const { lang } = usePrefs();
  const c = COMPARE_TEXT[lang];
  const { comparison: x, seal, network, sealTx } = r;
  const tone = { same: "valid", "refusal-unpaid": "valid", "no-payment": "valid", differs: "invalid", "refusal-paid": "invalid", "nonce-used": "incomplete", unrelated: "incomplete", "not-checked": "incomplete", unverified: "invalid" }[r.verdict];
  return (
    <div>
      <p className={`verdict ${tone}`}>{c.verdict[r.verdict].title} <span className="net">{NETWORKS[network].name}</span><span className="net">{asText(x.outcome)}</span></p>
      <p>{c.verdict[r.verdict].text}</p>

      {x.rows.length > 0 && (
        <div className="cmp-scroll" tabIndex={0} role="region" aria-label={c.tableLabel}>
          <table className="cmp">
            <thead><tr><th scope="col">{c.field}</th><th scope="col">{c.authorized}</th><th scope="col">{c.receipt}</th><th scope="col">{c.chain}</th><th scope="col">{c.state}</th></tr></thead>
            <tbody>
              {x.rows.map((w) => (
                <tr key={w.field} className={w.same ? "pass" : "fail"}>
                  <th scope="row">{c.fields[w.field]}</th>
                  <td className="mono" data-label={c.authorized} title={asText(w.authorized)}>{short(shown(w.field, w.authorized))}</td>
                  <td className="mono" data-label={c.receipt} title={w.receipt ?? undefined}>{w.receipt === null ? c.notStated : short(shown(w.field, w.receipt))}</td>
                  <td className="mono" data-label={c.chain} title={w.onChain ?? undefined}>{w.onChain === null ? (w.field === "resource" ? c.notOnChain : c.noTransfer) : short(shown(w.field, w.onChain))}</td>
                  <td className="state" data-label={c.state}>{w.same ? c.same : c.differs}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {x.unrelated.length > 0 && <p className="note">{c.unrelatedFields} <span className="mono">{x.unrelated.join(", ")}</span></p>}
      {x.nonce && <p className="note">{(x.nonce.used ? c.nonceUsed : c.nonceFree).replace("{block}", String(x.nonce.block))}</p>}
      {seal && (
        <p className={`note ${seal.ok ? "" : "bad"}`}>
          {seal.ok && seal.seal ? c.sealed.replace("{time}", new Date(seal.seal.timestamp * 1000).toLocaleString(lang)).replace("{by}", seal.seal.byPayer ? c.byPayer : c.byOther) : c.notSealed}{" "}
          {/^0x[0-9a-fA-F]{64}$/.test(sealTx)
            ? <a href={explorerTxUrl(encodeURIComponent(sealTx), network)} target="_blank" rel="noreferrer" className="mono">{short(sealTx)} ↗</a>
            : <span className="mono">{short(sealTx)}</span>}
        </p>
      )}
      <details className="all-checks">
        <summary>{c.allChecks}</summary>
        {([[c.decision, x.decision.checks], [c.paymentShort, x.payment?.checks ?? []], [c.sealShort, seal?.checks ?? []]] as const).filter(([, k]) => k.length > 0).map(([name, checks]) => (
          <section className="group" key={name}>
            <h3>{name}</h3>
            <ol className="checks">
              {checks.map((k, i) => (
                <li key={i} className={k.ok ? "pass" : "fail"}>
                  <span className="state">{k.ok ? c.pass : c.fail}</span><span className="mono name">{k.name}</span>
                  {k.detail && <span className="mono detail">{k.detail}</span>}
                </li>
              ))}
            </ol>
          </section>
        ))}
      </details>
    </div>
  );
}
