"use client";

import { useRouter } from "next/navigation";

type Variant = "dark" | "light";

export default function LanguageSwitcher({
  locale,
  variant = "dark",
}: {
  locale: string;
  variant?: Variant;
}) {
  const router = useRouter();
  const styles = variant === "light"
    ? {
        container: "border-slate-300 bg-white",
        active: "bg-slate-900 text-white",
        inactive: "text-slate-600 hover:bg-slate-100",
      }
    : {
        container: "border-slate-700",
        active: "bg-slate-700 text-white",
        inactive: "text-slate-300 hover:bg-slate-800",
      };

  const setLocale = (next: string) => {
    document.cookie = `locale=${next}; path=/; max-age=31536000`;
    router.refresh();
  };

  const buttonClass = "min-h-11 min-w-12 px-3 py-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500";

  return (
    <div
      role="group"
      aria-label={locale === "ru" ? "Язык интерфейса" : "Interface language"}
      className={`inline-flex overflow-hidden rounded-md border ${styles.container}`}
    >
      <button
        type="button"
        onClick={() => setLocale("en")}
        aria-pressed={locale === "en"}
        className={`${buttonClass} ${locale === "en" ? styles.active : styles.inactive}`}
      >
        EN
      </button>
      <button
        type="button"
        onClick={() => setLocale("ru")}
        aria-pressed={locale === "ru"}
        className={`${buttonClass} ${locale === "ru" ? styles.active : styles.inactive}`}
      >
        RU
      </button>
    </div>
  );
}
