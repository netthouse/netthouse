# Локальный аудит x402 Base Mainnet и fee splitter — 9 декабря 2026

**Вывод:** x402 v2 и fee splitter ещё не готовы к платному Production. В локальной копии устранены четыре выявленных дефекта: self-seller, частичный `NULL` в actual-fee полях, устаревший lease-owner при reconciliation записи и запуск платного маршрута без схемы БД. Эти исправления не входят в опубликованный PR #19 и пока не запушены. Production-переключатель не включался, Mainnet splitter не развёртывался.

## Состояние PR и Production

PR #19 открыт от `work/x402-fee-split-main-ready-569568c` в `main`. Его опубликованный head — `7dea6d80e8cccfae1f3bfd4500ff9e06a74f085f`, base — `ade65d69a27da1f7ca5580e900638612230cb758`. На опубликованном PR зелёные CI и два Vercel Preview, но review отсутствует. GitHub Actions запускает lint и TypeScript typecheck, не Foundry tests. PR не слит. [1]

На предоставленном экране Render API service `netthouse-api` работал с ветки `main` на commit `ade65d6`. В переменных показаны старые `X402_NETWORK`, `X402_PRIVATE_KEY`, `X402_SELLER_ADDRESS`; `X402_V2_PRODUCTION_ENABLED` не показан. Новый v2 код пока не в `main`; его Production-конфигурация активируется только при точном значении `true`. Render не менялся, значения секретов не раскрывались.

Локальный follow-up включает только x402 v2/fee-split код и эти audit-файлы. В дереве остаются отдельные изменения сайта и сгенерированные артефакты; они не включены в follow-up. Никаких коммитов, push, merge, Render/Neon изменений, Production-миграций, платежей или Mainnet-транзакций не было.

## Что исправлено локально

Контракт теперь отклоняет seller, равный splitter, и fee recipient, равный splitter. Это закрывает конфигурацию, при которой seller share мог навсегда остаться на контракте. Foundry тесты также проверяют точную границу `validAfter`.

Миграция 0019 теперь разрешает только два состояния actual-fee колонок: все четыре `NULL` или все четыре заполнены валидными значениями. PostgreSQL integration тест проверяет оба допустимых состояния и отклоняет частичный `NULL`.

Reconciliation worker передаёт UUID lease-owner token каждой записи settlement. PostgreSQL store блокирует строку глобального lease и проверяет владельца и срок lease в той же транзакции, что и `touchPending`, `markSubmitted`, `markNonceConflict` или `finalize`. Интеграционный тест подтверждает, что старый владелец не может финализировать запись после передачи lease новому worker.

При включённой Production-конфигурации startup теперь проверяет через read-only `information_schema`, что присутствуют таблицы и колонки миграций 0015–0019. Проверка выполняется до настройки Production store, on-chain readiness и регистрации платного маршрута. При неполной схеме процесс завершается с безопасной общей ошибкой. Тесты этого gate используют mocks; удалённая БД не подключалась.

## Проверки

Итоговый локальный прогон после объединения всех исправлений:

- API typecheck прошёл; unit suite — **324 passed, 1 skipped**.
- Временная PostgreSQL на loopback — **13/13 passed**, включая stale-owner fencing, частичные actual-fee значения, concurrent reservations и восстановление outbox.
- `drizzle-kit check` и `git diff --check` прошли.
- `forge fmt --check` прошёл; Foundry tests — **30/30 passed**; `forge build --offline` прошёл.
- Foundry build продолжает выдавать статические предупреждения по external-call/reentrancy, `ecrecover`, timestamp, порядку событий и округлению. Независимый security audit не проводился.

CI PR #19 не проверяет Solidity. Локальные Foundry результаты относятся к незапушенному follow-up дереву и не являются CI-статусом PR.

## Оставшиеся Production blockers

1. Сначала нужно перенести локальный follow-up в PR #19, запустить проверки на точном PR head и пройти code review. До этого опубликованный PR не содержит перечисленных исправлений.
2. Терминальные settlement со статусом `confirmed` или `failed` не перечитываются после finality. Reconciliation выбирает только `reserved`, `prepared`, `submitted` и `unknown`. Политика поздней reorg, мониторинг уже завершённых hash и действия при откате состояния не реализованы.
3. All-in caps ограничивают оценку L2/L1/operator комиссии до broadcast, а не абсолютный фактический расход. L1 и operator fee могут измениться до включения транзакции.
4. Mainnet splitter не развёрнут и не прошёл независимую проверку адреса, constructor roles и runtime code hash. Контрактные lint warnings требуют отдельного security review.
5. Миграции 0015–0019 не запускались на удалённой Production БД. Backup/restore/rollback rehearsal был только локальным.
6. Render flag и новые Production-переменные не настроены. Для живого запуска ещё нужны точный RPC, splitter, ключи в secret store, финальные price/fee/finality значения, газовое финансирование relayer и pause guardian, а также владельцы alerting и pause runbook.

Выбранные стартовые лимиты остаются `10` settlements/day, `0.00005 ETH` L2/day и `0.000005 ETH` L2/settlement, плюс `0.0001 ETH` all-in reserve/day и `0.00001 ETH` all-in reserve/settlement. Они хранятся в локальном `.env.example` и не задавались в Render.

Base Mainnet USDC закреплён в коде как `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`. Контракт проводит атомарный fee split через EIP-3009 `receiveWithAuthorization`. [2] [3]

## Источники

[1]: https://github.com/netthouse/netthouse/pull/19 "Netthouse PR 19"
[2]: https://developers.circle.com/stablecoins/usdc-contract-addresses "Circle USDC contract addresses"
[3]: https://eips.ethereum.org/EIPS/eip-3009 "EIP-3009 transfer with authorization"
