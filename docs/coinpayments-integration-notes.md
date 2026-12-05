# CoinPayments для Netthouse: технические заметки

**Проверено:** 4 декабря 2026 г.
**Рабочая копия:** `/home/ubuntu/netthouse-coinpayments`, ветка `feat/coinpayments-ltct-preview`.

## Текущее состояние

Ветка содержит локальную интеграцию CoinPayments, но пока ничего не закоммичено и не отправлено в GitHub. Не выполнялись Preview/Production deploy, создание invoice, реальные или тестовые переводы. NOWPayments не удалялся: его история и webhook нужно сохранить до закрытия незавершённого расследования выплаты.

`BILLING_CRYPTO_PROVIDER` пустой или равен `nowpayments` — остаётся прежний провайдер. CoinPayments включается только явным выбором `coinpayments`. В режиме `ltct` checkout ограничен LTCT; в режиме `production` — фиксированными USDT TRC20 и USDC Base. Live-переход не выполнялся и требует отдельного разрешения.

## Проверенная часть интеграции

Официальный каталог CoinPayments подтверждает используемые ID: USD `5057`, LTCT `1002`, USDT TRC20 `9:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t`, USDC Base `51:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913`. Их наличие в публичном каталоге не доказывает, что merchant включил каждую валюту в своём аккаунте. LTCT — тестовая Litecoin Testnet-валюта без реальной стоимости; CoinPayments предлагает её для тестирования. Перед Live её нельзя оставлять доступной покупателям. [1] [2]

Приложение создаёт invoice на USD и фиксирует сеть на стороне сервера. Для используемого endpoint `POST /api/v2/merchant/invoices` схема V2 перечисляет `webhooks[]`, вложенные `notificationsUrl` и `notifications`. Код отправляет именно этот формат и подписывает исходящий POST. Общее руководство CoinPayments отдельно описывает per-invoice поле `webhookUrl`; в этой интеграции выбран формат, прямо перечисленный в схеме конкретного V2 endpoint. [3] [4]

В webhook используется raw JSON body. Проверяются Client ID, HMAC-подпись по официальным заголовкам, timestamp в пределах пяти минут и канонический публичный URL. Названия события и состояния сравниваются без учёта регистра, как рекомендует CoinPayments. Для активации тарифа нужен `invoiceCompleted` и `invoice.state=Completed`; одних `Paid`/`invoicePaid` недостаточно. [5] [6] [7]

Перед активацией код также требует, чтобы invoice ID принадлежал конкретной попытке оплаты, общая сумма и валюта invoice точно совпадали с USD-котировкой попытки, а завершённый платёж совпадал с выбранной валютой и контрактом сети. Проверяется, что подтверждённая native-fiat сумма не меньше указанного CoinPayments subtotal. Эта последняя проверка важна: merchant может вручную принять частичную оплату, и тогда invoice тоже может перейти в `Completed`. Только статус поэтому не доказывает полную оплату. [6] [8]

Preview и Live разделены по hostname: LTCT checkout должен обращаться к Preview webhook на том же host; Live hostname запрещён для режима `ltct`. Режим `production` привязан к `api.netthouse.com`, поэтому production-котировки не рекламируются Preview-сервису и Preview не создаёт live invoices.

## Проверки кода

Последний полный API-набор: **17 файлов, 191 тест пройден**. `pnpm turbo typecheck`: все 6 workspace-задач прошли. `git diff --check`: без ошибок. API ESLint завершился без ошибок; остались 35 предупреждений `no-explicit-any` в существующей тестовой инфраструктуре. Web ESLint завершился без ошибок; осталось одно предупреждение о существующем `Date.now()` в рендере Billing page. Сгенерированные `tsconfig.tsbuildinfo` восстановлены, чтобы не включать build-артефакты в изменения.

Это результаты статических и автоматических проверок; они не заменяют проверку merchant-настроек, доставку реального webhook или LTCT checkout после отдельного разрешения на Preview deploy и invoice.

## References

[1]: https://docs.coinpayments.net/api/currencies/routes/getCurrenciesV2 "CoinPayments currency catalogue API"
[2]: https://docs.coinpayments.net/api/testing-currency/ "CoinPayments testing currency LTCT"
[3]: https://docs.coinpayments.net/api/invoices/routes/postMerchantInvoicesV2 "CoinPayments V2 create invoice endpoint"
[4]: https://docs.coinpayments.net/api/webhooks/clients/setup "CoinPayments client webhook setup"
[5]: https://docs.coinpayments.net/api/webhooks/authenticating-requests/ "CoinPayments webhook authentication"
[6]: https://docs.coinpayments.net/api/webhooks/clients/payload "CoinPayments client webhook payload"
[7]: https://docs.coinpayments.net/api/invoices/statuses "CoinPayments invoice statuses"
[8]: https://docs.coinpayments.net/api/invoices/payment-errors "CoinPayments underpayment and invoice payment errors"
