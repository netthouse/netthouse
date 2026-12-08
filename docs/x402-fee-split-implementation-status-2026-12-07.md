# Статус локальной реализации x402 fee split

**Обновлено 7 декабря 2026 года.** Эта сводка относится только к изолированной копии `/home/ubuntu/netthouse-x402-fee-split-isolated`. Полная архитектурная спецификация: [technical spec 2026-12-07](x402-fee-split-technical-spec-2026-12-07.md); локальные recovery-инструкции: [x402 fee-split recovery runbook](x402-fee-split-recovery-runbook.md).

## Проверенные локальные результаты

- API suite: **287 passed, 1 skipped** (Anvil E2E пропускается в обычном прогоне без opt-in).
- Временная PostgreSQL 16 integration/concurrency suite: **7/7**.
- PostgreSQL + non-fork loopback Anvil process-crash suite: **8/8**.
- Отдельный loopback Anvil E2E: **1/1**.
- API TypeScript typecheck: успешно.
- API ESLint: **0 errors, 74 warnings**.
- Foundry suite: **27 passed** в предыдущем локальном прогоне; contract code не менялся в этой фазе.

Миграции `0015`–`0017` применялись только к создаваемым и удаляемым временным loopback PostgreSQL-кластерам. Тестовые Anvil процессы были non-fork и ограничены `127.0.0.1`. Не использовались постоянные/удалённые БД, внешние RPC, Base Sepolia/Mainnet, Preview/Production или платежи. GitHub, Render, merge, deploy, commit и push не затрагивались.

## Подтверждённые USDC параметры

Ранее read-only проверены `eth_chainId`, proxy/implementation bytecode и token getters. Base Mainnet: chain ID `8453`, proxy `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`, implementation `0x2Ce6311ddAE708829bc0784C967b7d77D19FD779`, `name = "USD Coin"`, `symbol = "USDC"`, `decimals = 6`, EIP-712 `version = "2"`, `DOMAIN_SEPARATOR = 0x02fa7265e7c5d81118673727957699e4d68f74cd74b7db77da710fe8a2c7834f`.

Base Sepolia: chain ID `84532`, proxy `0x036CbD53842c5426634e7929541eC2318f3dCF7e`, implementation `0xd74cc5d436923b8ba2c179b4bCA2841D8A52C5B5`, `name = "USDC"`, `symbol = "USDC"`, `decimals = 6`, EIP-712 `version = "2"`, `DOMAIN_SEPARATOR = 0x71f17a3b2ff373b803d70a5a07c046c1a2bc8e89c09ef722fcb047abe94c9818`. Оба separator совпали с локальным EIP-712 пересчётом; из-за разных `name` buyer typed-data должен использовать точное имя токена сети. Подробная проверка/источники находятся в [USDC verification notes](x402-usdc-base-verification-notes-2026-12-07.md).

Verified ABI обеих сетей содержит два overload `receiveWithAuthorization`: с `bytes signature` и с `v,r,s`; локальный splitter использует совместимую форму. Эти проверки не являются новым сетевым тестом в рамках текущего этапа и не разрешают deploy или перевод.

## Durable outbox и восстановление

В локальном пути `reserve → simulate → prepare/sign → hash → encrypt → durable prepared commit → broadcast → receipt/event verification` signed transaction hash, plan и зашифрованные raw bytes записываются как `prepared` **до** вызова broadcast RPC. При неопределённом исходе reconciler использует сохранённые hash/plan и, только при разрешённом endpoint-local `not_found`, может повторить отправку тех же проверенных signed bytes. Новая подпись, nonce или транзакция для recovery не создаются. Старые записи без outbox/hash остаются manual-review-only.

Settlement store защищён fingerprint/request hash, reservation token, статусами `reserved/prepared/submitted/confirmed/failed/unknown` и проверками plan/hash. Provider outcomes различаются как `found`, `not_found`, `unsupported` и `provider_error`; конкурирующая транзакция на том же sender+nonce блокирует автоматический recovery. Receipt finality проверяет нужную confirmation depth и canonical block hash, но Production threshold и post-finality reorg policy не утверждены.

## Межэкземплярный reconciler lease и shutdown

Migration `0017` создаёт `x402_fee_split_reconciliation_leases` с одним `global` ключом, owner UUID, DB-time expiry и owner-checked acquire/renew/release. Worker делает single-flight heartbeat renewal, latch-ит потерю владения и проверяет ownership после RPC. Runtime использует временный PostgreSQL только под local gate.

При `stop()` прекращаются новые scheduled runs. `shouldContinue` проверяет stop до и после awaited renewal, поэтому успешный renewal, закончившийся после `stop()`, не разрешает следующий RPC. Heartbeat намеренно продолжается, пока активный run дожидается уже начатого RPC/read, чтобы не допустить истечения lease во время drain. После возврата reconciliation worker останавливает heartbeat, invalidates локальное владение, ждёт уже начатый renewal и затем ожидает owner-checked release; Fastify `onClose` ожидает этот drain.

