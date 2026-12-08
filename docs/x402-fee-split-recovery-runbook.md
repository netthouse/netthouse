# Netthouse x402 v2 / fee-split recovery runbook

**Статус:** локальный проектный черновик, не утверждён для Preview или Production. Он описывает текущие переходы и ограничения реализации в изолированной копии. Не является разрешением на обращение к удалённой БД/RPC, повторную отправку транзакции, оплату, замену комиссии или deployment.

## 1. Цель и безусловные ограничения

Runbook нужен для безопасной диагностики зависшего или неоднозначного fee-split settlement. Главный принцип: при неизвестном исходе не создавать второй split. Сначала определить, существует ли durable transaction hash и точный сохранённый transaction plan; затем проверять receipt и, если его нет, результат sender+nonce lookup. Любая неоднозначность остаётся pending/unknown и передаётся на ручное расследование.

Пока документ не утверждён владельцем и не прошёл операционную апробацию:

- использовать его можно только как локальную инструкцию для тестов на loopback PostgreSQL/Anvil; текущий runtime дополнительно требует `NODE_ENV=development`, API bind на loopback и chain `31337`;
- не подключать production wallet, Base Mainnet, Base Sepolia, внешний/public RPC или удалённую БД;
- не создавать новую оплату, invoice, EIP-3009 authorization или транзакцию для «проверки» зависшей записи;
- не подписывать новый transaction с новым nonce и не делать fee replacement вручную;
- не выполнять `UPDATE`, `DELETE` или прямые изменения статуса settlement в БД;
- не расшифровывать и не копировать `encrypted_signed_transaction`, не публиковать signed bytes, приватные ключи, секреты, authorization/signature payload или RPC URL с токеном.

У проекта пока нет утверждённого Production pause/kill switch, alerts, выбранного RPC provider, Production confirmation depth или post-finality reorg response. Это остаётся отдельными release gates.

## 2. Первые действия при инциденте

1. Остановить повторные попытки клиента и попросить не подписывать/не отправлять новую оплату. Сохранить время, request ID, network, endpoint/resource и известный transaction hash, если он уже отображается. Не просить присылать секреты или подписи.
2. Убедиться, что оператор смотрит на правильное окружение и версию схемы. Для локальной диагностики БД должна быть loopback; ожидаются миграции `0015_x402_fee_split_settlement_ledger.sql`, `0016_x402_fee_split_signed_outbox.sql` и `0017_x402_fee_split_reconciliation_lease.sql`. Они применялись только к удаляемым временным PostgreSQL-кластерам; постоянные БД, Preview и Production не менялись.
3. Выполнить только read-only проверку записи по fingerprint или известному hash. Не выводить и не пересылать ciphertext/raw transaction.
4. Классифицировать запись по таблицам ниже. Если состояние или payload не совпадает с ожидаемым, остановиться и эскалировать; не «исправлять» ledger вручную.

### Read-only диагностический SQL

Выполнять только на заведомо разрешённой локальной тестовой БД после подтверждения версии схемы. Заменить только один или оба placeholder на полный hex fingerprint (64 символа без `0x`) и/или transaction hash (`0x` + 64 hex-символа). Если известен только один идентификатор, удалить вторую часть `OR`.

```sql
SELECT
  id,
  status,
  outbox_version,
  network,
  quote_id,
  payer_address,
  seller_address,
  fee_recipient_address,
  gross_raw::text AS gross_raw,
  fee_bps,
  transaction_hash,
  transaction_chain_id::text AS transaction_chain_id,
  relayer_address,
  relayer_nonce::text AS relayer_nonce,
  transaction_plan->>'to' AS planned_to,
  transaction_plan->>'value' AS planned_value,
  transaction_plan->>'dataHash' AS planned_calldata_hash,
  receipt_block_number::text AS receipt_block_number,
  receipt_block_hash,
  safe_error_code,
  result->>'errorReason' AS result_error,
  result->'extra'->>'conflictingTransactionHash' AS conflicting_hash,
  result->'extra'->>'relayerAddress' AS conflicting_relayer,
  result->'extra'->>'nonce' AS conflicting_nonce,
  created_at,
  updated_at
FROM x402_fee_split_settlements
WHERE fingerprint = lower('<64-hex-fingerprint>')
   OR transaction_hash = lower('<0x-64-hex-transaction-hash>')
ORDER BY updated_at DESC
LIMIT 5;
```

