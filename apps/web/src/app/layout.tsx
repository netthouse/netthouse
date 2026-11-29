import type { Metadata } from "next";
import { cookies } from "next/headers";
import { ClerkProvider } from "@clerk/nextjs";
import { auth } from "@clerk/nextjs/server";
import { ruRU } from "@clerk/localizations";
import Sidebar from "@/components/Sidebar";
import MobileNavigation from "@/components/MobileNavigation";
import { getOrgsForUser, getCurrentOrg } from "@/lib/org";
import "./globals.css";

export const metadata: Metadata = {
  title: "Netthouse - Dashboard",
  description: "AI Agent Payments Platform",
  robots: {
    index: false,
    follow: false,
  },
  icons: {
    icon: "/favicon.svg",
  },
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const cookieStore = await cookies();
  const locale = cookieStore.get("locale")?.value ?? "en";
  const { userId } = await auth();
  const orgs = userId ? await getOrgsForUser() : [];
  const currentOrg = userId ? await getCurrentOrg(orgs) : null;

  return (
  <ClerkProvider
  localization={locale === "ru" ? ruRU : undefined}
  allowedRedirectOrigins={["https://app.netthouse.com"]}
>

      <html lang={locale}>
        <body className="min-h-screen overflow-x-hidden bg-slate-50 text-slate-900 antialiased">
          {userId ? (
            <div className="flex h-dvh min-h-0 overflow-hidden">
              <Sidebar
                locale={locale}
                orgs={orgs}
                currentOrgId={currentOrg?.id ?? null}
              />
              <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                <MobileNavigation
                  locale={locale as "en" | "ru"}
                  orgs={orgs}
                  currentOrgId={currentOrg?.id ?? null}
                />
                <main className="min-h-0 min-w-0 flex-1 overflow-y-scroll overscroll-y-contain pb-[calc(5rem+env(safe-area-inset-bottom))] md:pb-0">
                  {children}
                </main>
              </div>
            </div>
          ) : (
            children
          )}
        </body>
      </html>
    </ClerkProvider>
  );
}
