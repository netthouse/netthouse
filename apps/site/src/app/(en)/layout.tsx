import type { Metadata } from "next";
import "../globals.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://netthouse.com"),
  title: "Netthouse — AI Agent Payments Platform",
  description:
    "HTTP-native x402 payments, double-entry ledger and clearing for AI-agent API workflows.",
  icons: {
    icon: "/favicon.svg",
  },
  openGraph: {
    type: "website",
    url: "/",
    siteName: "Netthouse",
    locale: "en_US",
    title: "Netthouse — AI Agent Payments Platform",
    description:
      "HTTP-native x402 payments, double-entry ledger and clearing for AI-agent API workflows.",
    images: ["/netthouse-og.svg"],
  },
  twitter: {
    card: "summary_large_image",
    title: "Netthouse — AI Agent Payments Platform",
    description:
      "HTTP-native x402 payments, double-entry ledger and clearing for AI-agent API workflows.",
    images: ["/netthouse-og.svg"],
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="bg-white text-slate-900 antialiased">{children}</body>
    </html>
  );
}