Не добавлять в такой запрос столбец `encrypted_signed_transaction`. Результат содержит адреса и публичные транзакционные метаданные — передавать его можно только в разрешённый внутренний канал расследования.

Не вставлять полный SQL-вывод в чат, публичный issue, общий лог или тикет с широкой аудиторией. Для передачи за пределы минимально необходимой incident-группы удалить/замаскировать payer/seller/fee-recipient/relayer addresses, quote ID и прочие идентификаторы; оставить только поля, нужные для конкретной проверки.

## 3. Решение по статусу ledger

| DB status | Интерпретация | Безопасное действие |
|---|---|---|
| `reserved`, `outbox_version = 1`, hash отсутствует | Новый outbox ещё не зафиксировал signed bytes. В текущем новом потоке broadcast запрещён до статуса `prepared`. Reconciler без исходного запроса не может сам подготовить транзакцию. | Не создавать новый payload. Exact same request может совпасть только по fingerprint **и** request hash; продолжение возможно только штатным settlement-кодом в разрешённом локальном окружении и лишь после его блокировок/валидаций. `relayer_busy`/`unavailable` — это stop, а не разрешение на ручную подготовку или отправку. Для любого удалённого окружения — отдельное разрешение. |
| `reserved`, hash есть | Недопустимое/несогласованное состояние для текущего outbox-перехода: `markPrepared` должен атомарно установить status `prepared` вместе с hash, plan и ciphertext. Возможны несовместимая схема, повреждение/ручная правка или bug. | Для совпадающего fingerprint/request hash read-only preflight адаптера обнаруживает это до вызова chain simulation; facilitator verify отвечает `settlement_state_inconsistent`. `settle()` повторно fail-closed проверяет строку до receipt/nonce lookup, broadcast и finalization. Reconciler оставляет row без изменений, не вызывает chain и увеличивает `stateInconsistencies` (также `unknown`). Не трактовать как обычный pending; не resend, не редактировать и не менять status. Сохранить read-only evidence и эскалировать как state/schema inconsistency. |
| `reserved`/`unknown`, `outbox_version IS NULL`, hash отсутствует | Legacy-запись до durable outbox: нельзя доказать, что прежний код не успел отправить транзакцию до падения. | Только ручное расследование по разрешённым read-only источникам. Один `not_found` не доказывает отсутствие транзакции. Не отправлять новый tx. |
| `prepared`, hash и encrypted bytes есть | Подписанная транзакция и её hash durable-сохранены; неизвестно, дошёл ли broadcast до RPC. | Не редактировать и не расшифровывать bytes вручную. Программный recovery может повторить broadcast **только** теми же bytes после endpoint-local `not_found` и совпадения локально вычисленного hash. `found` exact — отметить/сохранить как submitted без resend. Любой другой outcome — оставить pending. |
| `submitted`, hash есть | Broadcast RPC вернул совпадающий hash либо exact sender+nonce lookup подтвердил, что endpoint видит эту транзакцию/plan. Это **не** доказывает inclusion, receipt или finality. | Проверять только этот hash. Отсутствие receipt, timeout или `not_found` не дают права на resend из состояния `submitted`. Exact `found` остаётся pending/submitted. |
| `unknown`, hash есть, `settlement_nonce_conflict` | На том же relayer nonce обнаружена транзакция с иным hash или несовпадающими параметрами. В result могут быть competing hash, relayer и nonce. | Немедленно остановить resend/replacement. Read-only проверка **исходного durable hash** может продолжаться; если именно он получил finality и точный ожидаемый event, reconciler способен подтвердить исходную settlement. Не принимать competing hash как замену и не занимать nonce новой транзакцией. Иначе — ручное сопоставление обеих транзакций и plan. |
| `unknown`, hash отсутствует | Неопределённый/исторический исход без durable transaction identity. | Manual review only. Не запускать новый split по той же пользовательской оплате, пока исход не установлен. |
| `confirmed` | Новый путь записывает terminal success только после достаточной настроенной finality depth, canonical block-hash match и точного `PaymentSplit`. | Не переоткрывать row и не повторять оплату. Если после terminal подтверждения обнаружен reorg, это отдельный incident: текущий код автоматически terminal status не отменяет. |
| `failed` | Terminal отказ после проверки. Смысл определяется `result.errorReason`; один статус `failed` не всегда доказывает отсутствие движения средств. | См. разбор причин ниже. Не повторять оплату автоматически и не менять row вручную. |

