# Настройки аккаунта · основание v0.3 (DEV, чистый контракт)

Основание: утверждённые [макет](../README.md), [план](../docs/ROADMAP.md)
и [архитектура](../docs/ARCHITECTURE.md). Это **DEV-кандидат**, добавляющий
к контракту и persistence-сервису 010 аутентифицированные DEV HTTP маршруты
и отдельно проверяемую внутреннюю регистрацию SDK. Не новая страница,
не рабочие настройки VPS и не разрешение на production. OAuth, внешнее
MCP-подключение, production-контур и UI не изменены. Старые маршруты и
интерфейс ещё не используют фильтр, поэтому не считать скрытие
интегрированным во все представления приложения.

## Что настраиваем

«Сегодня» всегда доступно. Остальные пять групп сохраняют утверждённый порядок:

| Ключ группы | Название | Модули макета (стабильные ключи) |
| --- | --- | --- |
| planning | Планирование | tasks, work, personal_projects, goals, habits |
| finance | Финансы | finance |
| health | Здоровье | sport, nutrition, sleep, meditation, wellbeing, health_metrics |
| development | Развитие | learning, notes, knowledge |
| personal | Моя жизнь | journal, contacts, life_review, documents_assets |

Глобальные страницы: Сегодня, Календарь, Хронология, Поиск, Входящие и
Настройки. Они не отключаются этой настройкой. Хронологию можно также
открывать из «Моя жизнь», если группа доступна. Календарь и хронология
показывают только видимые источники и только имеющиеся соответствующие записи.
Не создают факты, не меняют даты, не меняют выполненность.
Календарь по-прежнему не превращается в список веса, привычек и иных фактов.

Три состояния модуля:
- **Виден**: функция реально доступна в данном проверенном релизе и включена владельцем.
- **Скрыт**: функция реально доступна, но владелец убрал её из интерфейса.
- **В разработке**: функция пока не доступна в релизе независимо от сохранённой
  настройки. Нет ссылок, кнопки создания, поддельных пустых результатов
  или заявления о готовности; в настройках можно обозначить как недоступную.

Новая настройка по умолчанию ничего не скрывает и хранит все пять групп
в утверждённом порядке. Но сами возможности — отдельный доверенный
список, определяемый сервером/проверенной сборкой, **не** вводом владельца
и **не** полем базы настроек. На текущем DEV-срезе из этого списка
используются задачи и дневник; привычки подключаются только после отдельной
приёмки их реализации. Финансы, здоровье, обучение и остальные будущие
разделы не становятся доступными из-за наличия ключа в контракте.

Видимые группы — только группы с хотя бы одним видимым доступным модулем.
На телефоне: «Сегодня», до трёх первых видимых групп в выбранном порядке,
«Ещё». При меньшем числе групп кнопок меньше, без пустых заглушек.
Оставшиеся группы и глобальные инструменты доступны в «Ещё»; на компьютере
видимые группы и их видимые дочерние разделы в боковом меню. Скрытие группы
не стирает её место в сохранённом порядке; повторное включение модуля
возвращает группу на прежнюю позицию. Модуль, временно отсутствующий в
более раннем релизе, сохраняет своё скрытое состояние при других правках.

На первом этапе — только видимость модулей и порядок групп мобильного меню.
Перестановка модулей внутри групп, состав/порядок карточек главной,
функциональный выключатель учёта рабочего времени (отдельно от рабочих
задач), интеграции и настройки ChatGPT — отдельные контрактные решения.
Не делать их фиктивными переключателями «работает». Не добавлять категории
дневника. Выключатель рабочего времени позже не удаляет задачи, выбранный
график или фактически записанные часы.

### Поведение скрытия

Скрытие — **обратимая настройка отображения**, не удаление, не
отзыв разрешений, не отключение расписания и не запрет записи фактов.
В интерфейсе исключаются ссылки/счётчики/карточки и результаты поиска
скрытых источников; календарь, Сегодня, хронология, выбор материала,
ссылки из входящих не открывают скрытый модуль. Если устаревшая вкладка,
ссылка или прямой переход ведёт туда, показать «Раздел скрыт» и ссылку
на Настройки (без автоматического включения и без раскрытия содержимого).
Входящие без категории сохраняются, как и их связи. При отключении
текущего раздела перейти на Сегодня или в его доступную группу после
успешной записи настройки. Все исходные идентификаторы, версии и истории
сохраняются; включение показывает прежние записи и запланированные
расписания, без создания/копирования фактических событий. Удаление данных,
выгрузка и резервная копия — отдельные операции; скрытые записи остаются
в полной резервной копии. В интерфейсе явно пояснить, что это не режим
секретности и не отзыв внешнего доступа. Внешний MCP настроек не подключаем.

