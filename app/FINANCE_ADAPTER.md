# Финансовый DEV-адаптер v0.4

Отдельное продолжение [финансового хранения 011](FINANCE_PERSISTENCE.md)
и [чистого контракта](FINANCE_LEDGER.md). Это не банковская интеграция:
операции изменяют **только личный учёт подтверждённых фактов**, никогда
не двигают реальные средства или открывают банк. Никаких старых балансов,
реальных данных, автоматических проводок, production grants или
развёртывания. Миграции 001–011 и чистый контракт неизменны.

## Аутентифицированный HTTP (DEV)

HTTP-маршруты регистрируются только в существующей DEV-ветке сервера.
Существующая cookie/session identity, `x-session-id`, Origin/CSRF
и ограничения тела неизменны; no-store. Владелец только из проверенной
сессии. В запросах нет owner, source, grant, счётчика произвольных
полномочий или серверного timestamp. Ни заголовок, ни ID чужой записи
не дают доступа. Неизвестный и чужой ID одинаково не найден.

- `POST /api/finance`: тело — точный `FinanceCommand` (включая
  фиксированный action, canonical lowercase UUID key, ожидаемая
  owner ledger version, обязательные для операции поля и строки
  минимальных единиц). Успех 200 `{status:"accepted"|"replay",event}`.
  Event содержит ID, effective day, append version, recorded_at,
  источник, исходную команду и точные проводки. Exact retry одинаковой
  команды с тем же ключом возвращает тот же исходный event, даже если
  новая ревизия уже существует. Другой payload или версия с тем же
  ключом — конфликт. Клиент должен повторно прочитать текущую ревизию
  перед **новым** намерением; не перезаписывать историю и не повторять
  другую команду под старым ключом.
- `POST /api/finance/query`: строго один из JSON-объектов:
  - `{action:"accounts",limit?,after_id?,through?}` →
    `{status:"ok",version,accounts,more,next?}`, UUID keyset, баланс
    as-of inclusive локального дня, если передано through.
  - `{action:"events",limit?,after_version?}` →
    `{status:"ok",version,events,more,next?}`, append sequence cursor.
  - `{action:"summary",from,through}` →
    `{status:"ok",version,summary}`, до 366 календарных дней
    включительно, отдельно каждая валюта. Отчёт не изменяет баланс.
  - Страницы 1–100, default 30. Использовать next только при more;
    при изменении version между страницами обновить выборку,
    не выдавать смешанный снимок за один актуальный отчёт.
  - POST для структурированных ограниченных read-фильтров также
    требует действующий CSRF-токен; не использовать URL-фильтры.
- `GET /api/finance/clock` → `{status:"ok",version,today,time_zone:"UTC"}`.
  В 001–011 ещё нет сохранённой timezone владельца. DEV явно использует
  UTC из доверенного server clock; не берёт зону/день из браузера,
  тела или заголовка. Клиенту показывать этот источник и актуальную
  date boundary, не считать локальный день браузера разрешением
  записать будущий факт. До production необходима отдельная
  согласованная owner-local timezone модель и проверка полночных
  границ; нельзя устанавливать неявную зону чужого аккаунта.

Статусы ошибок: 400 `invalid_input`; отсутствующая/просроченная
сессия или неверный sid — 401; forbidden — 403 (глобальный
CSRF/Origin может отклонить POST раньше сессии); чужой/неизвестный
target — 404 `not_found`; 409 с фиксированным business status
(stale/key_conflict/день/валюта/cap/reversal/archive и др.);
503 `invalid_context` для недоступного доверенного clock.
Ошибки инфраструктуры не превращать в успешную запись.
Отклонённая команда не создаёт проводок, account, receipt или версию.
Production endpoints отсутствуют. Не добавлять финансовый модуль
в список фактически доступных UI возможностей до отдельной
ручной и mobile-приёмки.

## Внутренний scoped MCP SDK (DEV)

Отдельные scopes `finance:read` и `finance:write` не наследуют
task/journal/habit/preference разрешения и не включают их автоматически.
В публичном срезе проверяется только изолированная SDK регистрация;
новые scopes **не подключены к OAuth launcher** или внешнему ресурсу.
Будущий issuer должен отдельно предоставить opt-in согласие, привязку
grant к owner/client/audience, expiry/revocation и реальные OAuth/SDK
тесты. Не выдавать marketplace/external возможности по одному local SDK тесту.

