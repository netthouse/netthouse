# x402 v2 / fee-split: backup, restore и rollback rehearsal

**Дата:** 7 декабря 2026 г.
**Статус:** локальный rehearsal пройден в отдельном временном PostgreSQL-кластере. Это не Production/Preview-допуск и не подтверждение настроек Neon.

## Результат в двух словах

Миграции 0015–0017 аддитивны, однако удалять ledger/outbox или восстанавливать pre-upgrade snapshot после появления settlement-операций опасно: БД может потерять transaction hash, relayer nonce, сохранённые подписанные bytes и replay/idempotency barrier, тогда как транзакция уже может существовать в сети. Безопасная базовая стратегия rollback — откатить приложение, остановить/осушить worker и **оставить схему и записи 0015–0017 на месте**. Восстановление до pre-upgrade snapshot — только в отдельную БД либо после доказанного отсутствия любых post-snapshot settlement-операций.

## Разбор миграций

### 0015 — settlement ledger

`0015_x402_fee_split_settlement_ledger.sql` создаёт `x402_fee_split_settlements`: durable-записи статуса, запроса, платежного snapshot, transaction hash и receipt/result. Миграция не меняет существующие таблицы и не содержит down migration. Создаются ограничения на статусы/форматы hash и адресов/сумму/комиссию/receipt, уникальные индексы fingerprint и непустого transaction hash, а также индекс `(status, updated_at)`.

Удаление этой таблицы не является data-preserving rollback: оно стирает историю и ключевой барьер против повторного settlement.

### 0016 — signed outbox

`0016_x402_fee_split_signed_outbox.sql` добавляет семь nullable-полей без backfill: `outbox_version`, `transaction_chain_id`, `relayer_address`, `relayer_nonce`, `transaction_plan`, `encrypted_signed_transaction`, `prepared_at`. В status CHECK добавляется `prepared`; создаются уникальный индекс `(chain id, relayer, nonce)` и ещё один индекс для записей с transaction hash. Три новых CHECK контролируют версию outbox, базовые relayer/plan поля и обязательные данные для `prepared`.

Старые строки остаются допустимыми и имеют `outbox_version IS NULL`; миграция не превращает их в автоматически восстанавливаемые outbox-записи. Runtime распознаёт их как legacy и обрабатывает консервативно. После появления `prepared`-записей удаление полей особенно рискованно: оно уничтожает durable hash/plan/ciphertext/nonce evidence. Уникальный nonce index защищает nonce-историю и для terminal-строк; его нельзя считать временным индексом.

Индекс с именем `relayer_active_idx` фактически фильтрует `transaction_hash IS NOT NULL`, а не только активные статусы — в него попадают и terminal-строки. Оба новых индекса создаются обычным `CREATE INDEX`, не `CONCURRENTLY`; стоимость блокировок и валидации CHECK на Production-размере данных ещё предстоит измерить.

### 0017 — reconciliation lease

`0017_x402_fee_split_reconciliation_lease.sql` создаёт отдельную таблицу singleton lease с допустимым ключом только `'global'`. Она сначала пуста и не изменяет ledger. Восстановленная lease-строка с ещё не истёкшим `lease_expires_at` временно блокирует захват другим worker; после restore её нужно учитывать по времени БД. Удалять lease-строку/таблицу можно лишь после остановки и drain всех использующих её workers. Lease — координация worker, не fencing token и не замена settlement ledger.

### Порядок и транзакционность

Текущему коду нужна полная схема **0015 → 0016 → 0017**; запускать его против БД только с 0015 нельзя. Установленный Drizzle migrator выполняет pending SQL и запись migration history в транзакции. Fault injection ниже подтвердил на временной БД, что ошибка в 0016 откатывает частичный DDL и не продвигает migration history.

## Выполненный rehearsal

Повторяемая команда из корня изолированной копии проекта:

```bash
./apps/api/scripts/run-x402-postgres-backup-restore-rehearsal.sh
```

Runner выбрал PostgreSQL **16.15** и создал кластер только на `127.0.0.1` со случайным портом. Временный Drizzle config принудительно использовал локальный `DATABASE_URL`; `DATABASE_URL` и `NEON_DATABASE_URL` из окружения очищались, а все pg-клиенты получали явные loopback host/port. Архивы были custom format (`pg_dump -Fc`) с режимом файла `0600`; восстановление выполнялось только в новые disposable БД с `pg_restore`. На завершении кластер, БД, архивы, логи и временные config-файлы удалены.

Проверки, завершившиеся `PASS`:

