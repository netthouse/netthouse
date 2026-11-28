import Link from "next/link";
import { cookies } from "next/headers";
import { UserProfile } from "@clerk/nextjs";
import ActiveSessions from "@/components/ActiveSessions";
import LanguageSwitcher from "@/components/LanguageSwitcher";
import { getDictionary, type Locale } from "@/i18n/dictionaries";

export default async function SettingsPage() {
  const cookieStore = await cookies();
  const locale = (cookieStore.get("locale")?.value ?? "en") as Locale;
  const settings = getDictionary(locale).pages.settings;

  const shortcuts = [
    {
      href: "/organizations",
      title: settings.organizationsTitle,
      description: settings.organizationsDescription,
      action: settings.organizationsAction,
    },
    {
      href: "/api-keys",
      title: settings.apiAccessTitle,
      description: settings.apiAccessDescription,
      action: settings.apiKeysAction,
    },
    {
      href: "/billing",
      title: settings.billingTitle,
      description: settings.billingDescription,
      action: settings.billingAction,
    },
  ];

  return (
    <div className="mx-auto w-full max-w-7xl space-y-6 p-4 sm:p-6 lg:p-8">
      <header>
        <h1 className="text-2xl font-bold sm:text-3xl">{settings.title}</h1>
        <p className="mt-1 max-w-3xl text-sm text-slate-600">{settings.subtitle}</p>
      </header>

      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
        <div className="mb-5">
          <h2 className="text-lg font-semibold">{settings.accountSecurityTitle}</h2>
          <p className="mt-1 max-w-3xl text-sm leading-6 text-slate-600">
            {settings.accountSecurityDescription}
          </p>
        </div>
        <div className="min-w-0">
          <UserProfile path="/settings" routing="path" />
        </div>
        <p className="mt-4 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm leading-6 text-blue-950">
          {settings.googlePrerequisite}
        </p>
      </section>

      <ActiveSessions locale={locale} />

      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <article className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
          <h2 className="font-semibold">{settings.languageTitle}</h2>
          <p className="mt-1 min-h-10 text-sm leading-5 text-slate-600">
            {settings.languageDescription}
          </p>
          <div className="mt-4">
            <LanguageSwitcher locale={locale} variant="light" />
          </div>
        </article>

        {shortcuts.map((item) => (
          <article
            key={item.href}
            className="flex flex-col rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5"
          >
            <h2 className="font-semibold">{item.title}</h2>
            <p className="mt-1 flex-1 text-sm leading-5 text-slate-600">
              {item.description}
            </p>
            <Link
              href={item.href}
              className="mt-4 inline-flex min-h-11 items-center self-start rounded-lg border border-slate-300 px-3 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              {item.action}
            </Link>
          </article>
        ))}
      </section>
    </div>
  );
}
