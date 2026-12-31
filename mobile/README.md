# Sirius Life · локальный предпросмотр Android

Подготовительный этап [#10](https://github.com/ZencorZ/sirius-life/issues/10). Задача остаётся открытой. Приложение использует временный идентификатор dev.siriuslife.preview. Этот идентификатор и стандартные версии шаблона не предназначены для выпуска или проверки обновления v0.5.

## Воспроизведение из корня

Node.js 22+ (проверено на 24.24.0), npm, отдельный lockfile Capacitor 8.7.2. На Windows с подготовленным Node в PATH используйте npm.cmd.

```sh
cd app
npm ci
npm run build
cd ../mobile
npm ci --ignore-scripts
npm run sync
npm run check
npm run smoke
npm run doctor
```

Команда sync берёт JS и CSS из app/web/dist. В отдельном HTML есть явный head для инъекции моста Capacitor. Скрипт создаёт проект через cap add android при первом запуске, копирует AndroidManifest.xml и MainActivity.java из mobile и выполняет cap sync android. Каталоги www и android генерируются локально. Меняйте исходники в mobile, поскольку sync заменяет сгенерированные манифест и Activity. После изменения веб-клиента повторите build и sync. Проверка check сверяет ресурсы, настройки, отсутствие дополнительных плагинов и исходники. Smoke требует Edge и Playwright из app. Он перехватывает запросы браузера, обслуживает только локальные Android assets и проверяет блокировку ввода, запросов и отсутствие cookies на 360, 390 и 1440.

## Нативная проверка после подготовки среды

Нужны JDK 21 (JAVA_HOME или PATH), ANDROID_HOME либо ANDROID_SDK_ROOT, SDK Platform 36, Build Tools 35.0.0 и для устройства Platform Tools. Шаблон задаёт minSdk 24, target и compile 36, Android Gradle Plugin 8.13.0 и Gradle 8.14.3. Для IDE используйте Android Studio Otter 2025.2.1 или новее. Doctor проверяет javac и основные файлы SDK. Он не устанавливает ПО и не принимает лицензии.

После успешного doctor команда `npm run build:debug` выполняет sync и assembleDebug через Gradle Wrapper. Gradle может загрузить дистрибутив и зависимости. Ожидаемый путь — android/app/build/outputs/apk/debug/app-debug.apk. Подпись для выпуска не настроена. Для ручной проверки откройте сгенерированный проект через `npx --no-install cap open android`. Проверьте итоговый merged manifest, отсутствие INTERNET, холодный старт, возврат из фона, системную кнопку «Назад», отсутствие внешних переходов и предупреждение об отключённом сервере. Отдельно проверьте на устройстве клавиатуру с интерактивным синтетическим профилем в следующем этапе.

## Границы

Локальный origin https://localhost обслуживает комплект ресурсов. Внешнего server.url нет. Для предпросмотра отключены сетевое разрешение, cleartext, mixed content, cookies, отладка WebView и обработка внешних переходов. CSP запрещает соединения и отправку форм. Интерфейс входа инертен. Из-за блокировки проверки сеанса ожидаемо сообщение веб-клиента о недоступности сеанса. Данные вводить нельзя.

Подключение HTTPS и проверка сессий требуют отдельного изменения по [архитектуре](../docs/ARCHITECTURE.md). Проверить реальный origin, Secure/HttpOnly/SameSite, CSRF, истечение и отзыв, перезапуск, выход и смену профиля. Не обходить ограничения через универсальный CORS, хранение токенов в JS или отключение проверки TLS. Критерии подписанного APK и обновления описаны в [workflow](../docs/WORKFLOW.md).

Официальные руководства — [Android](https://capacitorjs.com/docs/android), [workflow](https://capacitorjs.com/docs/basics/workflow), [версии для Capacitor 8](https://capacitorjs.com/docs/updating/8-0).
