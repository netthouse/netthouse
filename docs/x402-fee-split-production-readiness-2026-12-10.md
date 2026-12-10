# x402 fee-split: локальный статус подготовки к Production — 10 декабря 2026

Локальная подготовка пройдена, но Production не включён и развёрнут не был. Рабочая копия основана на `e1725f8`; текущие исправления и обновления ещё не закоммичены и не отправлены в GitHub.

## Что изменено

Добавлена проверка формы принятого x402 payment payload до использования `asset` и `payTo`. Повреждённый `PAYMENT-SIGNATURE`, совпадающий по базовым требованиям, теперь получает новый `402` challenge вместо `500`; добавлен регрессионный тест.

Ограничитель неудачных `/settle` запросов теперь включается только при явной локальной настройке. Это ограничитель памяти одного процесса, а не общий Production rate limit. Для нескольких экземпляров и запросов через Render нужен общий edge/Redis limiter. `trustProxy` не включался, поэтому код не начинает доверять клиентскому `X-Forwarded-For`.

Обновлены Next.js до `16.4.5`, Drizzle ORM до `0.45.2`, Drizzle Kit до `0.31.11` и Zod до `4.6.7`. Для транзитивных зависимостей зафиксированы исправленные версии `ws`, `fast-uri`, `hono`, `uuid`, `decode-uri-component` и `follow-redirects` через `pnpm-workspace.yaml`. Версии закрывают advisories из первоначального production-аудита: Next.js RCE [1] [2] [3], Drizzle SQL injection [4], Zod DoS [5], `ws` DoS [6] и другие уязвимые транзитивные версии.

## Проверки 10 декабря

- `pnpm audit --prod`: **0 critical, 0 high, 0 moderate, 0 low** после обновления lockfile.
- `pnpm typecheck`: **6 из 6** задач успешны.
- `pnpm build`: API, сайт и web build завершились успешно; сайт и web собраны на Next.js `16.4.5`.
- `pnpm test`: **344 пройдены, 1 пропущен**; в том числе оба новых регрессионных теста.
- Loopback PostgreSQL integration: **17/17 пройдены**.
- `drizzle-kit check` и `git diff --check` прошли.
- Lint завершился без ошибок, но сохранились предупреждения: API — **75**, web — **21**.

Foundry `forge` и Anvil в текущей среде отсутствуют. Поэтому Anvil E2E в общем API suite пропущен, а Solidity build/tests после этих изменений не запускались. Успешные локальные PostgreSQL-тесты не меняют Production БД.

## Что остаётся до включения Production

1. Не сливать PR #19 без отдельного разрешения. Этот проход не создавал коммит, не делал push и не запускал удалённый deployment.
2. Настроить и проверить shared rate limit для публичного `/settle` на edge/Redis до масштабирования сервиса.
3. Повторить Foundry и Anvil E2E после установки инструментов; текущий результат относится только к тестам, доступным в Sandbox.
4. Отдельно развернуть и проверить Base Mainnet splitter, адрес, роли, код и финансирование relayer/guardian.
5. Настроить Render Production flag и secrets, проверить RPC, цены, комиссии и алерты. Production-флаги и секреты в этом проходе не менялись.
6. Провести разрешённую Production миграцию после бэкапа и согласования rollback; удалённые БД в этом проходе не трогались.
7. Внешний аудит не проводился. Пользователь решил продолжать без ожидания аудита; этот статус не меняет оставшиеся эксплуатационные проверки.

Пилотные лимиты `10 settlements/day`, `0.00005 ETH/day` и `0.000005 ETH/settlement` для L2, а также оценочный all-in reserve `0.0001 ETH/day` и `0.00001 ETH/settlement` не задавались в Render и этим обновлением не менялись.

## References

[1]: https://github.com/advisories/GHSA-vcvr-r3jv-pc5j "Next.js ImageResponse remote code execution advisory"
[2]: https://github.com/advisories/GHSA-2464-fhr4-w9xw "Next.js SVG image optimization remote code execution advisory"
[3]: https://github.com/advisories/GHSA-673q-mjm6-r5xr "Next.js typed-array cache remote code execution advisory"
[4]: https://github.com/advisories/GHSA-gpj5-g38j-94v9 "Drizzle ORM SQL injection advisory"
[5]: https://github.com/advisories/GHSA-mrhx-c7xc-m3w5 "Zod memory exhaustion advisory"
[6]: https://github.com/advisories/GHSA-37g9-w4hg-h9qr "ws unbounded pong response memory exhaustion advisory"
[7]: https://github.com/advisories/GHSA-qr28-fpjm-wq7f "decode-uri-component denial-of-service advisory"
[8]: https://github.com/advisories/GHSA-mrwp-f3q8-3g9p "follow-redirects credential forwarding advisory"
[9]: https://github.com/advisories/GHSA-w5hq-g745-h8pq "uuid vulnerability advisory"
[10]: https://github.com/advisories/GHSA-389g-gv7q-r4x8 "Fastify denial-of-service advisory"
