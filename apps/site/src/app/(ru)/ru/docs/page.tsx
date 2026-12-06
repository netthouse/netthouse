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

export const metadata = makeSeoMetadata("docs", "ru");
export const revalidate = 0;
export default function DocsPageRU() {
  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-200 sticky top-0 bg-white/90 backdrop-blur z-10">
        <div className="max-w-6xl mx-auto px-6 py-4 flex items-center justify-between">
          <Link href="/ru">
            <img src="/netthouse-horizontal-color.svg" alt="Netthouse" className="h-8 w-auto" />
          </Link>
          <nav className="flex gap-6 text-sm">
            <Link href="/ru/#features" className="text-slate-600 hover:text-slate-900">
              Возможности
            </Link>
            <Link href="/ru/docs" className="text-slate-900 font-medium">
              Документация
            </Link>
            <div className="flex gap-2 text-xs items-center">
              <a href="/docs" className="px-2 py-1 bg-slate-100 text-slate-600 rounded hover:bg-slate-200">EN</a>
              <a href="/ru/docs" className="px-2 py-1 bg-slate-900 text-white rounded">RU</a>
            </div>
            <a
              href="https://app.netthouse.com/sign-in?lang=ru"
              className="text-slate-600 hover:text-slate-900"
            >
              Войти
            </a>
          </nav>
        </div>
      </header>

      <div className="max-w-6xl mx-auto px-6 py-12 grid grid-cols-1 lg:grid-cols-4 gap-12">
        <aside className="hidden lg:block">
          <nav className="space-y-2 text-sm sticky top-24">
            <a href="#introduction" className="block text-slate-600 hover:text-slate-900">Введение</a>
            <a href="#quickstart" className="block text-slate-600 hover:text-slate-900">Быстрый старт</a>
            <a href="#typescript" className="block text-slate-600 hover:text-slate-900">TypeScript: статус</a>
            <a href="#python" className="block text-slate-600 hover:text-slate-900">Python</a>
            <a href="#curl" className="block text-slate-600 hover:text-slate-900">curl (под капотом)</a>
            <a href="#x402" className="block text-slate-600 hover:text-slate-900">Протокол x402</a>
            <a href="#api" className="block text-slate-600 hover:text-slate-900">API reference</a>
            <a href="#live" className="block text-slate-600 hover:text-slate-900">Статус x402</a>
          </nav>
        </aside>

        <main className="lg:col-span-3 space-y-14">
          <section id="introduction">
            <h1 className="text-3xl font-bold">Введение</h1>
            <p className="mt-4 text-slate-600 leading-relaxed">
              Netthouse — developer preview для платёжных сценариев AI-агентов. Здесь описаны
              HTTP-native схемы x402 и инструменты реестра двойной записи. Проведение x402-платежей
              через hosted Netthouse settlement сейчас недоступно.
            </p>
            <div className="mt-6 p-4 bg-amber-50 border border-amber-300 rounded-lg">
              <p className="text-sm text-amber-950">
                <b>Текущий статус:</b> Production API возвращает HTTP 503 для x402-ресурсов. В Preview
                сейчас нет корректного адреса получателя. Не подписывайте платежи и не отправляйте
                заголовок X-PAYMENT для hosted demo.
              </p>
            </div>
          </section>

          <section id="quickstart">
            <h2 className="text-2xl font-bold">Пример интеграции (не живой платёж)</h2>
            <p className="mt-4 text-slate-600">
              Примеры ниже описывают интеграционный сценарий. Hosted x402 settlement сейчас недоступен;
              не запускайте код, который подписывает или отправляет платёж.
            </p>

            <div className="mt-6 space-y-6">
              <div>
                <h3 className="text-lg font-semibold">1. Установите SDK</h3>
                <Code lang="bash">{`npm install @netthouse/sdk`}</Code>
                <p className="mt-2 text-sm text-slate-500">
                  Или с GitHub: <code className="px-2 py-1 bg-slate-100 rounded text-xs">npm install github:netthouse/sdk-typescript</code>
                </p>
              </div>

              <div>
                <h3 className="text-lg font-semibold">2. Проверьте каталог (только GET)</h3>
                <Code lang="typescript">{`const response = await fetch("${API}/discover");
console.log("HTTP status:", response.status); // Сейчас: 503`}</Code>
                <p className="mt-2 text-sm text-slate-500">
                  Это read-only запрос без кошелька и оплаты. Production отвечает 503, а Preview не имеет корректного получателя. Не создавайте и не пополняйте кошелёк для hosted demo.
                </p>
              </div>

              <div>
                <h3 className="text-lg font-semibold">3. Оплата сейчас недоступна</h3>
                <Code lang="typescript">{`const response = await fetch("${API}/premium/data");
console.log("HTTP status:", response.status); // Сейчас: 503`}</Code>
                <p className="mt-2 text-sm text-slate-500">
                  Это read-only GET без кошелька и подписи. Не заменяйте его на платёжный вызов, пока hosted settlement недоступен.
                </p>
              </div>
            </div>
          </section>

          <section id="typescript">
            <h2 className="text-2xl font-bold">TypeScript: read-only проверка статуса</h2>
            <p className="mt-4 text-slate-600 leading-relaxed">
              Пример показывает интеграционную схему, но не является рабочим платежом. SDK-метод
              <code> client.fetch()</code> может автоматически подписать и отправить X-PAYMENT.
              Не запускайте его, пока hosted settlement недоступен.
            </p>

            <Code lang="typescript">{`const response = await fetch("${API}/discover");
const body = await response.json();

console.log("HTTP status:", response.status);
console.log(body);
// Текущий Production-статус: 503 X402_MAINNET_SETTLEMENT_DISABLED`}</Code>

            <div className="mt-6 p-4 bg-slate-50 border border-slate-200 rounded-lg">
              <h4 className="font-semibold text-sm mb-2">API Reference</h4>
              <ul className="space-y-2 text-sm text-slate-600">
                <li><code className="px-2 py-1 bg-white rounded text-xs">client.discover(baseUrl)</code> → <code>DiscoveredResource[]</code></li>
                <li><code className="px-2 py-1 bg-white rounded text-xs">client.fetch(url, init?)</code> → <code>{`{ response: Response, paid: boolean, paymentHeader?: string }`}</code></li>
                <li><code className="px-2 py-1 bg-white rounded text-xs">client.address</code> → <code>0x{`{string}`}</code></li>
              </ul>
            </div>
          </section>

          <section id="python">
            <h2 className="text-2xl font-bold">Python</h2>
            <p className="mt-4 text-slate-600 leading-relaxed">
              Официального Python SDK ещё нет. x402 — HTTP-протокол, но hosted settlement Netthouse
              сейчас недоступен. Не используйте примеры для подписи или отправки платежей.
            </p>

            <Code lang="python">{`import requests

response = requests.get("${API}/discover", timeout=10)
print(response.status_code)
print(response.json())
# Сейчас Production возвращает 503 X402_MAINNET_SETTLEMENT_DISABLED
# Read-only GET: без кошелька, подписи и X-PAYMENT.`}</Code>

            <div className="mt-6 p-4 bg-amber-50 border border-amber-200 rounded-lg">
              <p className="text-sm text-amber-900">
                <b>Примечание:</b> Не вводите private key и не формируйте EIP-3009-подпись для hosted demo.
                Текущий статус можно проверить <a href="#curl" className="underline">read-only запросом с curl</a>.
              </p>
            </div>
          </section>

          <section id="curl">
            <h2 className="text-2xl font-bold">curl: проверка статуса без оплаты</h2>
            <p className="mt-4 text-slate-600 leading-relaxed">
              Эти GET-запросы только читают статус. Они не требуют кошелька, не подписывают платёж
              и не отправляют X-PAYMENT.
            </p>

            <div className="mt-6 space-y-6">
              <div>
                <h3 className="text-lg font-semibold">1. Проверка каталога Production</h3>
                <Code>{`curl ${API}/discover

HTTP/2 503
{"error":"Base mainnet x402 settlement is temporarily disabled until spend limits and an emergency stop are enforced.","code":"X402_MAINNET_SETTLEMENT_DISABLED"}`}</Code>
              </div>

              <div>
                <h3 className="text-lg font-semibold">2. Пример 402 после включения сервиса (не текущий ответ)</h3>
                <Code>{`curl -i ${API}/premium/data

# Иллюстрация протокола; Production сейчас возвращает 503, а не 402.
HTTP/1.1 402 Payment Required
x-payment-requirements: {"scheme":"exact","network":"base-sepolia",...}

{
  "error": "Payment required",
  "requirements": { ... }
}`}</Code>
              </div>

              <div>
                <h3 className="text-lg font-semibold">3. Шаг подписи — только описание протокола</h3>
                <Code>{`# Не выполняйте шаг подписи для hosted demo.
# Settlement отключён, а Preview-получатель не настроен.
# Не создавайте EIP-3009-подпись и не формируйте X-PAYMENT.`}</Code>
              </div>

              <div>
                <h3 className="text-lg font-semibold">4. Проверка статуса ресурса без оплаты</h3>
                <Code>{`# Не отправляйте X-PAYMENT.
curl -i ${API}/premium/data

# Текущий ответ Production: HTTP 503 X402_MAINNET_SETTLEMENT_DISABLED`}</Code>
              </div>
            </div>
          </section>

          <section id="x402">
            <h2 className="text-2xl font-bold">Протокол x402</h2>
            <p className="mt-4 text-slate-600 leading-relaxed">
              x402 превращает HTTP 402 «Payment Required» в машиночитаемый платёжный протокол. Поток:
            </p>
            <div className="mt-4 p-4 bg-amber-50 border border-amber-300 rounded-lg">
              <p className="text-sm text-amber-950">
                Это описание протокола в общем виде, а не работающая инструкция для Netthouse. Hosted
                x402 settlement сейчас недоступен; не подписывайте и не отправляйте платёж.
              </p>
            </div>
            <ol className="mt-4 list-decimal list-inside space-y-2 text-slate-600">
              <li><b>Обнаружение:</b> Агент вызывает <code>GET /discover</code> чтобы увидеть доступные ресурсы и цены.</li>
              <li><b>Запрос:</b> Агент вызывает платный ресурс → сервер отвечает <b>402</b> с требованиями (сумма, валюта, получатель).</li>
              <li><b>Подпись:</b> Агент подписывает авторизацию EIP-3009 (офф-чейн разрешение на перевод USDC).</li>
              <li><b>Оплата:</b> Агент повторяет запрос с заголовком <b>X-PAYMENT</b>, несущим подписанный payload.</li>
              <li><b>Проверка:</b> Сервер проверяет подпись через фасилитатор (x402.org).</li>
              <li><b>Расчёт:</b> Фасилитатор отправляет он-чейн транзакцию (без газа для продавца).</li>
              <li><b>Отдача:</b> Сервер возвращает ресурс + txHash.</li>
            </ol>

            <div className="mt-6 p-4 bg-slate-50 border border-slate-200 rounded-lg">
              <h4 className="font-semibold text-sm mb-2">Почему x402?</h4>
              <ul className="space-y-1 text-sm text-slate-600">
                <li>✓ <b>Без аккаунтов:</b> Агент платит кошельком, а не логином/паролем.</li>
                <li>✓ <b>Без регистрации:</b> Никаких API-ключей, OAuth, онбординга.</li>
                <li>✓ <b>Один round-trip:</b> Оплата происходит в повторной попытке, а не отдельным API-вызовом.</li>
                <li>✓ <b>Без газа для продавца:</b> Фасилитатор платит газ, продавец получает USDC напрямую.</li>
              </ul>
            </div>
          </section>

          <section id="api">
            <h2 className="text-2xl font-bold">API reference</h2>
            <p className="mt-4 p-4 bg-amber-50 border border-amber-300 rounded-lg text-sm text-amber-950">
              x402-ресурсы перечислены как справочная схема и сейчас недоступны: Production API возвращает 503.
              Приведённые цены не означают, что платёж можно провести.
            </p>
            <div className="mt-6 overflow-hidden border border-slate-200 rounded-lg">
              <table className="min-w-full text-sm">
                <thead className="bg-slate-50">
                  <tr>
                    <th className="px-4 py-2 text-left font-medium text-slate-500">Метод</th>
                    <th className="px-4 py-2 text-left font-medium text-slate-500">Путь</th>
                    <th className="px-4 py-2 text-left font-medium text-slate-500">Описание</th>
                    <th className="px-4 py-2 text-left font-medium text-slate-500">Авторизация</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  <Row m="GET" p="/discover" d="Список платных ресурсов с ценами" a="Public" />
                  <Row m="GET" p="/premium/data" d="Премиум данные (0.10 USDC)" a="x402" />
                  <Row m="GET" p="/market-data" d="Криптовалютный снимок рынка (0.05 USDC)" a="x402" />
                  <Row m="GET" p="/agent-news" d="Новости экосистемы AI-агентов (0.10 USDC)" a="x402" />
                  <Row m="GET" p="/fx-rates" d="Курсы валют в реальном времени (0.25 USDC)" a="x402" />
                  <Row m="GET" p="/payments" d="Список x402-платежей" a="Clerk JWT" />
                  <Row m="GET" p="/health" d="Проверка здоровья API" a="Public" />
                  <Row m="POST" p="/organizations" d="Создать организацию" a="Clerk JWT" />
                  <Row m="GET" p="/organizations" d="Список организаций" a="Clerk JWT" />
                  <Row m="POST" p="/accounts" d="Создать счёт" a="Clerk JWT" />
                  <Row m="GET" p="/accounts" d="Список счетов" a="Clerk JWT" />
                  <Row m="POST" p="/transactions" d="Отправить сбалансированную транзакцию" a="Clerk JWT" />
                  <Row m="GET" p="/transactions" d="Список транзакций" a="Clerk JWT" />
                  <Row m="GET" p="/clearing" d="Предложение клиринга" a="Clerk JWT" />
                  <Row m="POST" p="/clearing/apply" d="Применить неттинг" a="Clerk JWT" />
                  <Row m="POST" p="/api-keys" d="Выпустить API-ключ" a="Clerk JWT" />
                  <Row m="GET" p="/api-keys" d="Список API-ключей" a="Clerk JWT" />
                </tbody>
              </table>
            </div>
            <p className="mt-4 text-sm text-slate-500">
              <b>Способы авторизации:</b> <code>Public</code> (без авторизации), <code>x402</code> (заголовок X-PAYMENT), <code>Clerk JWT</code> (Authorization: Bearer &lt;CLERK_SESSION_JWT&gt;). API-ключи выдаются в dashboard для внешних интеграций и не заменяют авторизацию dashboard через Clerk.
              </p>
          </section>

          <section id="live">
            <h2 className="text-2xl font-bold">Текущий статус x402</h2>
            <p className="mt-4 text-slate-600 leading-relaxed">
              Production API сейчас возвращает HTTP 503 для x402-ресурсов: settlement в Base mainnet отключён.
              Preview заявляет Base Sepolia, но текущий адрес получателя не настроен корректно. Не отправляйте
              платёж ни в Production, ни в Preview.
            </p>
            <Code>{`curl ${API}/discover | jq`}</Code>
            <p className="mt-4 text-slate-600">
              Примерные суммы и адреса из старых фрагментов документации не являются действующими реквизитами.
              Не используйте реальные средства и не подписывайте тестовый payload, пока не появится отдельная
              проверенная инструкция.
            </p>

            <div className="mt-6 grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg">
                <h4 className="font-semibold text-sm mb-2">Сеть</h4>
                <p className="text-sm text-slate-600">Production: отключено; Preview: получатель не настроен</p>
              </div>
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg">
                <h4 className="font-semibold text-sm mb-2">Валюта</h4>
                <p className="text-sm text-slate-600">Тестовые токены не отправлять</p>
              </div>
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg">
                <h4 className="font-semibold text-sm mb-2">Пример цены</h4>
                <p className="text-sm text-slate-600">Справочные значения; сейчас не оплачиваются</p>

              </div>
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg">
                <h4 className="font-semibold text-sm mb-2">Расчёт</h4>
                <p className="text-sm text-slate-600">Недоступен</p>
              </div>
            </div>
          </section>

          <section className="pt-8 border-t border-slate-200">
            <div className="p-6 bg-slate-900 text-white rounded-lg">
              <h3 className="text-xl font-bold mb-2">Готовы создавать?</h3>
              <p className="text-slate-300 mb-4">
                Изучите доступные функции developer preview. Не отправляйте X-PAYMENT и не подписывайте
                платежи, пока статус x402 не будет обновлён.
              </p>
              <div className="flex gap-4">
                <a
                  href="https://app.netthouse.com/sign-in?lang=ru"
                  className="px-6 py-3 bg-white text-slate-900 rounded-lg font-medium hover:bg-slate-100"
                >
                  Открыть дашборд →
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
            Поддержка: support@netthouse.com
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
