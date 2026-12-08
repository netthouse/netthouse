# Локальный аудит x402 Base Mainnet и fee splitter — 9 декабря 2026

**Вывод:** полный Base fee accounting завершён в локальной рабочей ветке и прошёл локальные проверки. Платный x402 API всё ещё не готов к Production. В `.env.example` сохранён `X402_V2_PRODUCTION_ENABLED=false`; выбраны стартовые all-in reserve caps. Локальный x402-only commit создан, но GitHub отклонил push с `403`; PR не создан. Mainnet splitter не развёрнут.

## Что проверено

Production x402 v2 активируется только при точном значении `X402_V2_PRODUCTION_ENABLED=true` и `NODE_ENV=production`. Конфигурация проверяет HTTPS RPC, удалённый PostgreSQL с TLS, роли и ключи, keyring, цену, комиссию, finality и лимиты. API запускает read-only startup-проверки сети, USDC, runtime code hash splitter и его конфигурации. Render workspace найден, но `list_services` вернул `forbidden`; его настройки и env values не читались. Через Neon проверены только project/branch metadata; SQL, schema и migration history не читались.

Маркетинговый сайт, опубликованный отдельным PR #18, не подтверждает готовность платного API. Legacy x402 путь также не является новым атомарным fee-split API.

Повторные локальные проверки завершились так:

- API TypeScript typecheck — успешно.
- Полный API suite — **320 passed, 1 skipped**. Отдельный opt-in API → Anvil E2E, который пропускается по умолчанию, прошёл **1/1**.
- `forge test --offline -vv` — **27/27 passed**.
- Временная loopback PostgreSQL + Anvil integration — **12/12 passed**, включая concurrency для total-fee cap, блокировку активных legacy-записей без all-in reserve и восстановление после принятия транзакции Anvil.
- Backup/restore/rollback rehearsal на временной loopback PostgreSQL прошёл с миграциями 0015–0019. Проверены новые reserve/actual-fee колонки, ограничения, история Drizzle, резерв prepared transaction и восстановление фактических комиссий.
- `git diff --check`, `bash -n`, JSON migration journal и `drizzle-kit check` — успешно.
- Добавлен guarded Foundry deployment preflight для фиксированных Base USDC и constructor roles. `forge fmt --check` и `forge build --offline` прошли; loopback Anvil подтвердил отказ на chain ID 31337 до чтения ключей и без broadcast. На Base скрипт не запускался. Предыдущий Foundry lint показал предупреждения по внешним вызовам, signature recovery, timestamps, порядку событий и округлению fee; независимый security review не выполнен.
- После обновления выбранных caps typecheck, целевой production-config suite (**8/8**), `drizzle-kit check` и `git diff --check` тоже прошли. Тестовая конфигурация совпадает с утверждёнными all-in caps.

Локальный Anvil использовал chain ID `31337`, без fork. Тестовые PostgreSQL-кластеры и Anvil слушали только loopback и удалены после запусков. Base RPC, Render settings/deploys, соединение или SQL к удалённой БД, Production migration, Mainnet-транзакции, платежи и invoice не использовались. Render workspace/service-list и Neon project/branch metadata проверялись только read-only.

## Разбор Foundry lint warnings

Предыдущий Foundry lint отметил вопросы вокруг внешних token calls и reentrancy, `ecrecover`, timestamp-проверок, порядка событий и округления fee. В восстановленной среде `forge` отсутствует в `PATH`, поэтому исходный lint сейчас не воспроизводился; предупреждения не подавлялись.

Часть рисков имеет локальные проверки: settlement защищён `nonReentrant`; low-level `transfer` проверяет успешность вызова и, если возвращены данные, требует ABI-значение `true`. Mock-тест проверяет callback-reentrancy во время token transfer и атомарный rollback. Подписи ограничены 65 байтами, `v` — 27/28, `s` — low-s; тесты покрывают неверного подписанта и high-s для обеих подписей. Тесты проверяют истечение quote/authorization, точные данные `PaymentSplit`, округление вниз на малых суммах и расчёт при максимальном `gross`. Контракт намеренно испускает `PaymentSplit` после обоих переводов; тест сравнивает поля события.

