"use client";
import Link from "next/link";
import pkg from "nirium-avalanche/package.json";
import { usePrefs } from "./Prefs";
import { HeroArt, Ribbon } from "./Fx";
import { COMPARE_TEXT } from "@/lib/compare-text.ts";

const REPO = "https://github.com/nirium-protocol/nirium-avalanche";
const MARKET = "https://nirium-market-avalanche.fly.dev/v1/market/info";

// The entry page: what Nirium on Avalanche is, and what already exists, each with an honest state.
export default function Home() {
  const { lang, t } = usePrefs();
  const cmp = COMPARE_TEXT[lang];
  const h = t.homePage;
  return (
    <main className="wrap wide">
      <section className="hero home">
        <div className="hero-copy">
        <p className="badge">{h.badge}</p>
        <h1 className="display">{h.titlePre} <em>Avalanche</em></h1>
        <p className="lead">{h.lead}</p>
        <div className="mainnet">
          <p className="mainnet-head"><span className="mainnet-dot" aria-hidden="true" />{h.onMainnet}</p>
          <ul className="mainnet-items">{h.mainnetItems.map((item) => <li key={item}>{item}</li>)}</ul>
        </div>
        <div className="ctas">
          <Link className="btn" href="/explorer">{h.verifyCta} <span aria-hidden="true">→</span></Link>
          <a className="btn ghost" href={REPO} target="_blank" rel="noreferrer">{h.repoCta}</a>
        </div>
        </div>
        <HeroArt chain="Avalanche" receipt={lang === "es" ? "RECIBO" : "RECEIPT"} />
      </section>

      <Ribbon words={[h.badge, t.status.checksValue, `${t.status.stored}: ${t.status.storedValue}`, "Avalanche"]} />

      <h2 className="label">{h.existsTitle}</h2>
      <ul className="tiles">
        <li className="card tile">
          <p className="state-pill live">{h.live}</p>
          <h3 className="tile-title">{h.verifyTitle}</h3>
          <p>{h.verifyText}</p>
          <Link href="/explorer">{h.verifyLink} →</Link>
        </li>
        <li className="card tile">
          <p className="state-pill live">{h.live}</p>
          <h3 className="tile-title">{cmp.homeTitle}</h3>
          <p>{cmp.homeText}</p>
          <Link href="/compare">{cmp.homeLink} →</Link>
        </li>
        <li className="card tile">
          <p className="state-pill live">{h.charging}</p>
          <h3 className="tile-title">{h.marketTitle}</h3>
          <p>{h.marketText}</p>
          <p className="mono small">{h.marketSales}</p>
          <a href={MARKET} target="_blank" rel="noreferrer" className="mono small">/v1/market/info ↗</a>
        </li>
        <li className="card tile">
          <p className="state-pill live">npm · {pkg.version}</p>
          <h3 className="tile-title">{h.libraryTitle}</h3>
          <p>{h.libraryText}</p>
          <pre className="cmd"><code>npm install nirium-avalanche</code></pre>
          <a href="https://www.npmjs.com/package/nirium-avalanche" target="_blank" rel="noreferrer">npmjs.com ↗</a>
        </li>
        <li className="card tile soon">
          <p className="state-pill">{h.soon}</p>
          <h3 className="tile-title">{h.payTitle}</h3>
          <p>{h.payText}</p>
        </li>
      </ul>
    </main>
  );
}