### Интерпретация `failed`

- `splitter_transaction_reverted`: после finality receipt транзакции reverted; состояние EVM-операции откатилось, но relayer мог потратить gas. Не подменять hash и не запускать автоматическую замену.
- `splitter_event_mismatch`: receipt был успешен, но точный ожидаемый `PaymentSplit` не найден. Возможное движение средств считать **не исключённым** до проверки транзакции/контракта; повторный платёж особенно опасен.
- `splitter_simulation_failed`, `splitter_transaction_preparation_failed`, `splitter_transaction_plan_invalid` или `splitter_transaction_encryption_failed`: новый adapter завершил обработку до broadcast, если у записи нет hash. Сначала всё равно перепроверить row и версию кода; причина не разрешает вручную повторно отправлять транзакцию.
- Другой `safe_error_code` или несогласованность между `status`, hash и result: остановиться и эскалировать.

## 4. Действия по sender+nonce lookup и receipt

Lookup возвращает один из четырёх outcomes:

| Outcome | Значение | Правило |
|---|---|---|
| `found` | Этот endpoint нашёл transaction для relayer+nonce. | Сверить hash, chain ID, sender, nonce, `to`, value, calldata hash и durable hash/plan. Exact match подтверждает только идентичность транзакции, не finality. Другой hash или любое отличие — `settlement_nonce_conflict`, stop. |
| `not_found` | Конкретный endpoint сейчас не нашёл транзакцию. | Это не доказательство глобального отсутствия: возможны backend/indexing/pending-pool задержки. Повтор допустим только программным recovery для `prepared` и только теми же authenticated signed bytes; никогда не создаёт новую подпись или nonce. |
| `unsupported` | Метод lookup не доступен на этом RPC. | Никакого resend. Оставить pending/manual review. |
| `provider_error` / timeout | Результат неизвестен из-за сбоя/таймаута. | Никакого resend. Повторить только read-only диагностику позднее по утверждённому endpoint; не считать ошибку `not_found`. |

Для receipt применяются такие правила:

- `receipt = null`: использовать sender+nonce правила выше; не подменять hash.
- Недостаточная глубина: `awaiting_confirmations`, не terminal. Текущий local default `1` предназначен для разработки на Anvil и не является Production policy.
- `receipt.blockHash` отличается от canonical hash того же номера блока: считать возможным reorg и оставить запись pending. Повторно наблюдать **тот же hash**; не делать replacement.
- Отсутствуют receipt `blockNumber`/`blockHash`, canonical block недоступен, или head/block-hash RPC завершился ошибкой/таймаутом: fail closed, не финализировать. В reconciler эти случаи отражаются счётчиками `finalityErrors`; для reorg — `reorgs`; для малой глубины — `awaitingConfirmations`.
- Reverted receipt и успешный receipt с mismatched event могут стать terminal `failed` только после настроенной finality проверки. Успешный receipt с mismatched event считать потенциально оплаченным до доказательства обратного.

Текущая конфигурация finality доступна только в local-only runtime: `X402_V2_LOCAL_CONFIRMATIONS_REQUIRED` и `X402_V2_LOCAL_FINALITY_TIMEOUT_MS`. Runtime и worker получают одинаковые значения. Production depth, гарантия endpoint-а, мониторинг после terminal-порога и rollback/reorg response не утверждены.