## Контракт и чистая модель

`schema_version: 1` — формат настроек; `version` — ожидаемая версия записи
(1…2147483647). `hidden_modules` — уникальные известные ключи в каноническом
порядке, `group_order` — точная перестановка пяти ключей. Пустая
скрытая коллекция допустима. Не принимать неизвестные поля/ключи, идентификатор
владельца или флаг доступности. Некорректное сохранённое состояние не
сбрасывать к умолчанию: закрытый отказ и диагностика без сырых данных.

Предлагаемая команда (только DEV при будущей интеграции):

```json
{
  "action": "patch",
  "key": "12345678-1234-4234-8234-123456789abc",
  "version": 1,
  "changes": { "module_visibility": { "journal": false } }
}
```

`module_visibility` — частичный набор известных ключей и строгих boolean;
`group_order` — необязательная полная перестановка. По меньшей мере одна
изменяемая часть обязательна. Ключ UUID принимается только в каноническом нижнем регистре (верхний
регистр отклоняется), сортировка известных
ключей фиксирована; канонические байты `account_preferences.v1` для SHA-256
не зависят от порядка свойств. UUID ключа используется в receipt index,
не в отпечатке; ожидаемая версия и порядок групп входят в отпечаток.
Неизвестный или недоступный модуль нельзя изменять; недоступные уже
сохранённые настройки не сбрасываются. Успешная правка меняет только
preferences и версию; no-op возвращает ту же версию, но сервис всё равно
фиксирует receipt. Просроченная версия возвращает актуальные настройки
этого владельца, без применения ни одной части. Переполнение версии
закрывает запись, не обнуляет счётчик. Чистая модель не создаёт receipt:
owner, транзакции и replay проверяются persistence-сервисом; сеанс и CSRF
проверит будущий HTTP адаптер.

## Persistence 010 и следующий HTTP этап

Миграция 010 в этом частном кандидате добавлена поверх независимо
проверенной 009, не изменяя 001–009. Одна запись `account_preferences` с
`owner_id UUID PRIMARY KEY REFERENCES users(id)`, `schema_version`
фиксированного формата, `version INTEGER` с положительным пределом,
`hidden_modules TEXT[]`, `group_order TEXT[]`.
Сохраняется валидность в БД: отсутствие NULL-элементов, только
фиксированные ключи, точная перестановка порядка (кардинальность 5
и двустороннее включение фиксированного набора), скрытый список
каноничен и без повторов (CHECK с фиксированным каноническим выражением,
которое сверяется с контрактом). Не копировать или менять доменные таблицы;
единственная запись относится только к владельцу. Удаление настройки
не каскадирует в данные. Чистая установка и upgrade populated 009
дают для каждого существующего/нового владельца логические defaults;
строка создаётся только при принятой первой команде (включая no-op receipt),
read не делает запись.

DEV маршруты `GET /api/account-preferences` и
`POST /api/account-preferences`, без принимаемого owner из тела/URL.
GET возвращает валидированные настройки и отдельно серверный список
доступных модулей. POST использует существующие защищённую сессию,
Origin/CSRF, sid, ограничения тела и no-store; только DEV до отдельной
production-приёмки. Внутренние scoped SDK инструменты проверяются в изоляции; внешний issuer и token grants не подключены к ним.

Порядок транзакции (аналог существующих записей):
1. DEV HTTP адаптер проверяет сеанс и определяет owner только
   из серверного контекста; сервис проверяет активную учётную запись.
   Сериализовать операции настроек этого владельца отдельным owner advisory
   lock (включая read/search), затем для записи взять тот же owner+UUID
   advisory lock, что и операции задач, входящих, повторов и привычек.
   Это сериализует общий owner/key для использующих тот же lock модулей.
   У дневника пока другой legacy lock: при одновременном столкновении
   owner/key уникальное ограничение receipts откатит одну транзакцию,
   но единый чистый 409 требует отдельного согласованного унифицирования
   ingress lock. Проверить receipt (owner,key)
   **до проверки версии**: точный digest возвращает сохранённый результат,
   другой digest — 409.
