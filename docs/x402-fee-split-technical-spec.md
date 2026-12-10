# Netthouse x402 v2 / fee split — current local status

**Актуально на 2026-12-07.** Эта сводка заменяет прежний снимок документа, где были указаны только migration 0015 и прежние 243 API tests. Полная техническая спецификация с дизайном, recovery-моделью, ограничениями и Production gates: [technical spec 2026-12-07](x402-fee-split-technical-spec-2026-12-07.md). Операционные локальные шаги и запреты: [recovery runbook](x402-fee-split-recovery-runbook.md).

## Локально проверено

Реализация x402 v2, durable signed outbox, fee-split recovery и PostgreSQL singleton reconciliation lease существуют только в isolated copy `/home/ubuntu/netthouse-x402-fee-split-isolated`.

| Проверка | Последний результат |
|---|---:|
| API suite | **287 passed, 1 skipped** |
| Временная PostgreSQL integration suite | **7/7** |
| PostgreSQL + non-fork loopback Anvil crash suite | **8/8** |
| Отдельный loopback Anvil E2E | **1/1** |
| API typecheck | Успешно |
| API ESLint | **0 ошибок, 74 предупреждения** |
| Foundry | **27 passed** в предыдущем локальном прогоне |

Миграции `0015`–`0017` проверялись только на удаляемых временных PostgreSQL-кластерах с bind на `127.0.0.1`. Anvil работал без fork и только на loopback. Миграция `0017` и её Drizzle journal/snapshot содержат таблицу singleton lease с DB-time expiry и owner-token acquire/renew/release.

## Shutdown и lease lifecycle

`stop()` запрещает новые scheduled runs. В активном reconciliation `shouldContinue` проверяет `stopped` до **и после** awaited renewal: если shutdown начался, пока renewal выполнялся, успешный ответ не должен разрешить следующий RPC/шаг обработки. Уже начатый RPC не отменяется. Пока активный run завершается, heartbeat намеренно поддерживает lease, чтобы lease не истёк и не был передан другому worker во время drain. После возврата reconciliation finalizer останавливает heartbeat, запрещает новые renewals, ждёт уже начатый renewal и затем ожидает завершения owner-checked release. Fastify `onClose` дожидается того же drain.

Это координация, а не строгий fencing: истёкший lease не отменяет уже начатый RPC, и проверка ownership отдельно от settlement-store mutation оставляет узкую check-to-write гонку. Для recovery broadcast допускается только повтор тех же заранее сохранённых signed bytes/hash; записи legacy без outbox остаются manual-review-only.

Shutdown unit tests отдельно проверяют (1) финализатор ждёт ещё не завершившийся renewal перед release, (2) heartbeat поддерживается во время активного drain, а `stop()` ждёт delayed release и не запускает новый цикл, и (3) stop во время pending `shouldContinue` renewal не приводит к следующему RPC.

## Граница Production readiness

Это локальные результаты, а не одобрение Production. Не использовались удалённые/постоянные БД, внешние RPC, Base Sepolia/Mainnet, Preview/Production, deploy, платежи, commit или push. Маркетинговый сайт доступен, но платный x402 API и on-chain fee split **не готовы к Production**. Остаются отдельные gates для Production RPC/provider, persistent DB rollout и backup/rollback, relayer/key operations, runtime/pooling/reconnect проверки, caps/alerts/pause и incident runbook, Base Sepolia rehearsal с отдельными разрешениями, независимого security audit и Mainnet release approval.
