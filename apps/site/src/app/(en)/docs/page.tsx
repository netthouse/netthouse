import Link from "next/link";
import { makeSeoMetadata } from "@/lib/seo-metadata";

const API = "https://api.netthouse.com";

function Code({ children, lang = "bash" }: { children: string; lang?: string }) {
  return (
    <div className="mt-4">
      <div className="flex items-center justify-between px-4 py-2 bg-slate-800 rounded-t-lg border-b border-slate-700">
        <span className="text-xs font-mono text-slate-400">{lang}</span>
      </div>
      <pre className="p-4 bg-slate-900 text-slate-100 rounded-b-lg text-xs overflow-x-auto">
        <code>{children}</code>
      </pre>
    </div>
  );
}

export const metadata = makeSeoMetadata("docs", "en");

export default function DocsPage() {
  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-200 sticky top-0 bg-white/90 backdrop-blur z-10">
        <div className="max-w-6xl mx-auto px-6 py-4 flex items-center justify-between">
          <Link href="/">
            <img src="/netthouse-horizontal-color.svg" alt="Netthouse" className="h-8 w-auto" />
          </Link>
          <nav className="flex gap-6 text-sm">
            <Link href="/#features" className="text-slate-600 hover:text-slate-900">
              Features
            </Link>
            <Link href="/docs" className="text-slate-900 font-medium">
              Docs
            </Link>
            <a
              href="https://app.netthouse.com/sign-in?lang=en"
              className="text-slate-600 hover:text-slate-900"
            >
              Sign in
            </a>
          </nav>
        </div>
      </header>

      <div className="max-w-6xl mx-auto px-6 py-12 grid grid-cols-1 lg:grid-cols-4 gap-12">
        <aside className="hidden lg:block">
          <nav className="space-y-2 text-sm sticky top-24">
            <a href="#introduction" className="block text-slate-600 hover:text-slate-900">Introduction</a>
            <a href="#quickstart" className="block text-slate-600 hover:text-slate-900">Quickstart</a>
            <a href="#typescript" className="block text-slate-600 hover:text-slate-900">TypeScript status check</a>
            <a href="#python" className="block text-slate-600 hover:text-slate-900">Python</a>
            <a href="#curl" className="block text-slate-600 hover:text-slate-900">curl (under the hood)</a>
            <a href="#x402" className="block text-slate-600 hover:text-slate-900">x402 protocol</a>
            <a href="#api" className="block text-slate-600 hover:text-slate-900">API reference</a>
            <a href="#live" className="block text-slate-600 hover:text-slate-900">Live catalog</a>
          </nav>
        </aside>

        <main className="lg:col-span-3 space-y-14">
          <section id="introduction">
            <h1 className="text-3xl font-bold">Introduction</h1>
            <p className="mt-4 text-slate-600 leading-relaxed">
              Netthouse is a developer preview for AI-agent payment workflows. It documents
              HTTP-native x402 integration and provides a double-entry ledger with transaction
              tooling. Hosted x402 settlement is currently unavailable.
            </p>
            <div className="mt-6 p-4 bg-amber-50 border border-amber-300 rounded-lg">
              <p className="text-sm text-amber-950">
                <b>Service status:</b> Hosted x402 settlement is currently unavailable. The
                production API returns HTTP 503 for x402 resources, and the current Preview
                catalog does not provide a valid test recipient. Do not send an X-PAYMENT header
                or sign a payment for this hosted demo.
              </p>
            </div>
          </section>

          <section id="quickstart">
            <h2 className="text-2xl font-bold">Read-only status checks</h2>
            <p className="mt-4 text-slate-600">
              These examples make GET requests only. They do not need a wallet, create a signature,
              or send X-PAYMENT. Hosted x402 settlement is unavailable; Production currently returns HTTP 503.
            </p>

            <div className="mt-6 space-y-6">
              <div>
                <h3 className="text-lg font-semibold">1. Check the public catalog</h3>
                <Code lang="typescript">{`const response = await fetch("${API}/discover");
console.log("HTTP status:", response.status);
console.log(await response.json());
// Current Production status: 503 X402_MAINNET_SETTLEMENT_DISABLED`}</Code>
              </div>

              <div>
                <h3 className="text-lg font-semibold">2. Check an x402 resource without paying</h3>
                <Code lang="typescript">{`const response = await fetch("${API}/premium/data");
console.log("HTTP status:", response.status); // Currently: 503`}</Code>
                <p className="mt-2 text-sm text-slate-500">
                  Do not replace this native GET with a payment-capable SDK call while hosted settlement is unavailable.
                </p>
              </div>
            </div>
          </section>

          <section id="typescript">
            <h2 className="text-2xl font-bold">TypeScript: read-only status check</h2>
            <p className="mt-4 text-slate-600 leading-relaxed">
              Use native fetch for a read-only status check. Do not call <code>client.fetch()</code> while hosted settlement is unavailable; a payment-capable client may sign and submit X-PAYMENT.
            </p>

            <Code lang="typescript">{`const response = await fetch("${API}/discover");
const body = await response.json();

console.log("HTTP status:", response.status);
console.log(body);
// Current Production status: 503 X402_MAINNET_SETTLEMENT_DISABLED`}</Code>
          </section>

          <section id="python">
            <h2 className="text-2xl font-bold">Python</h2>
            <p className="mt-4 text-slate-600 leading-relaxed">
              Use <code>requests</code> only for read-only checks. This example does not use a wallet,
              create a signature, or send X-PAYMENT.
            </p>

            <Code lang="python">{`import requests

response = requests.get("${API}/discover", timeout=10)
print("HTTP status:", response.status_code)
print(response.json())
# Current Production status: 503 X402_MAINNET_SETTLEMENT_DISABLED`}</Code>

            <div className="mt-6 p-4 bg-amber-50 border border-amber-200 rounded-lg">
              <p className="text-sm text-amber-900">
                <b>Note:</b> Do not add private keys, EIP-3009 signing, or X-PAYMENT headers to this status check.
                The hosted settlement flow is currently unavailable.
              </p>
            </div>
          </section>

          <section id="curl">
            <h2 className="text-2xl font-bold">curl: read-only status checks</h2>
            <p className="mt-4 text-slate-600 leading-relaxed">
              These commands only send GET requests. The x402 payment flow below is described conceptually; do not sign a payload or send X-PAYMENT.
            </p>

            <div className="mt-6 space-y-6">
              <div>
                <h3 className="text-lg font-semibold">1. Check the current Production catalog</h3>
                <Code>{`curl -i ${API}/discover

# Current response:
HTTP/2 503
{"error":"Base mainnet x402 settlement is temporarily disabled until spend limits and an emergency stop are enforced.","code":"X402_MAINNET_SETTLEMENT_DISABLED"}`}</Code>
              </div>

              <div>
                <h3 className="text-lg font-semibold">2. What an HTTP 402 response means (conceptual)</h3>
                <Code>{`# Concept only — this does not make a request:
# A configured x402 resource can respond with HTTP 402
# and machine-readable payment requirements.
# Production currently returns HTTP 503 instead.`}</Code>
              </div>

              <div>
                <h3 className="text-lg font-semibold">3. Payment signing is unavailable (do not execute)</h3>
                <Code>{`# Do not create an EIP-3009 signature for this hosted demo.
# Settlement is disabled and the Preview recipient is not configured.
# Do not create or send an X-PAYMENT header.`}</Code>
              </div>

              <div>
                <h3 className="text-lg font-semibold">4. Check the resource status without payment</h3>
                <Code>{`curl -i ${API}/premium/data

# Current Production response: HTTP 503
# X402_MAINNET_SETTLEMENT_DISABLED`}</Code>
              </div>
            </div>
          </section>

          <section id="x402">
            <h2 className="text-2xl font-bold">x402 protocol</h2>
            <p className="mt-4 text-slate-600 leading-relaxed">
              x402 turns HTTP 402 «Payment Required» into a machine-readable payment protocol. Flow:
            </p>
            <div className="mt-4 p-4 bg-amber-50 border border-amber-300 rounded-lg">
              <p className="text-sm text-amber-950">
                This is a general protocol description, not an operational Netthouse payment guide. Hosted x402 settlement is unavailable; do not sign or submit a payment.
              </p>
            </div>
            <ol className="mt-4 list-decimal list-inside space-y-2 text-slate-600">
              <li><b>Discover:</b> Agent calls <code>GET /discover</code> to see available resources and prices.</li>
              <li><b>Request:</b> Agent calls a paid resource → server responds <b>402</b> with requirements (amount, currency, recipient).</li>
              <li><b>Sign:</b> Agent signs an EIP-3009 authorization (off-chain USDC transfer permission).</li>
              <li><b>Pay:</b> Agent retries with <b>X-PAYMENT</b> header carrying the signed payload.</li>
              <li><b>Verify:</b> Server verifies signature via facilitator (x402.org).</li>
              <li><b>Settle:</b> Facilitator submits on-chain transaction (gasless for seller).</li>
              <li><b>Serve:</b> Server returns the resource + txHash.</li>
            </ol>

            <div className="mt-6 p-4 bg-slate-50 border border-slate-200 rounded-lg">
              <h4 className="font-semibold text-sm mb-2">Why x402?</h4>
              <ul className="space-y-1 text-sm text-slate-600">
                <li>✓ <b>No accounts:</b> Agent pays with a wallet, not a username/password.</li>
                <li>✓ <b>No registration:</b> No API keys, no OAuth, no onboarding flow.</li>
                <li>✓ <b>One round-trip:</b> Payment happens in the retry, not a separate API call.</li>
                <li>✓ <b>Gasless for sellers:</b> Facilitator pays gas, seller receives USDC directly.</li>
              </ul>
            </div>
          </section>

          <section id="api">
            <h2 className="text-2xl font-bold">API reference</h2>
            <p className="mt-4 p-4 bg-amber-50 border border-amber-300 rounded-lg text-sm text-amber-950">
              x402 endpoints and sample prices below are reference information only. Production currently returns HTTP 503 for x402 resources; the hosted payment flow is unavailable.
            </p>
            <div className="mt-6 overflow-hidden border border-slate-200 rounded-lg">
              <table className="min-w-full text-sm">
                <thead className="bg-slate-50">
                  <tr>
                    <th className="px-4 py-2 text-left font-medium text-slate-500">Method</th>
                    <th className="px-4 py-2 text-left font-medium text-slate-500">Path</th>
                    <th className="px-4 py-2 text-left font-medium text-slate-500">Description</th>
                    <th className="px-4 py-2 text-left font-medium text-slate-500">Auth</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  <Row m="GET" p="/discover" d="List paid resources with prices" a="Public" />
                  <Row m="GET" p="/premium/data" d="Premium data (0.10 USDC)" a="x402" />
                  <Row m="GET" p="/market-data" d="Crypto market snapshot (0.05 USDC)" a="x402" />
                  <Row m="GET" p="/agent-news" d="AI agent ecosystem news (0.10 USDC)" a="x402" />
                  <Row m="GET" p="/fx-rates" d="Real-time FX rates (0.25 USDC)" a="x402" />
                  <Row m="GET" p="/payments" d="List x402 payments" a="Clerk JWT" />
                  <Row m="GET" p="/health" d="API health check" a="Public" />
                  <Row m="POST" p="/organizations" d="Create organization" a="Clerk JWT" />
                  <Row m="GET" p="/organizations" d="List organizations" a="Clerk JWT" />
                  <Row m="POST" p="/accounts" d="Create account" a="Clerk JWT" />
                  <Row m="GET" p="/accounts" d="List accounts" a="Clerk JWT" />
                  <Row m="POST" p="/transactions" d="Post balanced transaction" a="Clerk JWT" />
                  <Row m="GET" p="/transactions" d="List transactions" a="Clerk JWT" />
                  <Row m="GET" p="/clearing" d="Clearing proposal" a="Clerk JWT" />
                  <Row m="POST" p="/clearing/apply" d="Apply netting" a="Clerk JWT" />
                  <Row m="POST" p="/api-keys" d="Issue API key" a="Admin" />
                  <Row m="GET" p="/api-keys" d="List API keys" a="Admin" />
                </tbody>
              </table>
            </div>
            <p className="mt-4 text-sm text-slate-500">
              <b>Auth methods:</b> <code>Public</code> (no auth), <code>x402</code> (X-PAYMENT header), <code>Clerk JWT</code> (Authorization: Bearer &lt;CLERK_SESSION_JWT&gt;). API keys are issued in the dashboard for external integrations and are separate from dashboard authentication.
            </p>
          </section>

          <section id="live">
            <h2 className="text-2xl font-bold">Service status</h2>
            <p className="mt-4 text-slate-600 leading-relaxed">
              The Production API currently returns HTTP 503 for x402 resources because Base mainnet settlement is disabled. Preview advertises Base Sepolia, but its current recipient address is zero. Do not submit a payment payload on either endpoint.
            </p>
            <Code>{`curl ${API}/discover | jq`}</Code>
            <p className="mt-4 text-slate-600">
              We will publish a payment walkthrough only after the Preview has a valid test recipient and the full testnet settlement has been verified. No live x402 settlement is available right now.
            </p>

            <div className="mt-6 grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg">
                <h4 className="font-semibold text-sm mb-2">Network</h4>
                <p className="text-sm text-slate-600">Base mainnet disabled; Preview recipient not ready</p>
              </div>
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg">
                <h4 className="font-semibold text-sm mb-2">Currency</h4>
                <p className="text-sm text-slate-600">No hosted test-token payment flow is currently available</p>
              </div>
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg">
                <h4 className="font-semibold text-sm mb-2">Example price</h4>
                <p className="text-sm text-slate-600">Configured sample prices; not payable currently</p>

              </div>
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg">
                <h4 className="font-semibold text-sm mb-2">Settlement</h4>
                <p className="text-sm text-slate-600">Settlement unavailable</p>
              </div>
            </div>
          </section>

          <section className="pt-8 border-t border-slate-200">
            <div className="p-6 bg-slate-900 text-white rounded-lg">
              <h3 className="text-xl font-bold mb-2">Ready to build?</h3>
              <p className="text-slate-300 mb-4">
                Explore the dashboard and ledger features. Hosted x402 settlement is currently unavailable; check this page again before attempting a payment.
              </p>
              <div className="flex gap-4">
                <a
                  href="https://app.netthouse.com/sign-in?lang=en"
                  className="px-6 py-3 bg-white text-slate-900 rounded-lg font-medium hover:bg-slate-100"
                >
                  Open dashboard →
                </a>
                <a
                  href="https://github.com/netthouse"
                  className="px-6 py-3 bg-slate-800 text-white rounded-lg font-medium hover:bg-slate-700 border border-slate-700"
                  target="_blank"
                >
                  GitHub →
                </a>
              </div>
            </div>
          </section>
        </main>
      </div>
      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto max-w-6xl px-6 py-6 text-sm text-slate-500">
          <a
            href="mailto:support@netthouse.com"
            className="underline-offset-4 hover:text-slate-900 hover:underline"
          >
            Contact support: support@netthouse.com
          </a>
        </div>
      </footer>
    </div>
  );
}

function Row({ m, p, d, a }: { m: string; p: string; d: string; a: string }) {
  const authColor =
    a === "Public" ? "bg-green-100 text-green-700" :
    a === "x402" ? "bg-blue-100 text-blue-700" :
    a === "Clerk JWT" ? "bg-purple-100 text-purple-700" :
      a === "API key" ? "bg-slate-100 text-slate-700" :
    "bg-amber-100 text-amber-700";

  return (
    <tr>
      <td className="px-4 py-2 font-mono text-xs font-semibold text-slate-900">{m}</td>
      <td className="px-4 py-2 font-mono text-xs text-slate-600">{p}</td>
      <td className="px-4 py-2 text-slate-600">{d}</td>
      <td className="px-4 py-2">
        <span className={`px-2 py-1 rounded text-xs font-medium ${authColor}`}>
          {a}
        </span>
      </td>
    </tr>
  );
}
