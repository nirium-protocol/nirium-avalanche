"use client";
// Language and theme, kept in the visitor's own localStorage (never sent anywhere), and the chrome
// every page shares: the status bar, the header with the N, and the footer.
import { createContext, useContext, useEffect, useState } from "react";
import Link from "next/link";
import pkg from "nirium-avalanche/package.json";
import { STRINGS, type Lang, type Strings } from "@/lib/i18n.ts";
import { Logo } from "./Logo";
import { Fx } from "./Fx";

type Theme = "light" | "dark";
const Ctx = createContext<{ lang: Lang; t: Strings }>({ lang: "en", t: STRINGS.en });
export const usePrefs = () => useContext(Ctx);

export function Prefs({ children }: { children: React.ReactNode }) {
  const [lang, setLang] = useState<Lang>("en");
  const [theme, setTheme] = useState<Theme>("light");
  useEffect(() => {
    const l = localStorage.getItem("nirium_lang") || localStorage.getItem("nirium-demo-lang");
    setLang(l === "es" || l === "en" ? l : navigator.language.startsWith("es") ? "es" : "en");
    setTheme(document.documentElement.dataset.theme === "light" ? "light" : "dark");
  }, []);
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  const pickLang = (l: Lang) => { setLang(l); localStorage.setItem("nirium-demo-lang", l); localStorage.setItem("nirium_lang", l); };
  const pickTheme = (th: Theme) => { setTheme(th); document.documentElement.dataset.theme = th; localStorage.setItem("nirium-demo-theme", th); localStorage.setItem("nirium_theme", th); };
  const t = STRINGS[lang];
  const facts: [string, string][] = [
    [t.status.checks, t.status.checksValue],
    [t.status.stored, t.status.storedValue],
    [t.status.networks, "Fuji · C-Chain mainnet"],
    [t.status.library, `nirium-avalanche ${pkg.version}`],
  ];
  return (
    <Ctx.Provider value={{ lang, t }}>
      <a className="sr" href="#main">{t.skip}</a>
      <dl className="status" aria-label={t.status.label}>
        <div><span className="dot" aria-hidden="true" /><dt>{t.status.demo}</dt><dd>{t.status.demoValue}</dd></div>
        {facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
      </dl>
      <div className="top"><header className="bar">
        <Link className="brand" href="/">
          <Logo /><b>NIRIUM</b> <span className="chip">Avalanche</span><span className="sr">, {t.home}</span>
        </Link>
        <nav className="nav" aria-label={lang === "es" ? "Sitio" : "Site"}>
          <a href="https://nirium.xyz/verify">{lang === "es" ? "Verificar" : "Verify"}</a>
          <a href="https://nirium.xyz/docs">Docs</a>
          <a href="https://nirium.xyz/developers">{lang === "es" ? "Desarrolladores" : "Developers"}</a>
        </nav>
        <div className="toggles">
          <a className="allchains" href="https://nirium.xyz/chains">{t.allChains}</a>
          <div role="group" aria-label={t.langLabel}>
            {(["en", "es"] as const).map((l) => (
              <button key={l} type="button" lang={l} aria-pressed={lang === l} onClick={() => pickLang(l)}>{l.toUpperCase()}</button>
            ))}
          </div>
          <button type="button" className="theme" aria-label={theme === "dark" ? t.toLight : t.toDark} title={theme === "dark" ? t.toLight : t.toDark} onClick={() => pickTheme(theme === "dark" ? "light" : "dark")}>
            <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              {theme === "dark"
                ? <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>
                : <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />}
            </svg>
          </button>
        </div>
      </header>
        <nav className="chainnav" aria-label={t.allChains}>
          {["Stellar", "Solana", "Avalanche", "Base", "Arbitrum"].map((c) => (
            <a key={c} href={c === "Stellar" ? "https://nirium.xyz/networks/stellar" : `https://nirium.xyz/${c.toLowerCase()}`} aria-current={c === "Avalanche" ? "page" : undefined}>{c}</a>
          ))}
        </nav>
      </div>
      <div id="main">{children}</div>
      <footer className="foot">
        <div className="foot-in">
          <p className="foot-word" aria-hidden="true">NIRIUM</p>
          <p className="foot-note">{t.footer}</p>
          <ul>
            {([
              ["/disclaimers", "Mandatory disclaimers", "Avisos obligatorios"],
              ["/risk-disclosure", "Risk disclosure", "Aviso de riesgos"],
              ["/privacy", "Privacy", "Privacidad"],
              ["/terms", "Terms of service", "Términos de servicio"],
              ["/legal/restricted-jurisdictions-v1.md", "Restricted jurisdictions", "Jurisdicciones restringidas"],
            ] as const).map(([href, en, es]) => <li key={href}><a href={`https://nirium.xyz${href}`}>{lang === "es" ? es : en}</a></li>)}
            <li><a href="https://github.com/nirium-protocol/nirium" target="_blank" rel="noreferrer">GitHub ↗</a></li>
            <li><a href="https://nirium-protocol.github.io/status/" target="_blank" rel="noreferrer">Status ↗</a></li>
          </ul>
        </div>
      </footer>
      <Fx />
    </Ctx.Provider>
  );
}
