import { makeSeoMetadata } from "@/lib/seo-metadata";

export const metadata = makeSeoMetadata("home", "en");

export default function HomePage() {
  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white">
      {/* Header */}
      <header className="border-b border-slate-200 bg-white/80 backdrop-blur sticky top-0 z-10">
        <div className="max-w-6xl mx-auto px-6 py-4 flex items-center justify-between">
           <a href="/" className="flex items-center">
            <img src="/netthouse-horizontal-color.svg" alt="Netthouse" className="h-8 w-auto" />
          </a>
          <nav className="hidden md:flex gap-8 text-sm">
            <a href="#how" className="text-slate-600 hover:text-slate-900">How it works</a>
            <a href="#features" className="text-slate-600 hover:text-slate-900">Features</a>
            <a href="#use-cases" className="text-slate-600 hover:text-slate-900">Use cases</a>
            <a href="/docs" className="text-slate-600 hover:text-slate-900">Docs</a>
            <a href="#pricing" className="text-slate-600 hover:text-slate-900">Pricing</a>
          </nav>
                    <div className="flex items-center gap-3">
            <div className="flex gap-2 text-xs">
              <a href="/" className="px-2 py-1 bg-slate-900 text-white rounded">EN</a>
              <a href="/ru" className="px-2 py-1 bg-slate-100 text-slate-600 rounded hover:bg-slate-200">RU</a>
            </div>
            <a
              href="https://app.netthouse.com/sign-in?lang=en"
              className="px-4 py-2 bg-slate-900 text-white rounded-md text-sm font-medium hover:bg-slate-800"
            >
              Sign in
            </a>
          </div>
        </div>
      </header>

      {/* Hero */}
      <main>
        <section className="max-w-6xl mx-auto px-6 py-24 text-center">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-100 text-xs font-medium text-amber-900 mb-6">
            <span className="w-2 h-2 rounded-full bg-amber-500"></span>
            Developer preview · x402 settlement currently unavailable
          </div>
          <h1 className="text-5xl md:text-6xl font-bold tracking-tight max-w-4xl mx-auto leading-tight">
            Payments infrastructure
            <br />
            <span className="text-slate-400">for AI agents</span>
          </h1>
          <p className="mt-8 text-xl text-slate-600 max-w-2xl mx-auto leading-relaxed">
            Explore a double-entry ledger and HTTP-native x402 workflows for AI agents.
            Hosted x402 settlement is currently unavailable; review the docs for status
            before attempting a payment.
          </p>
          <div className="mt-10 flex gap-4 justify-center flex-wrap">
            <a
              href="https://app.netthouse.com/sign-in?lang=en"
              className="px-6 py-3 bg-slate-900 text-white rounded-lg font-medium hover:bg-slate-800 shadow-sm"
            >
              Open dashboard →
            </a>
            <a
              href="/docs"
              className="px-6 py-3 bg-white border border-slate-300 rounded-lg font-medium hover:bg-slate-50"
            >
              Read the docs
            </a>
          </div>
        </section>

        {/* How it works */}
        <section id="how" className="border-t border-slate-200 py-24 bg-white">
          <div className="max-w-6xl mx-auto px-6">
            <h2 className="text-3xl font-bold text-center mb-4">How it works</h2>
            <p className="text-center text-slate-600 max-w-2xl mx-auto mb-16">
              Explore account setup, ledger activity, and clearing workflows. Hosted x402 settlement is currently unavailable.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-8">
              <Step num="1" title="Create an org" text="One workspace per team. Isolated data, scoped keys." />
              <Step num="2" title="Issue API keys" text="Admin, write, read, transact — granular permissions out of the box." />
              <Step num="3" title="Review agent activity" text="Explore ledger entries through REST. Hosted x402 settlement is currently unavailable." />
              <Step num="4" title="Review netting" text="Review proposed netting of opposing ledger flows before applying it." />
            </div>
          </div>
        </section>

        {/* Features */}
        <section id="features" className="py-24">
          <div className="max-w-6xl mx-auto px-6">
            <h2 className="text-3xl font-bold text-center mb-16">Built for the agent economy</h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              <Feature
                emoji="📒"
                title="Double-entry ledger"
                description="Every transaction balances. Money is never created or destroyed — only moved between accounts. Audit-ready from day one."
              />
              <Feature
                emoji="⚡"
                title="x402 HTTP payments"
                description="Explore the HTTP 402 and X-PAYMENT request pattern. Hosted x402 settlement is currently unavailable."
              />
              <Feature
                emoji="⚖️"
                title="Automatic clearing"
                description="Review opposing transaction flows together and apply clearing from the workspace."
              />
              <Feature
                emoji="🔑"
                title="Scoped API keys"
                description="Issue keys with fine-grained permissions: admin, write, read, transact. Revoke anytime. No shared secrets."
              />
              <Feature
                emoji="💱"
                title="Multi-currency"
                description="USD, EUR, tokens — each account has its own currency. Balances stay crisp, no cross-rate confusion."
              />
              <Feature
                emoji="🛡️"
                title="Auth & audit"
                description="Every mutation is tied to a Clerk user. Full history of who did what, when, and why."
              />
            </div>
          </div>
        </section>

        {/* Use cases */}
        <section id="use-cases" className="py-24 bg-slate-900 text-white">
          <div className="max-w-6xl mx-auto px-6">
            <h2 className="text-3xl font-bold text-center mb-4">Use cases</h2>
            <p className="text-center text-slate-400 max-w-2xl mx-auto mb-16">
              Developer workflows to explore in the Netthouse preview.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <UseCase
                title="AI agent gateways"
                text="Prototype metered API and agent-gateway workflows. Hosted x402 settlement is not currently available."
              />
              <UseCase
                title="MCP servers"
                text="Explore how HTTP 402 payment requirements could fit into an MCP server, alongside a traceable ledger."
              />
              <UseCase
                title="Agent-to-agent marketplaces"
                text="Model bidirectional agent-service flows and review how clearing groups offsetting transactions."
              />
              <UseCase
                title="Cost attribution"
                text="Explore ledger reporting by organization, agent, or account, and assess whether the preview fits your workflow."
              />
            </div>
          </div>
        </section>

        {/* Pricing */}
        <section id="pricing" className="py-24">
          <div className="max-w-6xl mx-auto px-6">
            <h2 className="text-3xl font-bold text-center mb-4">Simple pricing</h2>
            <p className="text-center text-slate-600 max-w-2xl mx-auto mb-16">
              Plans are shown for preview planning. x402 transaction commissions are not active while hosted settlement is unavailable.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 max-w-6xl mx-auto">
              <Price
                name="Free"
                price="Free"
                desc="For experiments and side projects"
                features={["1 organization", "10k transactions/month", "10% commission per x402 payment", "Community support"]}
                highlight={false}
              />
              <Price
                name="Pro"
                price="$29"
                desc="Per month, per organization"
                features={["Unlimited orgs", "1M transactions/month", "5% commission per x402 payment", "Priority support"]}
                highlight={true}
              />
              <Price
                name="Enterprise"
                price="$299"
                desc="Per month, for regulated workloads"
                features={["Everything in Pro", "10M transactions/month", "2% commission per x402 payment", "SLA, SSO / SAML, dedicated CSM"]}
                highlight={false}
              />
                 </div>
          </div>
        </section>

        {/* CTA */}
        <section className="py-24 bg-slate-50 border-t border-slate-200">
          <div className="max-w-3xl mx-auto px-6 text-center">
            <h2 className="text-3xl font-bold mb-4">Explore the developer preview</h2>
            <p className="text-slate-600 mb-8">
              Review the current x402 status in the docs before attempting a payment. No live x402 settlement is available right now.
            </p>
            <a
              href="https://app.netthouse.com/sign-in?lang=en"
              className="inline-block px-8 py-3 bg-slate-900 text-white rounded-lg font-medium hover:bg-slate-800"
            >
              Create your organization →
            </a>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="border-t border-slate-200 py-12 bg-white">
        <div className="max-w-6xl mx-auto px-6">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-8">
            <div>
        <img src="/netthouse-horizontal-color.svg" alt="Netthouse" className="h-7 w-auto mb-3" />
              <p className="text-sm text-slate-500">
                Payments infrastructure for AI agents.
              </p>
              <a
                href="mailto:support@netthouse.com"
                className="mt-3 inline-block text-sm text-slate-500 underline-offset-4 hover:text-slate-900 hover:underline"
              >
                support@netthouse.com
              </a>
            </div>
            <FooterCol
  title="Product"
  links={[
    { label: "Features", href: "/#features" },
    { label: "Pricing", href: "/#pricing" },
    { label: "Docs", href: "/docs" },
  ]}
/>
<FooterCol
  title="Resources"
  links={[
    { label: "GitHub", href: "https://github.com/netthouse" },
    { label: "Dashboard", href: "https://app.netthouse.com/sign-in?lang=en" },
  ]}
/>
<FooterCol
  title="API"
  links={[
    { label: "API health", href: "https://api.netthouse.com/health" },
  ]}
/>

          </div>
          <div className="mt-12 pt-6 border-t border-slate-200 text-center text-sm text-slate-500">
            © 2026 Netthouse. Built with ❤️ for the agent economy.
          </div>
        </div>
      </footer>
    </div>
  );
}

