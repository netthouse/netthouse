import type { Metadata } from "next";

type SeoPage = "home" | "docs";
type Locale = "en" | "ru";

const SITE_URLS = {
  home: { en: "/", ru: "/ru" },
  docs: { en: "/docs", ru: "/ru/docs" },
} as const;

const COPY = {
  home: {
    en: {
      title: "Netthouse | x402 Payments for AI Agents",
      description:
        "Explore HTTP-native x402 payments on Base Sepolia testnet, double-entry ledger and clearing for AI-agent API workflows.",
    },
    ru: {
      title: "Netthouse — x402-платежи для AI-агентов",
      description:
        "Платёжная инфраструктура для HTTP x402: тестовые платежи USDC в Base Sepolia, двойная запись и клиринг для API-вызовов AI-агентов.",
    },
  },
  docs: {
    en: {
      title: "Netthouse Docs | x402 API Payments",
      description:
        "Integrate with Netthouse APIs using HTTP x402 payments on Base Sepolia testnet. Explore resource discovery and TypeScript examples.",
    },
    ru: {
      title: "Документация Netthouse — x402 и API-платежи",
      description:
        "Руководство по HTTP x402 для AI-агентов: тестовые платежи в USDC в Base Sepolia, обнаружение ресурсов и примеры TypeScript.",
    },
  },
} as const;

const OG_IMAGE = "/netthouse-og.svg";

export function makeSeoMetadata(page: SeoPage, locale: Locale): Metadata {
  const route = SITE_URLS[page];
  const content = COPY[page][locale];
  const openGraphLocale = locale === "ru" ? "ru_RU" : "en_US";
  const alternateLocale = locale === "ru" ? "en_US" : "ru_RU";
  const canonicalUrl = new URL(route[locale], "https://netthouse.com").toString();

  return {
    title: content.title,
    description: content.description,
    alternates: {
      canonical: canonicalUrl,
      languages: {
        en: route.en,
        ru: route.ru,
        "x-default": route.en,
      },
    },
    openGraph: {
      type: "website",
      url: canonicalUrl,
      siteName: "Netthouse",
      locale: openGraphLocale,
      alternateLocale: [alternateLocale],
      title: content.title,
      description: content.description,
      images: [OG_IMAGE],
    },
    twitter: {
      card: "summary_large_image",
      title: content.title,
      description: content.description,
      images: [OG_IMAGE],
    },
  };
}
