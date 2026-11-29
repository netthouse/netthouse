"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { SignOutButton, useUser } from "@clerk/nextjs";
import { getDictionary } from "@/i18n/dictionaries";
import LanguageSwitcher from "@/components/LanguageSwitcher";
import OrgSwitcher from "@/components/OrgSwitcher";

type Org = { id: string; name: string; slug: string };

export default function Sidebar({
  locale,
  orgs,
  currentOrgId,
}: {
  locale: string;
  orgs: Org[];
  currentOrgId: string | null;
}) {
  const pathname = usePathname();
  const { user } = useUser();
  const t = getDictionary(locale);

  const navItems = [
    { href: "/", label: t.nav.dashboard },
    { href: "/organizations", label: t.nav.organizations },
    { href: "/accounts", label: t.nav.accounts },
    { href: "/transactions", label: t.nav.transactions },
    { href: "/api-keys", label: t.nav.apiKeys },
    { href: "/clearing", label: t.nav.clearing },
    { href: "/payments", label: t.nav.payments },
    { href: "/commission", label: t.nav.commission },
    { href: "/billing", label: t.nav.billing ?? "Billing" },
    { href: "/settings", label: t.nav.settings },
  ];

  return (
    <aside className="hidden h-dvh min-h-0 w-64 shrink-0 flex-col overflow-y-hidden bg-slate-900 p-4 text-white md:flex">
      <div className="mb-6">
        <img src="/netthouse-horizontal-white.svg" alt="Netthouse" className="h-8 w-auto" />
        <p className="text-xs text-slate-400 mt-1">{t.tagline}</p>
      </div>

      <OrgSwitcher orgs={orgs} currentOrgId={currentOrgId} locale={locale} />

      <div className="mb-6">
        <LanguageSwitcher locale={locale} />
      </div>

      <nav className="sidebar-nav-scroll min-h-0 flex-1 overflow-y-auto space-y-1">
        {navItems.map((item) => {
          const isActive =
            item.href === "/"
              ? pathname === "/"
              : pathname.startsWith(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`block px-3 py-2 rounded-md text-sm transition-colors ${
                isActive
                  ? "bg-slate-700 text-white font-medium"
                  : "text-slate-300 hover:bg-slate-800 hover:text-white"
              }`}
            >
              {item.label}
            </Link>
          );
        })}
      </nav>

      <div className="shrink-0 pt-4 border-t border-slate-700">
        {user && (
          <div className="mb-3 px-3">
            <p className="text-sm font-medium truncate">
              {user.fullName ?? user.primaryEmailAddress?.emailAddress}
            </p>
            <p className="text-xs text-slate-400 truncate">
              {user.primaryEmailAddress?.emailAddress}
            </p>
          </div>
        )}
        <a
          href="mailto:support@netthouse.com"
          className="mb-3 flex flex-col rounded-md px-3 py-2 text-slate-300 transition-colors hover:bg-slate-800 hover:text-white"
        >
          <span className="text-sm">{t.common.contactSupport}</span>
          <span className="mt-1 text-xs text-slate-400">support@netthouse.com</span>
        </a>
        <SignOutButton>
          <button className="w-full px-3 py-2 rounded-md text-sm text-slate-300 hover:bg-slate-800 hover:text-white transition-colors text-left">
            {t.signOut}
          </button>
        </SignOutButton>
      </div>
    </aside>
  );
}
