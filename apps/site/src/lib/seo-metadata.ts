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
      title: "Netthouse | x402 Developer Preview for AI Agents",
      description:
        "Explore HTTP 402 integration patterns and ledger tools for AI-agent workflows. Hosted x402 settlement is currently unavailable.",
    },
    ru: {
      title: "Netthouse — x402 developer preview для AI-агентов",
      description:
        "Примеры интеграции HTTP 402 и инструменты учёта для AI-агентов. Hosted x402 settlement сейчас недоступен.",
    },
  },
  docs: {
    en: {
      title: "Netthouse Docs | x402 Integration Preview",
      description:
        "Explore HTTP x402 integration patterns and TypeScript examples. Hosted Netthouse settlement is currently unavailable; check status before attempting payment.",
    },
    ru: {
      title: "Документация Netthouse — x402 integration preview",
      description:
        "Примеры интеграции HTTP x402 для AI-агентов. Hosted x402 settlement сейчас недоступен; проверьте статус перед оплатой.",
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
