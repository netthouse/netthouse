# Локальный аудит x402 Base Mainnet и fee splitter — 9 декабря 2026

**Вывод:** PR #19 открыт и не слит; Production остаётся выключенным. Опубликованный head `14f66d6` имеет зелёные GitHub checks. Follow-up с исправлениями трёх дополнительных review-находок уже запушен; formal review и Production gates остаются.

## Состояние PR и Production

PR #19 открыт от `work/x402-fee-split-main-ready-569568c` в `main`. Опубликованный head — `14f66d6de158a54e1f13ddd94bf87cea2ca6ba71`, base — `ade65d69a27da1f7ca5580e900638612230cb758`. На опубликованном head успешны GitHub Actions `lint-and-build` и Vercel Preview check. PR mergeable; formal review отсутствует. [1]

На ранее предоставленном экране Render API `netthouse-api` был на ветке `main`, commit `ade65d6`. В списке были старые переменные `X402_NETWORK`, `X402_PRIVATE_KEY` и `X402_SELLER_ADDRESS`; `X402_V2_PRODUCTION_ENABLED` не отображался. Render не менялся. Production flag не включался.

Follow-up опубликован отдельным commit `14f66d6`. Он затрагивает x402 v2 code/tests и audit-файлы. Merge, Render/Neon изменения, Production миграции, платежи и Mainnet-транзакции не выполнялись.

## Локально закрытые дефекты

Контракт отклоняет seller, равный splitter, и fee recipient, равный splitter. Foundry тесты проверяют self-address и точную границу `validAfter`.

Миграция 0019 разрешает только два состояния actual-fee колонок: все четыре `NULL` или все четыре заполнены и согласованы. PostgreSQL regression test отклоняет частичные значения.

Reconciliation worker передаёт UUID lease-owner каждой записи. Store блокирует строку глобального lease и проверяет владельца и expiry в одной транзакции с мутацией settlement. Stale worker не может финализировать строку после передачи lease новому владельцу.

Production startup проверяет read-only catalog-данные по обязательным таблицам, колонкам, пригодным unique indexes, primary keys и named checks из миграций 0015–0019. Если чего-либо не хватает, процесс завершается до настройки Production store и регистрации платного маршрута.

Production settlement ждёт Base `finalized` block tag и настроенное число L2 confirmations. Startup завершается ошибкой, если RPC не возвращает валидный finalized block. Runtime также проверяет номер и hash этого блока при каждом чтении. Локальный Anvil остаётся на обычной confirmation-проверке. Base описывает три стадии L2 finality: включение в L2, публикация batch в Ethereum и финальность batch на L1. Последняя занимает примерно 20 минут или 64 L1 blocks. Окно 5 дней относится к withdrawal с Base на Ethereum, не к обычному Base-платежу. [2] [5]

Reconciliation периодически перепроверяет terminal `confirmed`/`failed` записи с сохранёнными receipt hashes. Она сверяет текущий canonical block hash, receipt location и finality. При несовпадении переводит запись в `unknown` для ручного разбора и не пересылает транзакцию. Мутации fenced текущим lease-owner. Каждый batch гарантирует место хотя бы для одного просроченного terminal audit; обычно резервируется до 10% batch. Остальные места занимают unresolved записи.

Retry больше не возвращает cached `confirmed` или `failed` без повторного чтения receipt и canonical block. Production Base дополнительно сверяет receipt с `finalized` head. При отсутствии доказательства возвращается pending без broadcast. Это также защищает записи, финализированные предыдущей версией кода.

Дополнительный read-only review нашёл три риска: cached terminal status мог обходить canonical receipt-проверку вне Base, startup gate не проверял уникальные индексы и constraints, а in-memory store не проверял актуальность lease token. Все три исправлены в локальном follow-up и покрыты regression tests. In-memory store теперь требует синхронный owner validator для fenced writes и отклоняет такие writes без него. Внешний аудит смарт-контракта остаётся отдельной задачей.

## Проверки объединённого локального дерева

- API typecheck прошёл; полный unit suite — **335 passed, 1 skipped**.
- Временная loopback PostgreSQL integration — **15/15 passed**, включая schema readiness, stale lease, partial actual-fee rejection, concurrency и восстановление outbox.
- Anvil HTTP-to-contract E2E на loopback chain `31337` — **1/1 passed**. Тест проверил x402 payment, on-chain split, восстановление после перезапуска и replay без второй транзакции.
- `drizzle-kit check` и `git diff --check` прошли.
- API lint завершился без ошибок; всего выдал **75 warnings**.
- `forge fmt --check` прошёл; Foundry tests — **30/30 passed**; `forge build --offline` прошёл.
- Foundry build продолжает выдавать статические предупреждения по внешним вызовам/reentrancy, `ecrecover`, timestamp, порядку событий и округлению. Независимый аудит Solidity не выполнен.

GitHub checks `lint-and-build` и Vercel Preview успешны на `14f66d6`. PostgreSQL и Anvil E2E запускались отдельно на том же локальном дереве и не являются отдельными GitHub checks.

## Что ещё блокирует Production

1. Получить formal review PR #19 и независимый Solidity security audit. Формальных reviews на PR пока нет.
2. Подтвердить конкретного Base RPC provider: код доверяет одному endpoint и его трактовке `finalized` block tag.
3. All-in caps ограничивают оценку L2/L1/operator fee до broadcast, а не абсолютную фактическую комиссию.
4. Mainnet splitter не развёрнут. Адрес, constructor roles и runtime code hash должны быть установлены и проверены; Foundry warnings требуют отдельного review.
5. Миграции 0015–0019 не запускались на удалённой Production БД. Backup/restore/rollback был отрепетирован только на временной loopback PostgreSQL.
6. Render flag и Production secrets не настроены. Для запуска нужны точный RPC и splitter, секреты в Render, утверждённые price/fee/finality, финансирование relayer и pause guardian, alert ownership и incident/pause runbook.

Выбранные лимиты остаются `10` settlements/day, `0.00005 ETH` L2/day и `0.000005 ETH` L2/settlement, плюс `0.0001 ETH` estimated all-in reserve/day и `0.00001 ETH` estimated all-in reserve/settlement. Они не задавались в Render.

Base Mainnet USDC закреплён в коде как `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`. Fee split использует EIP-3009 `receiveWithAuthorization`. [3] [4]

## References

[1]: https://github.com/netthouse/netthouse/pull/19 "Netthouse PR 19"
[2]: https://docs.base.org/specifications/transactions/transaction-finality "Base transaction finality"
[3]: https://developers.circle.com/stablecoins/usdc-contract-addresses "Circle USDC contract addresses"
[4]: https://eips.ethereum.org/EIPS/eip-3009 "EIP-3009 transfer with authorization"
[5]: https://docs.base.org/base-chain/api-reference/rpc-overview "Base RPC overview"
