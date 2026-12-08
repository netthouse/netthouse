# x402 Production: состояние и решения перед внешними действиями

**Дата:** 8 декабря 2026 г.
**Рабочая копия:** `work/x402-fee-split-prod-readiness`, базовый `HEAD` `ff3ecb206d0b0dff1465aba72ff9ed1ac4bfe73b`.
**Итог:** локально добавлены Base L2/L1/operator fee reserves и actual-fee accounting, выбраны total-fee caps, а проверки прошли. Commit создан только локально; GitHub push вернул `403`. Render service listing вернул `forbidden`, Production DB не менялась. Mainnet deployment, Production migration, PR/merge и платежи не выполнялись.

## Лимиты бюджета

Ранее принятые L2-only лимиты: максимум **10 settlement-записей за UTC-день**, `0.00005 ETH` дневного бюджета и `0.000005 ETH` на settlement. Для all-in reserve выбраны `0.0001 ETH` в сутки и `0.00001 ETH` на settlement. Все значения записаны только в локальный `.env.example`; в Render ничего не менялось. Локальный `X402_V2_PRODUCTION_ENABLED=false`.

Код оценивает L2 execution, L1 security и operator fees до broadcast, сохраняет all-in reserve, а после inclusion записывает фактические L2/L1/operator компоненты. Если receipt или RPC не дают достоверную компоненту, settlement остаётся pending. Reserve caps не гарантируют максимальный фактический расход: L1/operator inputs могут измениться до inclusion. [1]

BaseScan при проверке показывал `0.005 Gwei`, но сама страница указывала последнее обновление **6 декабря 2026 г. 21:46 UTC**. Поэтому это не использовалось как текущая котировка для Production-порогов. [2]

При условной цене ETH `$2,000` all-in cap равен `$0.02` на settlement и `$0.20` в сутки. Цена `$0.05 USDC` с комиссией `10%` даёт `$0.005` gross revenue за вызов. Лимит задаёт верхнюю границу reserve, а не прогноз реальной комиссии и не подтверждение прибыльной unit-экономики. Foundry mock-тест показал до `260,934` gas на `splitAndSettle`; по примеру Base L2 base fee `0.005 gwei` это около `$0.00261` только execution fee при ETH по `$2,000`, без L1/operator fee. Это не оценка Mainnet-транзакции. [1]

**Следующий шаг:** закончить внешнюю проверку deployment source/roles, обеспечить deployer и relayer funding, квалифицировать подходящий Base RPC и утвердить route economics и incident ownership. Затем отдельно подготовить Production migration и release только на подтверждённых Render/Neon targets. Локальный Production flag должен оставаться `false` до прохождения этих gates.

## Что подтверждено локально

- Новый smoke test развернул `NetthouseFeeSplitter` только на свежем non-fork Anvil, привязанном к `127.0.0.1`, chain ID `31337`. Конструктор принял предложенные Quote Signer `0x48822a5eA14978e97FDa8dAc7C80b13e85784F94`, Treasury `0xD4Df4b9106D6f61555ecDC757afA83dc099A4Eaa` и Pause Guardian `0x85fFA89Bb98eFfDd1Dd2D71a7DA4C89b47A2DD08`; getter-ы совпали, контракт не paused. Seller `0xdfDBEa4286001cc3D234eAa2117b9036a8D4Ca3a` и Relayer `0x9695aF9a92C65a2746b4d3480f28d7E67794e577` не являются аргументами конструктора.
- На этом временном Anvil адрес splitter был `0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512`; hash runtime code — `0xae68eafc400e3f2716dca2257d305456b87fa553482d3479de8b861ed0039f02`. Это локальные тестовые значения: splitter использовал mock USDC по `0x5FbDB2315678afecb367f032d93F642f64180aa3`, а не канонический Mainnet USDC. Локальный адрес и hash нельзя копировать в Render.
- Отдельная Anvil интеграция прошла с точным `PaymentSplit`, отказом replay и rollback переводов; Foundry — **27/27**. Деплой и тесты шли только на локальной неприкреплённой к публичной сети цепочке.
- Скрипты [локальной проверки конструктора](../contracts/scripts/run-anvil-production-config-check.sh) и существующего [Anvil integration test](../contracts/scripts/run-anvil-integration.sh) намеренно ограничены loopback и chain `31337`. Ни Base Mainnet RPC, ни Base Sepolia не вызывались.