Три отдельных worker regression tests доказывают: (1) finalizer ждёт pending renewal перед release и задержанный release перед разрешением `stop()`; (2) heartbeat продолжается во время активного drain, но следующий candidate cycle не стартует, а stop ждёт delayed release; (3) если stop произошёл во время pending `shouldContinue` renewal, успешный ответ не запускает следующий receipt RPC. Это локальные тесты, не доказательство поведения production pool/RPC или сетевых разделений.

## Ограничения и Production readiness

Lease — координация, **не строгий fencing**: уже начатый RPC нельзя отменить, а lease check и отдельная settlement-store mutation оставляют узкую check-to-write гонку. Поведение через постоянный Postgres, pooling proxy, reconnect, process/VM freeze и network partitions не проверено. Также не закрыты Production RPC/provider approval, key/nonce operations, durable DB rollout/backup/rollback, production caps/alerts/pause, on-call/runbook approval, Base Sepolia rehearsal, independent security audit и Mainnet release gates.

Маркетинговый сайт доступен, но платный x402 API и on-chain fee split **не готовы к Production**. Любой удалённый доступ, deploy или платеж требует отдельного явного разрешения. Предыдущее разрешение на один тестовый платёж 0.05 USDC в Base Sepolia уже использовано.

## Обновление 7 декабря 2026 года — локальный прогресс по этапам 1–3

1. **Локальный release-candidate review:** API suite повторно прошёл: **287 passed, 1 skipped**; API typecheck прошёл; ESLint на изменённых файлах прошёл. Полный API lint ранее завершился без ошибок, с **74 предупреждениями**. Полная техническая спецификация и USDC notes теперь находятся в workspace; их ссылки сделаны относительными. Старые HTTP 200 проверки в `SITE_STATUS.md` помечены историческими. Reviewable commit/version для release candidate пока отсутствует: изолированная копия не имеет Git metadata, поэтому её нельзя привязать к source commit или безопасно отправить в PR. Commit/push не выполнялись.
2. **Backup/restore:** локальный rehearsal миграций 0015–0017 с backup, restore, fault injection и rollback boundary прошёл; подробности и повторяемая команда — в [rehearsal report](x402-fee-split-backup-restore-rollback-rehearsal-2026-12-07.md). В Preview/Neon/Render не подключались. Реальный Preview rehearsal остаётся отдельным заблокированным действием: нужен отдельный restore target и явное разрешение на конкретную удалённую операцию; исходную Preview DB менять нельзя.
3. **Ключи и конфигурация:** локальная Anvil-конфигурация дополнительно отклоняет повторное использование signing key для шифрования и all-zero encryption-key placeholder; тесты, typecheck и lint проходят. Это только локальное hardening. Production v2 config, секрет-провайдер, key ID/rotation и проверенная процедура восстановления Production encryption/relayer keys отсутствуют и остаются открытыми gates. Значения секретов не читались и не менялись.

Эти три пункта продвинуты только в локальном/подготовительном объёме. **Платный x402 API и on-chain fee split не готовы к Production.**

## План на завтра — 8 декабря 2026 года

Уже выполненные результаты и rehearsal-артефакты оставить без изменений. Продолжать только локально, без доступа к Neon/Render/Production, внешним RPC, платежей, deployment, commit или push.

1. **Production key provider и lifecycle:** спроектировать и локально реализовать границу между runtime и провайдером секретов; добавить key ID/версионирование encryption envelope, безопасную ротацию и сценарий восстановления старых записей. Проверить синтетическими ключами разделение signing/encryption, отсутствие/неверный key ID, ротацию и fail-closed поведение. Не читать и не задавать реальные секреты; Render-настройки не менять.
2. **Recovery, lease/fencing и RPC policy:** проработать оставшуюся check-to-write гонку lease и, если корректно, закрыть её атомарной проверкой owner/expiry при DB mutation с конкурентными тестами. Зафиксировать provider capability contract (`found` / `not_found` / `unsupported` / `provider_error`), правила finality/reorg и запрет автоматического replacement; проверить локальными тестами, не вызывая внешние RPC.
3. **Операционные защиты:** подготовить локальную реализацию или проверяемый дизайн pause/kill switch, fee/settlement caps, метрик и alert conditions; уточнить on-call, redaction и ручную эскалацию в recovery runbook.
4. **DB и rollout readiness:** составить migration/roll-forward/rollback checklist и связать результаты локального rehearsal с воспроизводимой версией исходников. Preview restore остаётся отдельным заблокированным удалённым действием: ветки Neon только перечислены; базы, схемы и строки не читались. Не создавать restore target и не запускать удалённый backup/restore без отдельного явного разрешения.
5. **Финальная локальная проверка и аудит:** выполнить релевантные API, PostgreSQL/Anvil, typecheck и lint проверки для новых изменений; провести независимый read-only review, обновить открытые Production gates и обозначить остаточные риски. Исходная копия не содержит Git metadata, поэтому не приписывать ей commit/version без Git-backed источника; никаких commit/push/merge/deploy без нового разрешения.

Итог завтрашней работы — более полный локальный RC и список оставшихся внешних approval gates, а не Production-запуск. Маркетинговый сайт доступен; платный x402 API и on-chain fee split остаются не готовыми к Production до закрытия и утверждения всех gates.