2. Если receipt отсутствует, прочитать и строго проверить
   состояние под row lock либо использовать логические defaults без INSERT.
   Не принимать доступность модулей от клиента. Сравнить ожидаемую версию
   и применить чистую модель: stale/unavailable возвращаются до первой
   записи. При принятой команде создать отсутствующую строку атомарным
   INSERT ON CONFLICT DO NOTHING RETURNING, неожиданный конфликт откатывать.
3. При успешном изменении обновить только строку владельца с ожидаемой
   версией; при no-op оставить версию. Сохранить SHA-256 канонических байтов
   и точный результат в существующие receipts (owner,key) в **той же**
   транзакции. При ошибке целиком откатить. Точная повторная отправка
   возвращает старый receipt даже после других правок; UI повторно читает
   текущие настройки/возможности, не заменяет более свежую версию старой.
   Доступность может измениться при смене релиза без изменения
   preferences_version. Будущий UI обязан отдельно инвалидировать
   кэш возможностей и видимых проекций при смене capability revision/
   релиза и перепроверять серверный список. Текущий приватный сервис
   получает фиксированный доверенный список при создании экземпляра;
   динамический capability epoch и production-маршруты ещё не реализованы.
   Stale/invalid/unavailable ничего не записывают, ленивый INSERT не
   выполняется до принятого результата; неожиданная ошибка после записи
   целиком откатывает строку и receipt. При конфликте предложить
   применить конкретную правку к актуальным настройкам новым key, без
   тихой перезаписи чужой вкладки. Если same-key payload конфликтует,
   не возвращать чужой результат. Права выдавать только отдельной
   проверенной миграцией/процедурой, не расширять существующие runtime ACL
   в рамках этого контракта.

## UX будущей страницы

Кнопка «Настройки» доступна в боковом меню и «Ещё» независимо от выбора.
Две ясные секции:
- «Модули»: группа, компактный переключатель, пояснение «Скрывает из меню;
  записи и история сохраняются». Недоступные — без активного переключателя.
- «Нижнее меню»: доступные группы и порядок, первые три помечены быстрым
  доступом; оставшиеся в «Ещё». Скрытые/недоступные отмечены отдельно,
  сохраняют позицию; стрелки вверх/вниз доступны клавиатуре и экранному
  считывателю, не использовать нативные длинные select.

Применить/отмена к черновику правок; после серверного успеха обновить
навигацию, не менять визуально другие данные. Ошибка сохраняет введённый
черновик, точный retry использует тот же key. Состояния загрузки, offline,
конфликт версии, недоступная функция и повторная отправка должны быть
понятны. Запрашивать только после подтверждения учётной записи.
Локальный UI state привязан к активному sid; при выходе, истечении,
смене пользователя, переходе между вкладками очищать/перечитывать,
игнорировать запоздалый ответ предыдущей сессии. BroadcastChannel —
только сигнал перечитать; не передавать профиль или содержимое.
Не сохранять настройки разных владельцев в общей localStorage и не
использовать offline-кэш как источник прав/текущей доступности.

## Приёмка, которую ещё нужно провести

Pure тесты проверяют валидацию, default, projection, no-op/stale,
канонизацию, скрытие/возврат, недоступность и отсутствие мутаций.
Новые app-only синтетические persistence тесты: истинная populated
009→010 с 22 прежними таблицами и их полными fingerprints; owner/receipt,
конкурентные ключи, ошибочный INSERT/update+receipt rollback, ограничения
SQL, поиск без запроса скрытого источника, версия ответа для будущего
клиента, restart, отсутствие production доступа. После reparent на точный очищенный привычек base старые миграционные
тесты адаптированы к накопительной 010: старые fingerprints, assertions,
app-only fixtures сохранены, новая таблица проверяется пустой.
Полный регрессионный прогон и отдельная native приёмка обязательны. Для реального следующего среза
обязательны независимо:
- populated 009→010 сохраняет все прежние таблицы, ревизии, UUID, receipt и
  данные; повторная миграция, чистая БД, восстановление копии с настройками;
- A/B реальные синтетические учётки: A скрывает/меняет порядок; B не меняется;
  owner подмена, session/CSRF/Origin отказ, logout/смена аккаунта очищает,
  отсутствует production route/registration; внутренний SDK доступ проверяется отдельно;
- две вкладки/конкурентные разные ключи одной версии: один commit,
  один stale; точный same-key retry возвращает прежний результат, иной
  payload/операция с тем же key — 409; no-op receipt и rollback;