Эти проверки не закрывают независимый аудит. До Mainnet review должен отдельно проверить повторный вход во время `receiveWithAuthorization`, ответы token с пустыми, короткими и malformed return data, точные границы `validAfter`/`validBefore`, EIP-712/EIP-3009 vectors и deploy script. Fee округляется вниз по формуле; при малом gross комиссия может быть нулевой — это зафиксировано тестом и должно совпадать с бизнес-политикой. Локальные mock-тесты не являются подтверждением поведения канонического USDC на Mainnet.

## Что добавлено в Base fee accounting

Перед отправкой подписанной транзакции код оценивает L2 execution reserve, L1 fee и operator fee. Для L1 используется большее из `getL1Fee(bytes)` и `getL1FeeUpperBound(txSize)`. Operator reserve оценивается через Base GasPriceOracle по лимиту газа. Сумма сохраняется в `total_fee_reserve_raw` вместе с тем же durable outbox hash и подписанными bytes.

PostgreSQL store атомарно проверяет daily и per-settlement L2 и all-in budgets до статуса `prepared`. Предыдущие активные транзакции без надёжного total-fee reserve блокируют новую отправку. Для дневного лимита берётся фактическая комиссия уже финализированных транзакций и резерв тех, что ещё не завершены.

При финализации сохраняются отдельные L2, L1 и operator fee и их сумма. L2 считается как `gasUsed × effectiveGasPrice`, L1 берётся из `l1Fee` receipt, а operator fee читается из GasPriceOracle на block number receipt. Сумма проверяется на соответствие компонентам. Если receipt или RPC не дают нужный компонент, код оставляет settlement в pending и не подставляет ноль. Для восстановления после рестарта действует та же проверка.

Предварительный reserve не является гарантией максимального будущего расхода: L1 fee меняется до inclusion, а фактическая сумма может превысить оценку. Поэтому лимит ограничивает допустимый reserve до отправки, но не обещает абсолютный on-chain spend cap. После выявленного превышения фактическая сумма учитывается в дневном бюджете и препятствует новым settlement сверх лимита. Base описывает полную комиссию как сумму L2 execution fee, L1 security fee и возможной operator fee. [2]

## Лимиты и оставшиеся Production blockers

Ранее согласованные `10` settlement в сутки, `0.00005 ETH` в сутки и `0.000005 ETH` на settlement ограничивают только L2-компоненту. По просьбе владельца выбраны стартовые total-fee reserve caps: `0.0001 ETH` в сутки и `0.00001 ETH` на settlement. Это ровно 2× соответствующих L2 лимитов и позволяет до 10 settlement в сутки при резерве до дневного предела на каждом запросе. Значения записаны только в локальный `.env.example`; в Render они не задавались.

Эти caps ограничивают оценку до broadcast, а не фактическую on-chain комиссию. Изменение fee-параметров до inclusion может увеличить фактический расход сверх резерва.

До платного Production остаются отдельные внешние решения и действия: развернуть и независимо проверить Mainnet splitter, constructor roles и runtime code hash; подтвердить контроль ключей и необходимое финансирование; выбрать цену, fee и условия market-data route; проверить подходящий RPC для чтения Base receipt и исторического `getOperatorFee` на block number включения. Если RPC не поддерживает такие чтения, settlement будет оставаться pending до доступности достоверных данных.

Production migration 0015–0019 на точной удалённой БД и конкретный release требуют подтверждённых targets. Независимый security audit и incident/pause runbook также не завершены. В этом рабочем дереве Production должен оставаться выключенным. Локальный commit не опубликован; push получил `403`. PR, merge, deployment и платежей не было.

Base Mainnet USDC в коде закреплён как `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`, указанный Circle. [1] Контракт использует EIP-3009 `receiveWithAuthorization` для атомарного fee split. [3]

## Источники

[1]: https://developers.circle.com/stablecoins/usdc-contract-addresses "Circle USDC contract addresses"
[2]: https://docs.base.org/specifications/transactions/network-fees "Base network fees"
[3]: https://eips.ethereum.org/EIPS/eip-3009 "EIP-3009 transfer with authorization"