## 5. Обязательный пакет для ручного расследования

Собрать минимальный, редактированный evidence bundle:

- timestamp/таймзона, request ID, `network`, resource path и номер сборки/версии сервиса;
- DB status, `safe_error_code`/`result.errorReason`, transaction hash (если есть), chain ID, публичный relayer address и nonce;
- только безопасные поля transaction plan: `to`, value, gas/fee параметры и `dataHash`; не передавать encrypted/raw signed transaction;
- lookup outcome, endpoint alias/provider и время запроса; секретную часть RPC URL вырезать;
- receipt status, block number/hash, canonical hash observation и настроенная глубина confirmations;
- при событии — только нужные публичные поля `PaymentSplit`: payer, seller, fee recipient, token, gross, fee, sellerNet и quote ID; сравнить с on-chain snapshot;
- число повторных наблюдений и действия, которые уже выполнялись; отдельно подтвердить, что второй tx/pay authorization не отправлялись.

Передавать bundle только в разрешённый внутренний канал. Никогда не прикладывать `.env`, ключи, пароль БД, API token, приватный ключ, buyer/quote signature, plaintext signed bytes или ciphertext outbox.

## 6. Критерии остановки и эскалации

Немедленно прекратить автоматические/ручные send-действия и оставить запись заблокированной, если обнаружено любое из условий:

1. другой hash или несовпадающий payload на том же `(chain ID, relayer, nonce)`;
2. старый hashless `reserved`/`unknown` или отсутствуют durable plan/raw bytes;
3. RPC `unsupported`, timeout, error или endpoint-only `not_found`, когда запись не `prepared`;
4. receipt block identity отсутствует, canonical hash mismatch, либо не достигнута finality depth;
5. `failed` с `splitter_event_mismatch`, неизвестным error code или неясной возможностью движения средств;
6. данные DB, receipt, transaction plan и `PaymentSplit` расходятся;
7. неизвестно, используется ли локальная, Preview или Production БД/RPC, либо версия миграции не подтверждена;
8. worker не может подтвердить acquire/renew lease или наблюдает потерю владения: прекратить новые RPC и DB-изменения, оставить settlement для следующего владельца и не обходить lease вручную.

Для nonce conflict сохранять исходный hash, competing hash и plan в ledger как доказательство; не очищать nonce/ledger row и не копировать ciphertext из БД. Текущая реализация намеренно не заменяет fee и не может автоматически разрешить такой конфликт.

Legacy-строка с `outbox_version IS NULL` и status `reserved`, `submitted` или `unknown` блокирует новые durable outbox preparations через DB guard `legacyActive` на уровне всей общей БД/store: запрос не фильтрует по chain/network или relayer. Следовательно, одна такая запись может задержать подготовку и broadcast новых settlement для всех chain/relayer, использующих этот store. Это не следует понимать как блокировку уже подготовленных строк или всех операций БД. Не обходить guard архивированием, удалением или прямым изменением строки; сначала провести одобренное manual review.

## 7. Что ещё требуется для Production-runbook

Перед применением к любому удалённому окружению отдельный владелец должен утвердить: выбранный RPC/provider и sender+nonce capability; confirmation depth и reorg/finality semantics; manual replacement protocol и nonce ownership; миграции 0015–0017, backup/restore/rollback и эксплуатационные параметры lease; pause/kill switch; alerts и on-call ownership; redaction/access policy; проверенный incident rehearsal без платежа (а любой сетевой тест/платёж — только по отдельному явному разрешению). Локальная multi-instance lease проверка не доказывает поведение при сетевых разделениях, остановке процесса/VM, длительной паузе event loop или конкретных production pool/RPC. Независимые read-only reviews проверили shutdown lifecycle: помимо уточнения heartbeat во время drain и ожидания медленного release, выявлена гонка stop во время ожидаемого `shouldContinue` renewal. Worker теперь повторно проверяет stop после завершения renewal; регрессионный тест доказывает, что следующий RPC не начинается. Это не заменяет отдельное operational/owner approval: runbook остаётся draft и не применяется к удалённым окружениям без утверждения перечисленных gates.


