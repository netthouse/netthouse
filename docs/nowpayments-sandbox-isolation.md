# Изоляция NOWPayments Sandbox

Этот патч требует явного выбора режима NOWPayments и отделяет настройки sandbox от Production. Он не меняет Render, Neon, историю Git или работающие сервисы.

## Поведение приложения

`NOWPAYMENTS_MODE` должен иметь ровно одно из значений: `sandbox` или `production`. Если переменная пустая или содержит другое значение, checkout вернёт HTTP 503: приложение не создаст попытку платежа и не обратится к NOWPayments. Это намеренный отказ без небезопасного значения по умолчанию.

При `NOWPAYMENTS_MODE=sandbox` API использует фиксированный адрес `https://api-sandbox.nowpayments.io/v1`, читает только sandbox credentials и требует отдельные callback/redirect URL. Переменная `NOWPAYMENTS_SANDBOX_PAY_CURRENCY` обязательна и принимает только `usdc` (USDC Ethereum) или `usdcmatic` (USDC Polygon); значение `usdcbase` для Sandbox запрещено. Для текущей проверки используй `usdc`. Production продолжает использовать фиксированную валюту `usdcbase`. Приложение не подставит live-ключи, `NOWPAYMENTS_IPN_URL`, `WEB_URL`, Production API или Production currency при неполных sandbox-настройках. Sandbox callback и web URL должны использовать HTTPS и не могут указывать на текущие Production-хосты Netthouse.

При `NOWPAYMENTS_MODE=production` используются прежние live-переменные и Production API. Поскольку выбор режима теперь обязателен, перед будущим Production-деплоем потребуется явно указать `NOWPAYMENTS_MODE=production`. В рамках этой задачи не меняй Live-переменные Render и не запускай этот патч в Production.

## Настройка только для Preview

Используй отдельный Preview API в Render и отдельную ветку Neon, не связанную с Production. Preview web должен обращаться к этому Preview API. Не используй Live-сервис Render или Production-базу Neon.

Только в переменных Preview API задай:

```text
NOWPAYMENTS_MODE=sandbox
NOWPAYMENTS_SANDBOX_API_KEY=<ключ из NOWPayments Sandbox>
NOWPAYMENTS_SANDBOX_IPN_SECRET=<IPN secret из NOWPayments Sandbox>
NOWPAYMENTS_SANDBOX_IPN_URL=https://<preview-api-host>/webhooks/nowpayments
NOWPAYMENTS_SANDBOX_WEB_URL=https://<preview-web-host>
NOWPAYMENTS_SANDBOX_PAY_CURRENCY=usdc
```

Не копируй live-значения в эти поля. Не указывай для sandbox callback адрес `https://api.netthouse.com/webhooks/nowpayments`, а для sandbox web — `https://app.netthouse.com`. Храни секреты только в Render; не отправляй их в чат и не записывай в patch или файлы репозитория. Callback должен быть публично доступен по HTTPS; требования к IPN описаны в [официальном руководстве NOWPayments](https://nowpayments.zendesk.com/hc/en-us/articles/21395546303389-IPN-and-how-to-setup).

До создания sandbox invoice проверь настройки Preview-сервиса: `NOWPAYMENTS_MODE=sandbox`, подключение к Preview-базе и Preview-адреса web/API. Checkout остаётся по пути `/billing/checkout`, но обратится к sandbox API только при корректном режиме и наличии всех sandbox-переменных.

Webhook со статусом `finished` не активирует подписку, если `actually_paid` отсутствует, не является числом или равен нулю. Это предотвращает ложную активацию на Sandbox, где в истории может появиться `finished` при `Actually paid: 0`. Такая invoice не является подтверждением полученных средств; не запускай оплату и не трактуй Sandbox-статус как Production-подтверждение.

## Ограничение Sandbox

Netthouse создаёт invoice через `POST /invoice`. NOWPayments публично называет Ethereum USDC `USDC`, а Polygon USDC — `USDCMATIC`; API-переменная для Sandbox нормализуется в нижний регистр (`usdc`/`usdcmatic`). Источники: [USDC Ethereum](https://nowpayments.io/supported-coins/usdc-payments) и [USDC Polygon](https://nowpayments.io/supported-coins/usdcmatic-payments). В [официальном руководстве NOWPayments Sandbox](https://documenter.getpostman.com/view/7907941/T1LSCRHC) тестовые `case`-сценарии описаны для `create payment`, а также указано, что Sandbox с 2025 года не синхронизируется с Production и совместимость не гарантируется. Точный текст ошибки провайдера логируется только в ограниченных, очищенных полях; секреты и полный ответ не записываются. Доступная документация не подтверждает эмуляцию всех статусов именно для invoice-flow. Успешное завершение, ошибки, истечение, возвраты, дубли webhook и переходы подписки по-прежнему покрываются mock-тестами. Не заменяй эту проверку реальным платежом или testnet-переводом.

## Проверки

Запусти API-тесты жизненного цикла и typecheck, затем просмотри patch и выполни `git diff --check`. Тесты покрывают пустой/неверный режим, отсутствие sandbox credentials, отказ от Production callback/web URL в sandbox, выбор только sandbox-ключей и URL, а также проверку подписи IPN отдельным sandbox secret. Commit, push, миграция базы и deploy в этот патч не входят.
