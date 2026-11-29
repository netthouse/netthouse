import type { MetadataRoute } from "next";

export default function sitemap(): MetadataRoute.Sitemap {
  const baseUrl = "https://netthouse.com";
  const homeLanguages = {
    en: baseUrl,
    ru: `${baseUrl}/ru`,
    "x-default": baseUrl,
  };
  const docsLanguages = {
    en: `${baseUrl}/docs`,
    ru: `${baseUrl}/ru/docs`,
    "x-default": `${baseUrl}/docs`,
  };

  return [
    { url: baseUrl, alternates: { languages: homeLanguages } },
    { url: `${baseUrl}/ru`, alternates: { languages: homeLanguages } },
    { url: `${baseUrl}/docs`, alternates: { languages: docsLanguages } },
    { url: `${baseUrl}/ru/docs`, alternates: { languages: docsLanguages } },
  ];
}
