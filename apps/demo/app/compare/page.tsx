import type { Metadata } from "next";
import { Compare } from "./Compare";

// Its own link preview: a child openGraph replaces the layout's, so the image is listed again.
const title = "Authorized vs. paid · Nirium on Avalanche";
const description = "Put a policy decision next to the payment it led to and see what differs, read from Avalanche in your browser.";
const image = "https://nirium.xyz/branding-nirium/png/social-banner-1200x630.png";
export const metadata: Metadata = {
  title,
  openGraph: {
    type: "website", siteName: "Nirium", url: "https://nirium.xyz/avalanche/compare", title, description,
    images: [{ url: image, width: 1200, height: 630, alt: "Nirium on Avalanche: a receipt signed by whoever pays, checked against Avalanche in the browser" }],
  },
  twitter: { card: "summary_large_image", title, description, images: [image] },
};

export default function ComparePage() {
  return <Compare />;
}
