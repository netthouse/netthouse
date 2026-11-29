import type { Metadata } from "next";
import "../globals.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://netthouse.com"),
  title: "Netthouse — x402-платежи для AI-агентов",
  description:
    "Платёжная инфраструктура для HTTP x402: USDC на Base, двойная запись и клиринг для API-вызовов AI-агентов.",
  icons: {
    icon: "/favicon.svg",
  },
  openGraph: {
    type: "website",
    url: "/ru",
    siteName: "Netthouse",
    locale: "ru_RU",
    title: "Netthouse — x402-платежи для AI-агентов",
    description:
      "Платёжная инфраструктура для HTTP x402: USDC на Base, двойная запись и клиринг для API-вызовов AI-агентов.",
    images: ["/netthouse-og.svg"],
  },
  twitter: {
    card: "summary_large_image",
    title: "Netthouse — x402-платежи для AI-агентов",
    description:
      "Платёжная инфраструктура для HTTP x402: USDC на Base, двойная запись и клиринг для API-вызовов AI-агентов.",
    images: ["/netthouse-og.svg"],
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="ru">
      <body className="bg-white text-slate-900 antialiased">{children}</body>
    </html>
  );
}