Mainnet splitter не развёрнут. Локальный guarded deployment preflight компилируется офлайн и отказывает на неверном chain ID, но не тестировался на Base и не проходил независимый audit. Foundry lint показывает review warnings в контракте. Контракт immutable, а Pause Guardian может навсегда остановить приём settlement; восстановление требует нового экземпляра. Для Mainnet deployment нужно проверить эти warnings, утвердить конкретный bytecode/build и оплату газа, подтвердить deployer-кошелёк и выполнить точную разрешённую транзакцию. Приватные ключи в чат не отправлять.

## Балансы адресов и возможность работы

Ты сообщил, что на всех пяти предложенных адресах сейчас нет средств; это не проверялось Mainnet RPC. Из них Relayer обязательно нужен ETH именно в Base Mainnet, иначе он не сможет отправлять settlement и платить L2/L1 fees. Pause Guardian также понадобится ETH, если потребуется отправить on-chain `pause()`; сейчас этот метод необратимо останавливает контракт. Отдельно нужен профинансированный deployer-адрес для транзакции развёртывания — он не входит в список пяти ролей. Seller и Treasury могут получать USDC без ETH, а Quote Signer может подписывать сообщения без оплаты gas. Переводы средств не выполнялись и не разрешены этим подтверждением.

## Neon и Production migration

В read-only инвентаризации Neon обнаружен проект `netthouse` (`late-hall-44627237`). Его default branch с именем `production` имеет ID `br-icy-grass-b9onuqcq`. Отдельная Preview-ветка PR #16 — `x402-pr-16-preview` (`br-blue-butterfly-b98dwc8w`); резервная ветка перед Preview-проверкой — `backup-netthouse-pr16-pretest-2026-12-06` (`br-rough-cloud-b98zbsk3`). Это инвентаризация branch metadata; connection strings, SQL-таблицы и migration history не читались. Активный `DATABASE_URL` Render не подтверждён.

Миграции `0015–0019` прошли backup/restore/rollback rehearsal только на disposable loopback PostgreSQL. Neon Production не менялся и SQL/migration history не читались. Перед применением нужно проверить точный Production target и схему, затем отдельно разрешить миграцию; общий Drizzle migrator может применить все ожидающие миграции.

## Render: краткие действия для владельца

Render не менялся: доступ к списку сервисов вернул `forbidden`, поэтому API target и его Environment не подтверждены. Локальные all-in caps: `X402_V2_PRODUCTION_MAX_DAILY_SETTLEMENTS=10`, `X402_V2_PRODUCTION_MAX_DAILY_GAS_ETH=0.00005`, `X402_V2_PRODUCTION_MAX_GAS_PER_SETTLEMENT_ETH=0.000005`, `X402_V2_PRODUCTION_MAX_DAILY_TOTAL_FEE_ETH=0.0001`, `X402_V2_PRODUCTION_MAX_TOTAL_FEE_PER_SETTLEMENT_ETH=0.00001`. Не включать `X402_V2_PRODUCTION_ENABLED` до прохождения всех внешних gates.

Секреты, если они будут созданы и проверены, хранить только в Render Environment/Secret Files и не присылать в чат: `X402_V2_PRODUCTION_RPC_URL`, `DATABASE_URL`, signer/relayer private keys и signed-transaction keyring. Обычные настройки должны содержать network `eip155:8453`, уникальные роли, реально deployed splitter и его runtime hash, цену, fee, finality и все пять лимитов. Канонический Base USDC закреплён в исходном коде как `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`. Production flag остаётся `false` до read-only startup check и отдельного release/activation authorization.

## Точный release пока отсутствует

`ff3ecb2` — исходный Base Sepolia isolation commit, а не Production fee-split release. Локальная ветка содержит x402-only commit, но он не опубликован после `403` от GitHub и потому недоступен в origin. PR #15/#16 не менялись и не сливались. Следующий release шаг — восстановить GitHub write path и Render service access, затем пройти оставшиеся external gates и открыть production PR с точным source scope.

## Источники

[1]: https://docs.base.org/specifications/transactions/network-fees "Base: Network Fees"
[2]: https://basescan.org/gastracker "BaseScan Gas Tracker"
