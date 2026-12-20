"use client";
// Motion and decoration shared by every page: cards rise into view and lean toward the pointer,
// a drawn receipt-to-chain picture, and a moving ribbon. All of it stops with reduced motion.
import { useEffect } from "react";
import { usePathname } from "next/navigation";

export function Fx() {
  const path = usePathname();
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const seen = new WeakSet<Element>();
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); }
    }, { rootMargin: "0px 0px -6% 0px" });
    const scan = () => document.querySelectorAll(".tile, .story, .card.search, .mech, .group, .cmp-scroll").forEach((el, i) => {
      if (seen.has(el)) return;
      seen.add(el);
      (el as HTMLElement).style.setProperty("--d", `${(i % 4) * 80}ms`);
      el.classList.add("rise");
      io.observe(el);
    });
    scan();
    const mo = new MutationObserver(scan);
    mo.observe(document.body, { childList: true, subtree: true });
    const move = (ev: PointerEvent) => {
      const el = (ev.target as Element).closest?.<HTMLElement>(".tile, .story");
      if (!el || ev.pointerType !== "mouse") return;
      const r = el.getBoundingClientRect();
      el.style.setProperty("--mx", `${ev.clientX - r.left}px`);
      el.style.setProperty("--my", `${ev.clientY - r.top}px`);
    };
    addEventListener("pointermove", move, { passive: true });
    return () => { io.disconnect(); mo.disconnect(); removeEventListener("pointermove", move); };
  }, [path]);
  return null;
}

export function HeroArt({ chain, receipt }: { chain: string; receipt: string }) {
  return (
    <div className="art" aria-hidden="true">
      <span className="orb a" /><span className="orb b" />
      <svg viewBox="0 0 440 400" focusable="false">
        <g className="wires" fill="none" strokeWidth="3" strokeLinecap="round">
          <path d="M214 150 C 262 150 262 116 306 116" /><path d="M214 196 C 264 196 262 196 306 196" /><path d="M214 242 C 262 242 262 276 306 276" />
        </g>
        <g className="ticket">
          <path className="paper" d="M36 70h178v236l-14.8 12-14.8-12-14.8 12-14.8-12-14.8 12-14.9-12-14.8 12-14.8-12-14.8 12-14.8-12-14.8 12L36 306z" />
          <rect className="ink" x="58" y="96" width="86" height="12" rx="6" />
          <rect className="ink soft" x="58" y="144" width="134" height="12" rx="6" />
          <rect className="ink soft" x="58" y="190" width="112" height="12" rx="6" />
          <rect className="ink soft" x="58" y="236" width="128" height="12" rx="6" />
          <rect className="ink" x="58" y="272" width="60" height="10" rx="5" />
        </g>
        {[116, 196, 276].map((y, i) => (
          <g key={y} className="node" style={{ animationDelay: `${i * 0.25}s` }}>
            <rect className="block" x="308" y={y - 30} width="96" height="60" rx="16" />
            <path className="tick" d={`M340 ${y} l11 11 l22 -23`} fill="none" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" style={{ animationDelay: `${0.9 + i * 0.35}s` }} />
          </g>
        ))}
        <text className="cap" x="125" y="356" textAnchor="middle">{receipt}</text>
        <text className="cap" x="356" y="356" textAnchor="middle">{chain.toUpperCase()}</text>
      </svg>
    </div>
  );
}

export function Ribbon({ words }: { words: string[] }) {
  const run = [...words, ...words];
  return (
    <div className="ribbon" aria-hidden="true">
      <div className="ribbon-run">
        {[0, 1].map((k) => <span key={k}>{run.map((w, i) => <b key={i}>{w}</b>)}</span>)}
      </div>
    </div>
  );
}
