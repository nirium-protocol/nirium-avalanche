import type { Metadata, Viewport } from "next";
import { Inter, Inconsolata, Poppins } from "next/font/google";
import { Prefs } from "./Prefs";
import "./globals.css";

// Same typefaces as nirium.xyz: Poppins for titles, Inter for text, Inconsolata for data.
const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });
const poppins = Poppins({ subsets: ["latin"], weight: ["600", "700", "800"], variable: "--font-poppins" });
const inconsolata = Inconsolata({ subsets: ["latin"], variable: "--font-inconsolata" });

export const metadata: Metadata = {
  title: "Nirium on Avalanche",
  description: "A receipt signed by whoever pays, that anyone can check against Avalanche, in the browser.",
  icons: { icon: "/avalanche/icon.svg" }, // basePath is not added to metadata icons
  robots: { index: false, follow: false },
  // Link previews (Telegram, X, Slack, WhatsApp). Absolute URLs: basePath is not added to metadata
  // images, and nirium.xyz rewrites /avalanche/* to this deployment, so /avalanche/og.png is served from public/og.png.
  metadataBase: new URL("https://nirium.xyz"),
  openGraph: {
    type: "website",
    siteName: "Nirium",
    url: "https://nirium.xyz/avalanche",
    title: "Nirium on Avalanche",
    description: "A receipt signed by whoever pays, that anyone can check against Avalanche, in the browser.",
    images: [{ url: "https://nirium.xyz/avalanche/og.png", width: 1200, height: 630, alt: "Nirium on Avalanche: a receipt signed by whoever pays, checked against Avalanche in the browser" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Nirium on Avalanche",
    description: "A receipt signed by whoever pays, that anyone can check against Avalanche, in the browser.",
    images: ["https://nirium.xyz/avalanche/og.png"],
  },
};
export const viewport: Viewport = { width: "device-width", initialScale: 1 };

// Sets the theme before paint. nirium.xyz serves this demo under its own domain, so the visitor's
// choice on the site (nirium_theme) carries over; light by default, like the site.
const themeScript = `(function(){var r=document.documentElement;r.classList.add('js');try{var t=localStorage.getItem('nirium_theme')||localStorage.getItem('nirium-demo-theme');r.dataset.theme=t==='dark'?'dark':'light';}catch(e){r.dataset.theme='light';}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        {/* eslint-disable-next-line @next/next/no-sync-scripts -- the loader has to run before the page paints */}
        <script src="/avalanche/loader.js" />
      </head>
      <body className={`${inter.variable} ${inconsolata.variable} ${poppins.variable}`}>
        <Prefs>{children}</Prefs>
      </body>
    </html>
  );
}