### Additional coordination and data-lifecycle gates

Локальный `reconciliation-worker.ts` теперь получает PostgreSQL singleton lease из таблицы `x402_fee_split_reconciliation_leases` (миграция `0017`). Один ключ `global`, случайный owner UUID и `lease_expires_at` по часам БД обеспечивают атомарный acquire через `INSERT .. ON CONFLICT .. WHERE expired`; renewal требует совпадающего владельца и ещё не истёкшего lease; release также owner-checked. Запросы короткие и независимые, transaction/advisory lock не удерживается во время RPC. Worker обновляет lease heartbeat-ом; renewals single-flight, и любой отрицательный результат/ошибка latch-ит потерю владения, так что поздний успешный ответ не может снова разрешить продолжение. Worker повторно проверяет/renew перед продолжением после RPC, прекращает новые candidate/RPC/DB шаги при потере lease и освобождает lease в `finally`. При `stop()` прекращается дальнейшее расписание, а `shouldContinue` блокирует следующие шаги reconciliation; пока активный run дожидается уже начатого RPC/read, heartbeat намеренно продолжает поддерживать lease, чтобы другой экземпляр не выполнил takeover во время drain. Когда активная reconciliation завершена, finalizer очищает heartbeat, запрещает новые renewals, ждёт уже начатый renewal и затем ожидает завершения owner-checked release (успешного либо завершившегося с ошибкой, которая передаётся в `onError`). Поэтому promise `stop()` и Fastify `onClose` завершаются только после active-run finalizer и release attempt. При принудительном завершении процесса текущий lease не освобождается, а истекает по DB clock.

Это координация обычных запусков, **не строгий fencing token**. Lease expiry не может отменить RPC, уже начатый старым worker; после потери lease тот worker не должен начинать новые шаги и проверяет владение после RPC и перед последующими DB mutations, но внешний RPC может завершиться позднее. Проверка/renew lease и следующая settlement-store mutation — отдельные SQL-вызовы: lease может потеряться в промежутке, поэтому эта схема не гарантирует fencing каждой DB mutation. Store применяет fingerprint/request-hash/status/hash conditions, но строгая stale-owner защита потребовала бы проверки owner token/expiry в той же SQL-транзакции или statement, что и каждая mutation; этого сейчас нет. Для broadcast фундаментальная защита остаётся прежней: транзакция уже имеет сохранённые hash и encrypted signed bytes, а повтор разрешён только для тех же bytes/hash — не создаётся второй fee split с новой подписью или nonce. DB advisory/nonce serialization — отдельный механизм и не заменяет worker lease.

Временные loopback PostgreSQL тесты проверяют параллельный acquire через два независимых DB-клиента, owner-only renew/release, lease expiry и takeover orphaned lease; worker unit tests покрывают общий lease между двумя инстансами, single-flight при pending renewal/heartbeat overlap и потерю lease при активном receipt RPC без последующих state mutations. Shutdown проверяется отдельными regression tests: (1) candidate read завершается, пока renewal ещё pending; финализатор не вызывает release и `stop()` не разрешается, пока renewal не завершится, затем ожидает gated release; (2) heartbeat продолжает renew во время активного drain, а новый candidate cycle не начинается и `stop()` ждёт задержанный release; (3) stop во время уже начатого `shouldContinue` renewal приводит к отказу следующего RPC, даже если renewal завершился успешно. Эти тесты не проверяют атомарное fencing в узком check-to-write gap. Локальные результаты не доказывают production startup, pool/transaction proxy, сетевые разделения, VM freeze или alerts. Нельзя считать persistent rollout одобренным до отдельной миграции/операционной проверки и owner approval.

Migration `0016` creates a unique index over every non-null `(transaction_chain_id, relayer_address, relayer_nonce)` row, including terminal history. Any retention/archive plan must preserve nonce-use evidence and must not make old nonces reusable in the ledger; replacement-attempt modeling also needs an explicit schema/process design. Review this constraint together with key/relayer and retention procedures before any persistent rollout.
