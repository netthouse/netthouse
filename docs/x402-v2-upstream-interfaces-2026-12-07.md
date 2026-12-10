# Проверенные upstream интерфейсы x402 v2

Проверено 7 декабря 2026 года перед изменением зависимостей и реализации. Источником версий published packages служит npm registry; определения и протокольный формат сверены с официальным репозиторием x402 Foundation.

## Совместимые версии, выбранные для локального этапа

`@x402/core@2.32.0` и `@x402/fastify@2.32.0` — согласованная пара: Fastify adapter зависит от `@x402/core ~2.32.0` и `@x402/extensions ~2.32.0`. Опубликованный `@x402/evm@2.32.0` также зависит от `@x402/core ~2.32.0`; он не добавлен, поскольку его EIP-3009 exact handler отправляет стандартный `transferWithAuthorization`, тогда как Netthouse fee split требует вызова `NetthouseFeeSplitter.splitAndSettle` с `receiveWithAuthorization`. У `@x402/core` уже опубликована 2.33.0, но EVM и Fastify integration на момент проверки совместно опубликованы как 2.32.0; поэтому локально зафиксирована согласованная 2.32.0 линия вместо смешивания minor releases.

## Подтверждённые контракты интерфейсов

- `SchemeNetworkClient.createPaymentPayload(x402Version, paymentRequirements, context?)` возвращает `{ x402Version, payload, extensions? }`. Core затем добавляет `accepted`, `resource` и остальную обёртку `PaymentPayload`.
- `SchemeNetworkServer` объявляет `defaultAssetTransferMethod`, `paymentFlows`, `parsePrice`, `enhancePaymentRequirements` и опциональное `enrichPaymentRequiredResponse`. У нового transfer method можно объявить только `authorization` flow; это сохраняет settlement после успешного resource handler.
- `SchemeNetworkFacilitator` реализует `scheme`, `caipFamily`, `getExtra`, `getSigners`, `verify` и `settle`.
- Fastify integration `paymentMiddleware(app, routes, resourceServer, ..., syncFacilitatorOnStart)` подключает официальный x402 HTTP adapter к Fastify; его route config принимает `accepts` с `scheme`, CAIP-2 `network`, `payTo`, `price` и `maxTimeoutSeconds`.
- `FacilitatorClient` может быть HTTP- или in-process реализацией и предоставляет `verify`, `settle` и `getSupported`. Это позволяет оставить внутреннюю проверку/settlement локально в API, одновременно предоставив совместимые facilitator HTTP routes.

## Wire format и fee split

Официальная HTTP v2 спецификация задаёт `PAYMENT-REQUIRED` для server → client (base64 PaymentRequired), `PAYMENT-SIGNATURE` для client → server (base64 PaymentPayload) и `PAYMENT-RESPONSE` для server → client (base64 SettlementResponse). Для browser clients первые и третьи заголовки должны быть exposed в CORS, второй — разрешён в preflight; `OPTIONS` должен проходить без оплаты.

Стандартный EVM `exact` method `eip3009` строит подпись `TransferWithAuthorization` и facilitator вызывает USDC `transferWithAuthorization`; он не исполняет custom splitter. Новый путь сохраняет `scheme: "exact"`, объявляет `extra.assetTransferMethod: "netthouse-fee-split"` и добавляет свои client/server/facilitator handlers. Клиент подписывает `ReceiveWithAuthorization` с `to = splitter` и `nonce = fee quote EIP-712 digest`; facilitator проверяет quote, buyer signature, требования и симулирует тот же `splitAndSettle`, который затем передаётся в settlement adapter.

## References

[1]: https://registry.npmjs.org/@x402%2Fcore/2.32.0 "Published @x402/core 2.32.0 metadata"
[2]: https://registry.npmjs.org/@x402%2Ffastify/2.32.0 "Published @x402/fastify 2.32.0 metadata"
[3]: https://registry.npmjs.org/@x402%2Fevm/2.32.0 "Published @x402/evm 2.32.0 metadata"
[4]: https://raw.githubusercontent.com/x402-foundation/x402/main/typescript/packages/core/src/types/mechanisms.ts "x402 mechanism role interfaces"
[5]: https://raw.githubusercontent.com/x402-foundation/x402/main/specs/schemes/exact/scheme_exact_evm.md "x402 exact EVM scheme"
[6]: https://raw.githubusercontent.com/x402-foundation/x402/main/specs/transports-v2/http.md "x402 HTTP v2 transport"