При наличии read scope:
- `finance_accounts({query:{limit?,after_id?,through?}})`
- `finance_events({query:{limit?,after_version?}})`
- `finance_summary({query:{from,through}})`
- `finance_clock({})`

При наличии write scope:
- `finance_post({command:<точный FinanceCommand>})` — все продуманные
  обычные обратимые учётные операции: открыть/переименовать/архивировать
  (ноль)/повторно открыть, доход, расход, перевод внутри своих счетов,
  FX по двум явно заданным фактическим суммам, отдельная комиссия,
  частичный связанный refund, reason-корректировка, точная компенсация
  исходных проводок. Нет delete/replace posted history, массовой
  необратимой правки, доступа к секретам, банковского перевода,
  оплаты, импорта/экспорта или придуманного финансового события.
  Write-only не получает read tool; read-only не получает write tool.
  Для удобного ввода обычно нужны оба явно одобренных scope.

Tool input schema — строго типизированные отдельные действия, вложенные
semantic records. Canonical pure parser обязателен после SDK валидации,
без coercion суммы/даты/версии. SDK протокольный parser нормализует
outer arguments envelope (например, собственный `__proto__` удаляется
до tool schema). Поэтому **все смысловые фильтры и команда** находятся
в строгой вложенной записи, где unknown/constructor/own `__proto__`
отклоняются, и никакие права не выводятся из envelope. Синтетический
тест подтверждает, что такая outer нормализация не меняет счёт,
фильтр, сумму, target, ID или exact replay и не создаёт копию.
Строгая проверка raw outer envelope для будущего внешнего HTTP MCP
остаётся отдельным условием транспортной приёмки, не заявляется
для текущего SDK. REST принимает исходные строгие JSON records.

Verified token Actor копируется в собственный неизменяемый для
вызова identity snapshot. В одной транзакции проверяется актуальный
grant, scope token и активный owner, берутся owner/global receipt
locks, после возможного ожидания снова проверяется живой grant
и expiry **до чтения и exact replay/записи**. Grant row FOR SHARE
не даёт revoke/изменить доступ посреди транзакции. Новый MCP event
хранит source=mcp; retry через REST возвращает прежний source,
не создаёт второй факт. Audit фиксирует только module action,
outcome, event ID/key/version (не memo, суммы, query filters,
пароли или полный ответ). Если реальная legacy гонка receipt
заставляет транзакцию откатиться, finance не записывает частичный
аудит и состояние. Ни один tool не принимает actor из тела.
Ошибки tool возвращают фиксированный статус (FORBIDDEN, STALE,
KEY_CONFLICT, NOT_FOUND, REFUND_EXCEEDS и др.), а не сырые данные.

## Приёмка

Синтетические проверки проходят фактический HTTP и внутренний MCP
SDK, включая invite/login, session/CSRF/Origin/SID, cross-owner и
известный чужой ID, независимые read/write scopes, истёкший,
отозванный, урезанный, wrong client/owner grant, повторный
вызов после discovery, expiry между первой/последней проверкой,
mutation trusted actor object, owner deactivate, logout, точные
minor strings, concurrent same/different keys, cross-domain collision,
полный учёт движения, audit и no duplicate/fake data. Native
дополнительно удерживает реальный UPDATE revoke на отдельном
соединении, требует lock_timeout 55P03 на прямой complete command,
затем подтверждает запрет после commit revoke. Production регистрация
отсутствует и обращения к БД запрещены.

Команда `node --import tsx --test api/finance-adapter.test.ts`
из app/. Независимые native PG, cumulative old suites и both builds
обязательны перед draft. Ранее сформулированный [011 backup/restore
release blocker](FINANCE_PERSISTENCE.md) не снят: реальный
production остаётся выключенным. UI, внешние OAuth/MCP, действительная
owner-zone политика и полный backup/restore требуют собственных
точных приёмок. Функции записи не следует показывать как управляющие
реальными деньгами.