- запись задачи, серии, привычки, дневника; скрыть модуль, проверять
  Сегодня/Календарь/Хронологию/Поиск/ссылки/Входящие, ни одного нового
  факта, исходные данные и связи сохранены. Повторно включить, всё прежнее
  возвращается. Неприоритетные и невидимые модули не создают заглушек;
- desktop/mobile: три быстрых группы максимум, скрытые группы пропускаются,
  настройки всегда доступны, все модули скрыты — валидная пустая навигация,
  нет спрятанных кнопок создания, клавиатура и возврат назад, reload и
  restart с теми же настройками;
- нативный PostgreSQL и hosted gate согласно отдельному релизу, миграция
  прав, актуальная проверяемая резервная копия. Никаких реальных данных
  или VPS до отдельной приёмки.

## DEV adapter contract (not a production release)

Authenticated `GET /api/account-preferences` returns the complete
`{preferences,available_modules,navigation}` projection. Send the session
cookie and `x-session-id`. `POST /api/account-preferences` accepts the strict
patch contract above, including the body `key`, expected `version` and
`changes`; standard same-origin and CSRF checks apply. HTTP 200 returns the
stored changed/unchanged receipt, not a fresh navigation snapshot. Re-read GET
after success before applying navigation; an exact old replay may return an
older preference version. HTTP 409 with `status: "stale"` contains the current
preferences; `unavailable_module` / `version_exhausted` are typed conflicts,
while a reused key with different bytes returns an empty 409. Do not retry
a changed intent with the old key. 400 is invalid input, 401 missing/invalid
session, 403 forbidden. An unsupported production endpoint is absent; do not
treat authentication or server errors as feature unavailability.

The separate DEV `POST /api/account-preferences/search` accepts the existing
search input and returns `{preferences_version,page}`. Hidden/unavailable
sources are omitted without a domain search. It does not replace the legacy
search route or make presentation visibility access control. UI must discard
outdated results and separately project other views, links and navigation.

When explicitly registered in an isolated DEV test, the internal SDK adapter provides `preferences_get` under
`preferences:read` and `preferences_patch` under `preferences:write`.
Scopes are independent of domain scopes; current grant and token permission are
checked inside the same transaction, including receipt replay. Patch arguments
omit the fixed action field. Fixed errors distinguish invalid input, forbidden,
conflict, stale version and unavailable capability; re-read before retry.
MCP audits record status/version/key, never content. This slice does not connect the adapter to the launcher or change OAuth scopes,
production registration, grants or external MCP exposure. Domain operations and data
are unaffected by display preferences.

## DEV web settings client (capability-gated)

The frontend implements account settings with explicit save/cancel, hidden
module projection, group ordering, version conflicts and exact-key retry.
It only probes the DEV settings endpoints when the authenticated account
response advertises the exact boolean `accountPreferences: true`. Missing
or false capability preserves legacy navigation and legacy search without
probing preferences. An advertised capability followed by HTTP 404 or another
non-success response fails closed; it does not switch back to legacy or
reveal previously hidden modules. Authentication failure ends the session.

This UI-only slice does not implement or enable the separate trusted server
capability, change production routes, authorization or scopes, or enable
external MCP. By itself, this branch does not expose a working settings page
against an unmodified server. The generic synthetic frontend fixture exercises
the capability contract without requiring a deployed server. Real end-to-end
DEV acceptance requires the corresponding reviewed server capability and DEV
adapter. Production activation and protected deployment are separate gates.

## Integrated DEV frontend capability contract

The cumulative frontend includes task schedules, the optional habits UI,
and account preferences. The habits build mode alone does not grant
access or activate the feature. Both an authenticated positive settings
capability and an explicit available/visible habits registry entry are
required. Normal builds do not offer habit controls, even if a server
advertises habits. Missing/false capability retains legacy navigation and
does not request habits; a contradictory settings response fails closed.

Hiding tasks clears the task/series projection and pending UI requests.
Hiding habits unmounts and cancels its pending UI requests. Stored facts,
history, schedules and permission scopes are not changed. Habits never
contribute calendar dots. Synthetic mock tests cover both build modes.
Independent real DEV integration acceptance requires the corresponding
trusted server capability and is not included in this frontend-only
slice. This branch neither activates a standalone settings/habits feature
nor changes production, OAuth, or external MCP.

Concurrent client CSRF token requests are coordinated within the current
authenticated session and invalidated on a session change. Individual
request cancellation does not invalidate another active request. No token
is persisted or sent between tabs; existing server cookie, Origin and
CSRF validation remain unchanged. The pure client tests cover coalescing
and stale-session cancellation.