function Step({ num, title, text }: { num: string; title: string; text: string }) {
  return (
    <div className="text-center">
      <div className="w-12 h-12 rounded-full bg-slate-900 text-white font-bold text-lg flex items-center justify-center mx-auto mb-4">
        {num}
      </div>
      <h3 className="text-lg font-semibold mb-2">{title}</h3>
      <p className="text-sm text-slate-600">{text}</p>
    </div>
  );
}

function Feature({ emoji, title, description }: { emoji: string; title: string; description: string }) {
  return (
    <div className="p-6 bg-white border border-slate-200 rounded-lg">
      <div className="text-3xl mb-3">{emoji}</div>
      <h3 className="text-lg font-semibold mb-2">{title}</h3>
      <p className="text-slate-600 text-sm leading-relaxed">{description}</p>
    </div>
  );
}

function UseCase({ title, text }: { title: string; text: string }) {
  return (
    <div className="p-6 bg-slate-800 rounded-lg border border-slate-700">
      <h3 className="text-lg font-semibold mb-2 text-white">{title}</h3>
      <p className="text-slate-400 text-sm leading-relaxed">{text}</p>
    </div>
  );
}

function Price({
  name,
  price,
  desc,
  features,
  highlight,
}: {
  name: string;
  price: string;
  desc: string;
  features: string[];
  highlight: boolean;
}) {
  return (
    <div
      className={`p-6 rounded-lg border ${
        highlight
          ? "bg-slate-900 text-white border-slate-900 shadow-xl scale-105"
          : "bg-white border-slate-200"
      }`}
    >
      <h3 className={`text-lg font-semibold ${highlight ? "text-white" : "text-slate-900"}`}>{name}</h3>
      <div className="mt-3 flex items-baseline gap-1">
        <span className={`text-4xl font-bold ${highlight ? "text-white" : "text-slate-900"}`}>{price}</span>
        {price !== "Free" && price !== "Custom" && (
          <span className={`text-sm ${highlight ? "text-slate-400" : "text-slate-500"}`}>/mo</span>
        )}
      </div>
      <p className={`mt-2 text-sm ${highlight ? "text-slate-400" : "text-slate-600"}`}>{desc}</p>
      <ul className={`mt-6 space-y-2 text-sm ${highlight ? "text-slate-300" : "text-slate-600"}`}>
        {features.map((f) => (
          <li key={f} className="flex gap-2">
            <span className={highlight ? "text-green-400" : "text-green-600"}>✓</span>
            {f}
          </li>
        ))}
      </ul>
    </div>
  );
}

function FooterCol({
  title,
  links,
}: {
  title: string;
  links: { label: string; href: string }[];
}) {
  return (
    <div>
      <h4 className="font-semibold text-sm mb-3">{title}</h4>
      <ul className="space-y-2">
        {links.map((link) => {
          const isExternal = link.href.startsWith("http" );

          return (
            <li key={link.href}>
              <a
                href={link.href}
                target={isExternal ? "_blank" : undefined}
                rel={isExternal ? "noreferrer" : undefined}
                className="text-sm text-slate-500 hover:text-slate-900"
              >
                {link.label}
              </a>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
