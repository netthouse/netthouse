import { makeSeoMetadata } from "@/lib/seo-metadata";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export const metadata = makeSeoMetadata("home", "ru");

export default function HomePageRU() {
  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white">
      <header className="border-b border-slate-200 bg-white/80 backdrop-blur sticky top-0 z-10">
        <div className="max-w-6xl mx-auto px-6 py-4 flex items-center justify-between">
           <a href="/ru" className="flex items-center">
            <img src="/netthouse-horizontal-color.svg" alt="Netthouse" className="h-8 w-auto" />
          </a>
          <nav className="hidden md:flex gap-8 text-sm">
            <a href="#how" className="text-slate-600 hover:text-slate-900">Как работает</a>
            <a href="#features" className="text-slate-600 hover:text-slate-900">Возможности</a>
            <a href="#use-cases" className="text-slate-600 hover:text-slate-900">Применение</a>
            <a href="/ru/docs" className="text-slate-600 hover:text-slate-900">Документация</a>
            <a href="#pricing" className="text-slate-600 hover:text-slate-900">Тарифы</a>
          </nav>
          <div className="flex items-center gap-3">
            <div className="flex gap-2 text-xs">
              <a href="/" className="px-2 py-1 bg-slate-100 text-slate-600 rounded hover:bg-slate-200">EN</a>
              <a href="/ru" className="px-2 py-1 bg-slate-900 text-white rounded">RU</a>
            </div>
            <a
              href="https://app.netthouse.com/sign-in?lang=ru"
              className="px-4 py-2 bg-slate-900 text-white rounded-md text-sm font-medium hover:bg-slate-800"
            >
              Войти
            </a>
          </div>
        </div>
      </header>

      <main>
        <section className="max-w-6xl mx-auto px-6 py-24 text-center">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-100 text-xs font-medium text-amber-900 mb-6">
            <span className="w-2 h-2 rounded-full bg-amber-500"></span>
            Предварительная версия · x402-платежи сейчас недоступны
          </div>
          <h1 className="text-5xl md:text-6xl font-bold tracking-tight max-w-4xl mx-auto leading-tight">
            Платёжная инфраструктура
            <br />
            <span className="text-slate-400">для AI-агентов</span>
          </h1>
          <p className="mt-8 text-xl text-slate-600 max-w-2xl mx-auto leading-relaxed">
            Изучите реестр двойной записи и сценарии интеграции x402 по HTTP для AI-агентов. Проведение x402-платежей через Netthouse сейчас недоступно; перед попыткой оплаты проверьте статус в документации.
          </p>
          <div className="mt-10 flex gap-4 justify-center flex-wrap">
            <a
              href="https://app.netthouse.com/sign-in?lang=ru"
              className="px-6 py-3 bg-slate-900 text-white rounded-lg font-medium hover:bg-slate-800 shadow-sm"
            >
              Открыть дашборд →
            </a>
            <a
              href="/ru/docs"
              className="px-6 py-3 bg-white border border-slate-300 rounded-lg font-medium hover:bg-slate-50"
            >
              Читать документацию
            </a>
          </div>
        </section>

        <section id="how" className="border-t border-slate-200 py-24 bg-white">
          <div className="max-w-6xl mx-auto px-6">
            <h2 className="text-3xl font-bold text-center mb-4">Как это работает</h2>
            <p className="text-center text-slate-600 max-w-2xl mx-auto mb-16">
              Изучите работу организаций, реестра и клиринга в developer preview. Hosted x402 settlement сейчас недоступен.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-8">
              <Step num="1" title="Создайте организацию" text="Одно рабочее пространство на команду. Изолированные данные, ограниченные ключи." />
              <Step num="2" title="Выпустите API-ключи" text="Admin, write, read, transact — гранулярные права из коробки." />
              <Step num="3" title="Изучите операции" text="Просматривайте записи реестра через REST. Hosted x402 settlement сейчас недоступен." />
              <Step num="4" title="Проверьте клиринг" text="Просматривайте предложения по взаимозачёту встречных потоков перед применением." />
            </div>
          </div>
        </section>

        <section id="features" className="py-24">
          <div className="max-w-6xl mx-auto px-6">
            <h2 className="text-3xl font-bold text-center mb-16">Создано для экономики агентов</h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              <Feature
                emoji="📒"
                title="Двойная запись"
                description="Модель двойной записи фиксирует сбалансированные перемещения между счетами и помогает проверять историю операций."
              />
              <Feature
                emoji="⚡"
                title="x402 HTTP-платежи"
                description="Изучите схему HTTP 402 и заголовок X-PAYMENT. Проведение платежей через hosted Netthouse settlement сейчас недоступно; не отправляйте X-PAYMENT."
              />
              <Feature
                emoji="⚖️"
                title="Автоматический клиринг"
                description="Просматривайте встречные потоки и предложения по взаимозачёту в реестре; проверяйте их перед применением."
              />
              <Feature
                emoji="🔑"
                title="API-ключи с правами"
                description="Выпускайте ключи с гранулярными правами: admin, write, read, transact. Отзывайте в любой момент. Никаких общих секретов."
              />
              <Feature
                emoji="💱"
                title="Мультивалютность"
                description="USD, EUR, токены — у каждого счёта своя валюта. Балансы остаются точными, без путаницы с кросс-курсами."
              />
              <Feature
                emoji="🛡️"
                title="Аутентификация и аудит"
                description="Каждое изменение привязано к пользователю Clerk. Полная история кто, что, когда и почему сделал."
              />
            </div>
          </div>
        </section>

        <section id="use-cases" className="py-24 bg-slate-900 text-white">
          <div className="max-w-6xl mx-auto px-6">
            <h2 className="text-3xl font-bold text-center mb-4">Применение</h2>
            <p className="text-center text-slate-400 max-w-2xl mx-auto mb-16">
              Примеры процессов для оценки в developer preview.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <UseCase
                title="Шлюзы для AI-агентов"
                text="Изучите сценарий тарификации по запросам к LLM, API-инструментам и источникам данных. Проведение x402-платежей через Netthouse пока недоступно."
              />
              <UseCase
                title="MCP-серверы"
                text="Оцените, как требования HTTP 402 могут применяться в MCP-сервере; hosted x402 settlement сейчас недоступен."
              />
              <UseCase
                title="Маркетплейсы агент-агент"
                text="Моделируйте двусторонние потоки услуг в реестре и изучайте взаимозачёт. Живое проведение x402-платежей недоступно."
              />
              <UseCase
                title="Атрибуция затрат"
                text="Просматривайте записи по организации, агенту или счёту и оцените, подходит ли отчётность вашему процессу."
              />
            </div>
          </div>
        </section>

        <section id="pricing" className="py-24">
          <div className="max-w-6xl mx-auto px-6">
            <h2 className="text-3xl font-bold text-center mb-4">Простые тарифы</h2>
            <p className="text-center text-slate-600 max-w-2xl mx-auto mb-16">
              Тарифы приведены для оценки preview. Комиссии x402 не взимаются, пока hosted settlement недоступен.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 max-w-6xl mx-auto">
              <Price
                name="Free"
                price="Бесплатно"
                desc="Для экспериментов и пет-проектов"
                features={["1 организация", "10k транзакций/месяц", "Комиссия 10% с x402-платежа", "Поддержка сообщества"]}
                highlight={false}
              />
              <Price
                name="Pro"
                price="$29"
                desc="В месяц, за организацию"
                features={["Неограниченно организаций", "1M транзакций/месяц", "Комиссия 5% с x402-платежа", "Приоритетная поддержка"]}
                highlight={true}
              />
              <Price
                name="Enterprise"
                price="$299"
                desc="В месяц, для регулируемых нагрузок"
                features={["Всё из Pro", "10M транзакций/месяц", "Комиссия 2% с x402-платежа", "SLA, SSO / SAML, выделенный CSM"]}
                highlight={false}
              />
            </div>
          </div>
        </section>

        <section className="py-24 bg-slate-50 border-t border-slate-200">
          <div className="max-w-3xl mx-auto px-6 text-center">
            <h2 className="text-3xl font-bold mb-4">Изучите developer preview</h2>
            <p className="text-slate-600 mb-8">
              Войдите, чтобы посмотреть доступные функции кабинета. Hosted x402 settlement сейчас недоступен; перед любыми платежами проверьте актуальный статус.
            </p>
            <a
              href="https://app.netthouse.com/sign-in?lang=ru"
              className="inline-block px-8 py-3 bg-slate-900 text-white rounded-lg font-medium hover:bg-slate-800"
            >
              Войти в кабинет →
            </a>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 py-12 bg-white">
        <div className="max-w-6xl mx-auto px-6">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-8">
            <div>
        <img src="/netthouse-horizontal-color.svg" alt="Netthouse" className="h-7 w-auto mb-3" />
              <p className="text-sm text-slate-500">
                Платёжная инфраструктура для AI-агентов.
              </p>
              <a
                href="mailto:support@netthouse.com"
                className="mt-3 inline-block text-sm text-slate-500 underline-offset-4 hover:text-slate-900 hover:underline"
              >
                support@netthouse.com
              </a>
            </div>
           <FooterCol
  title="Продукт"
  links={[
    { label: "Возможности", href: "/ru#features" },
    { label: "Тарифы", href: "/ru#pricing" },
    { label: "Документация", href: "/ru/docs" },
  ]}
/>
<FooterCol
  title="Ресурсы"
  links={[
    { label: "GitHub", href: "https://github.com/netthouse" },
    { label: "Дашборд", href: "https://app.netthouse.com/sign-in?lang=ru" },
  ]}
/>
<FooterCol
  title="API"
  links={[
    { label: "Состояние API", href: "https://api.netthouse.com/health" },
  ]}
/>

          </div>
          <div className="mt-12 pt-6 border-t border-slate-200 text-center text-sm text-slate-500">
            © 2026 Netthouse. Сделано с ❤️ для экономики агентов.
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
        {price !== "Бесплатно" && price !== "По запросу" && (
          <span className={`text-sm ${highlight ? "text-slate-400" : "text-slate-500"}`}>/мес</span>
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
