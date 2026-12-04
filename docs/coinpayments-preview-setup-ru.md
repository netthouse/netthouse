# CoinPayments: безопасная проверка LTCT в Preview

## Перед началом

Изменения пока находятся только в локальной ветке `feat/coinpayments-ltct-preview`. Не было commit, push, deploy или создания invoice. Поэтому сначала нужно отдельно разрешить подготовку/отправку ветки и Preview deploy; текущая инструкция сама по себе не включает платёжный процесс. Live service и NOWPayments-настройки не трогать.

LTCT — бесплатная тестовая валюта Litecoin Testnet без реальной стоимости, а не отдельный CoinPayments API sandbox. После Preview deploy запросы будут идти в ваш CoinPayments merchant account с новым Client ID/secret; выбор сети на сервере жёстко ограничен LTCT. Это проверяет Preview checkout и callback, но не доказывает, что Live USDT/USDC settlement и выплаты работают. [1] [2]

## Настройки Render — только Preview

1. В Render откройте именно сервис `netthouse-api-sandbox-preview`, не `netthouse-api`. В Preview → Environment добавьте/обновите эти переменные:

   ```text
   BILLING_CRYPTO_PROVIDER=coinpayments
   COINPAYMENTS_MODE=ltct
   COINPAYMENTS_CLIENT_ID=<Client ID созданной CoinPayments integration>
   COINPAYMENTS_CLIENT_SECRET=<новый secret из CoinPayments>
   COINPAYMENTS_WEBHOOK_URL=https://netthouse-api-sandbox-preview.onrender.com/webhooks/coinpayments
   COINPAYMENTS_API_BASE_URL=https://a-api.coinpayments.net
   ```

   Client secret в чат не присылайте и в исходники не вставляйте. `COINPAYMENTS_API_BASE_URL` необязателен, потому что приложение использует Instance A по умолчанию. В V2 invoice body само прикрепляет Preview callback и набор событий в `webhooks[]`; добавлять Live URL сюда нельзя. [3]

2. Не меняйте и не удаляйте NOWPayments-переменные, секреты, аккаунт или историю платежей. Не добавляйте эти CoinPayments-переменные в Live `netthouse-api`.

3. После отдельного разрешения на Preview deploy дождитесь зелёного статуса и проверьте `https://netthouse-api-sandbox-preview.onrender.com/health` — ожидается HTTP 200 и `status: ok`.

## Проверка без реальных средств

4. В Preview откройте Billing нужной организации. Должен быть доступен только LTCT и должно отображаться предупреждение, что это тестовая валюта без реальной стоимости. Если показываются USDT, USDC или другая сеть — остановитесь, ничего не оплачивайте.

5. Создание hosted invoice — отдельный шаг: не нажимайте checkout до отдельного явного разрешения. После разрешения создавайте только одну Preview invoice на LTCT; до любого действия с кошельком проверьте, что на странице CoinPayments указана LTCT, а не реальный токен. Не отправляйте USDT, USDC, LTC mainnet или другую реальную валюту.

6. Если вы решите проверить и fulfillment, используйте только бесплатные тестовые LTCT из Litecoin Testnet. Дождитесь webhook-события `invoiceCompleted`; до этого Pro не должен включаться. Приложение отклоняет неполную оплату, даже если частичный платёж вручную помечен как `Completed`. Сохраните invoice ID, время и итоговый статус. Не публикуйте Client secret или webhook-подпись.

7. После теста оставьте Live выключенным. `COINPAYMENTS_MODE=production` и переключение `BILLING_CRYPTO_PROVIDER` на Live допускаются только после отдельного разрешения. В Live приложение рассчитано на USDT TRC20 и USDC Base; LTCT должен быть отключён для реальных покупателей. [1] [4]

## References

[1]: https://docs.coinpayments.net/api/testing-currency/ "CoinPayments testing currency LTCT"
[2]: https://docs.coinpayments.net/api/auth/create-integration "CoinPayments API integration and credentials"
[3]: https://docs.coinpayments.net/api/invoices/routes/postMerchantInvoicesV2 "CoinPayments V2 create invoice endpoint"
[4]: https://docs.coinpayments.net/api/invoices/statuses "CoinPayments invoice statuses"