1. На пустой временной БД выполнены исторические миграции через 0013; созданы pre-upgrade archive и canary-строка. Restore в новую БД сохранил canary и migration history на 0013; ledger отсутствовал.
2. На клоне этого snapshot применена 0015. Создана синтетическая legacy-строка `submitted` с transaction hash, но `outbox_version IS NULL`.
3. Для проверки rollback миграции перед 0016 создан конфликтующий индекс с именем будущего nonce index. Реальный `drizzle-kit migrate` завершился ожидаемой ошибкой; частичные 0016 columns и замена status CHECK не сохранились, migration history осталась на 0015. После удаления только тестового конфликтующего индекса штатный migrator успешно применил 0016 и 0017.
4. До post-upgrade backup добавлены синтетические записи `reserved`, `prepared`, `submitted`, `unknown`, `confirmed` и legacy-запись; создана synthetic unexpired singleton lease. Проверены шесть settlement-индексов, девять settlement CHECK constraints и lease singleton CHECK.
5. Post-upgrade custom archive восстановлен в отдельную БД. Проверены шесть строк и ключевые поля, все шесть индексов, все девять validated CHECK constraints, все 18 строк Drizzle migration history с head на 0017, transaction plan/hash/nonce, legacy NULL outbox version и восстановленная unexpired lease.
6. Для `encrypted_signed_transaction` использован реальный тестовый AES-256-GCM `v1:` envelope, сгенерированный fixture-ключом, и синтетические байты `0xdeadbeef` — не реальная подписанная/отправленная транзакция. После restore ciphertext совпал побайтно и успешно расшифровался тем же fixture-ключом. Проверено, что восстановленный уникальный nonce index отклоняет повтор `(chain id, relayer, nonce)`.
7. Pre-upgrade archive восстановлен в ещё одну отдельную БД. Canary и migration head на 0013 сохранились, но таблицы settlement и lease там ожидаемо отсутствуют. Это демонстрирует точную границу потери данных при rollback к старому snapshot, не изменяя upgraded DB.

`bash -n`, проверка хвостовых пробелов/final newline, наличие и разбор migration SQL/journal/snapshots и `drizzle-kit check` также прошли. Rehearsal не менял файлы Production/Preview, удалённые БД, RPC или deployment и не создавал платежей.

## Практическая rollback-политика

1. Перед rollout хранить и отдельно проверять доступность backup. После миграции сверять Drizzle migration history с фактическими таблицами/индексами; не считать наличие одной только записи в history доказательством корректного restore.
2. Если нужно откатить приложение, сначала остановить новые writers/reconciliation worker и дождаться завершения in-flight работы. Откатить бинарь/код, но сохранить миграции и все settlement/outbox-строки. Не запускать destructive down SQL, не очищать ledger и не удалять migration history.
3. Pre-upgrade restore можно тестировать/выполнять только в отдельной БД до разрешения трафика. После начала активности он не восстанавливает строки и nonce/fingerprint barriers, появившиеся после snapshot. До любого production PITR/restore потребуется остановка обработки, согласование on-chain состояния по сохранённым transaction hash/nonce/receipt и восстановление данных так, чтобы не допустить второго fee split.
4. Восстановленную active lease считать временно занятой до истечения срока по времени восстановленной БД. Lease cleanup допускается только после подтверждённой остановки всех lease-пользователей; не использовать её как предлог для очистки settlement ledger.
5. При восстановлении сохранять ключ шифрования отдельно в утверждённом secret manager/backup-процессе и проверять доступность того же ключа до возобновления recovery. Ключ не должен помещаться в DB dump или логи. Потеря/замена ключа делает retained ciphertext непригодным для exact-byte recovery.

## Что не доказано этим локальным тестом

- Не проверены фактические Neon/Render backup, PITR, retention, RPO/RTO, права/роли и процесс восстановления удалённого кластера; команда не подключалась к таким сервисам.
- Не проверена Production-совместимость и раскладка миграции на большом объёме таблиц, lock duration и работа нескольких production writers/workers.
- Fixture-ключ не заменяет rehearsal восстановления реального ключа через secret manager. Не проверялись provider RPC, receipt, состояние публичной сети или сверка уже отправленной транзакции.
- Не запускалась прежняя версия приложения на сохранённой схеме; app rollback только определён как стратегия, а не проверен deployment rehearsal.

Поэтому результат закрывает только локальный backup/restore/DDL-failure rehearsal. Он **не** означает, что платный x402 API или on-chain fee split готовы к Production.
