import { secret } from "../api/tokens";
import { invites } from "../api/accounts";
import { embedded } from "../api/database";
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { start } from "../api/start";
import { fixture } from "../api/fixture";
const pg = process.argv.includes("--postgres") ? await fixture() : undefined;
const path = ".tools/test-" + crypto.randomUUID();
const codes = await invites(pg?.open() ?? embedded(path), [
  "isolated_b",
  "test_360",
  "test_390",
  "test_1440",
]);
const { app, url } = await start(0, pg?.open() ?? path);
try {
  const browser = await chromium.launch({ channel: "msedge" });
  try {
    for (const width of [1440, 390, 360]) {
      const p = await browser.newPage({ viewport: { width, height: 820 } });
      p.setDefaultTimeout(5000);
      const click = (name: string) =>
        p.getByRole("button", { name, exact: true }).click();
      const fits = async () =>
        assert.ok(
          await p.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
      let login = "test_" + width;
      const password = secret();
      async function enter(page: typeof p, register = false) {
        await page.goto(url);
        if (register) {
          await page.getByText("По приглашению").click();
          await page.getByLabel("Код приглашения").fill(codes.pop()!);
        }
        await page.getByLabel("Логин").fill(login);
        await page.getByLabel("Пароль", { exact: true }).fill(password);
        await page
          .getByRole("button", {
            name: register ? "Создать аккаунт" : "Войти",
            exact: true,
          })
          .click();
        await page.getByText(login + " · Сеансы").waitFor();
      }
      await enter(p, true);
      await click("Задача");
      await fits();
      await p.getByLabel("Название").fill("Sample");
      await click("Сохранить");
      await p.getByText("Sample").waitFor();
      await p.reload();
      await p.getByText("Sample").waitFor();
      if (width === 360) {
        await click("Выйти");
        await p.getByLabel("Логин").waitFor();
        assert.equal(await p.getByText("Sample").count(), 0);
        login = "isolated_b";
        await enter(p, true);
        await p
          .locator("main > section")
          .filter({ hasText: "Нет данных" })
          .waitFor();
        await click("Задача");
        await p.getByLabel("Название").fill("Only B");
        await click("Сохранить");
        await p.getByText("Only B").waitFor();
        await click("Выйти");
        await p.getByLabel("Логин").waitFor();
        login = "test_" + width;
        await enter(p);
        await p.getByText("Sample").waitFor();
        assert.equal(await p.getByText("Only B").count(), 0);
        const other = await browser.newPage();
        other.setDefaultTimeout(5000);
        await enter(other);
        const input = p.getByLabel("Название");
        const refresh = async () => {
          await click("Обновить список");
          await p
            .locator("button:enabled")
            .filter({ hasText: "Обновить список" })
            .waitFor();
          assert.equal(await input.inputValue(), "Draft");
        };
        await p.getByText("Sample").click();
        await input.fill("Draft");
        await other.getByText("Sample").click();
        await other.getByLabel("Название").fill("Remote");
        await other.getByLabel("В календаре").uncheck();
        await other.getByRole("button", { name: "Сохранить" }).click();
        await other.getByText("Remote").waitFor();
        await click("Сохранить");
        await p
          .getByRole("alert")
          .getByText(/Remote/)
          .waitFor();
        await refresh();
        await fits();
        await click("Применить мои изменения");
        await p.getByText("Draft").waitFor();
        await other.reload();
        await other.getByText("Draft").click();
        assert.equal(await other.getByLabel("В календаре").isChecked(), false);
        await p.getByText("Draft").click();
        await input.fill("Draft 2");
        await other.getByLabel("Название").fill("Sample");
        await other.getByLabel("В календаре").check();
        await other.getByRole("button", { name: "Сохранить" }).click();
        await other.getByText("Sample").waitFor();
        await click("Сохранить");
        await click("Принять сохранённую версию");
        await p.getByText("Sample").waitFor();

        await click("Задача");
        await input.fill("Temporary");
        await click("Сохранить");
        await p.getByText("Temporary").click();
        await input.fill("Draft");
        await other.reload();
        await other.getByText("Temporary").click();
        other.once("dialog", (d) => d.accept());
        await other.getByRole("button", { name: "Удалить" }).click();
        await other.getByLabel("Название").waitFor({ state: "hidden" });
        await other.getByText("Sample").waitFor();
        await click("Сохранить");
        await p.getByText(/Задача удалена/).waitFor();
        await refresh();
        assert.equal(
          await p
            .getByRole("button", { name: "Применить мои изменения" })
            .count(),
          0,
        );
        await click("Закрыть черновик");
        await p.reload();
        await p.getByText("Sample").waitFor();
        assert.equal(await p.locator("article").count(), 1);
        await other.close();
      }
      await click("Календарь");
      await fits();
      await p.getByText("Sample").click();
      await p.getByLabel("В календаре").uncheck();
      await p.getByLabel("Дата", { exact: true }).fill("2035-02-01");
      await click("Сохранить");
      await p
        .locator("main > section")
        .filter({ hasText: "Нет данных" })
        .waitFor();
      await click("Планы");
      await click("Выполнить");
      await click("Хронология");
      await p.getByText("Sample").waitFor();
      await fits();
      await click("Вернуть в планы");
      await p
        .locator("main > section")
        .filter({ hasText: "Нет данных" })
        .waitFor();
      await click("Планы");
      await p.getByText("Sample").click();
      p.once("dialog", (d) => d.accept());
      await click("Удалить");
      await p
        .locator("main > section")
        .filter({ hasText: "Нет данных" })
        .waitFor();

      await click("Сегодня");
      if (width === 360) {
        await p.locator(".dayMark summary").click();
        await p.getByLabel("Общая отметка дня").selectOption("2");
        await p
          .locator(".dayMark summary")
          .filter({ hasText: "Ровно" })
          .waitFor();
      }
      await click("Запись");
      const body = p.getByLabel("Текст записи");
      await body.fill("Заметка " + width);
      await p.getByLabel("Настроение дня").selectOption("3");
      await fits();
      await click("Сохранить запись");
      await p.getByText("Заметка " + width).waitFor();
      await click("Запись");
      await body.fill("Вторая запись");
      await p.getByLabel("Настроение дня").selectOption("4");
      await click("Сохранить запись");
      const notes = p.locator(".diary .note");
      const first = notes.filter({ hasText: "Заметка " + width }),
        second = notes.filter({ hasText: "Вторая запись" });
      await second.waitFor();
      assert.equal(await notes.count(), 2);
      await first.focus();
      await p.keyboard.press("Enter");
      await body.waitFor();
      assert.equal(await p.locator('.note[aria-current="true"]').count(), 1);
      assert.equal(await first.getAttribute("aria-current"), "true");
      const style = (note: typeof first) =>
        note.evaluate((el) => {
          const s = getComputedStyle(el);
          return [s.backgroundColor, s.boxShadow, s.color];
        });
      const active = await style(first),
        idle = await style(second);
      assert.notEqual(active[0], idle[0]);
      assert.notEqual(active[1], idle[1]);
      assert.equal(active[2], idle[2]);
      await body.fill("Черновик");
      p.once("dialog", (d) => d.dismiss());
      await second.click();
      assert.equal(await body.inputValue(), "Черновик");
      await body.fill("Заметка " + width);
      await second.focus();
      await p.keyboard.press("Space");
      await p
        .locator('.note[aria-current="true"]')
        .filter({ hasText: "Вторая запись" })
        .waitFor();
      assert.equal(await first.getAttribute("aria-current"), null);
      await fits();
      for (const remaining of [1, 0]) {
        if (!remaining) await first.click();
        p.once("dialog", (d) => d.accept());
        await click("Удалить запись");
        await (remaining ? second : first).waitFor({ state: "detached" });
        await p
          .locator(".dayMark summary")
          .filter({ hasText: remaining ? "Отлично" : "Нет данных" })
          .waitFor();
        assert.equal(await notes.count(), remaining);
      }
      await p.reload();
      await p
        .locator(".dayMark summary")
        .filter({ hasText: "Нет данных" })
        .waitFor();
      await click("Запись");
      await body.fill("Заметка " + width);
      await p.getByLabel("Настроение дня").selectOption("3");
      await click("Сохранить запись");
      await first.waitFor();
      await click("Хронология");
      await p.getByText("Заметка " + width).click();
      assert.equal(await p.getByLabel("Время записи").inputValue(), "");
      await p.getByLabel("Дата записи").fill("2031-12-24");
      await p.getByLabel("Заголовок").fill("Проверка");
      await click("Сохранить запись");
      await p.getByText("24.12.2031", { exact: false }).first().waitFor();
      await click("Дневник");
      await fits();
      await p.getByLabel("Поиск по дневнику").fill("пров");
      await p.getByLabel("Фильтр по дате").fill("2031-12-24");
      await p.getByLabel("Фильтр настроения").selectOption("null");
      await p.getByText("Проверка").click();
      await fits();
      p.once("dialog", (d) => d.accept());
      await click("Удалить запись");
      await p.getByText("Записей нет").waitFor();
      await click("Сегодня");
      const quick = p.getByLabel("Текст во входящие"),
        long = "Длинный текст ".repeat(16).trim() + width;
      await quick.fill(long);
      await click("Во входящие");
      await p
        .getByText("Сохранено во входящих", { exact: false })
        .first()
        .waitFor();
      const find = async (query: string) => {
        await p.getByLabel("Глобальный поиск").fill(query);
        await click("Найти");
        await p.locator(".hit").first().waitFor();
        await fits();
        await p.locator(".hit").click();
      };
      await p.getByLabel("Глобальный поиск").fill("Ничегоненайдено123");
      await click("Найти");
      await p.getByText(/Совпадений нет/).waitFor();
      await find("ДЛИННЫЙ");
      assert.equal(await p.getByLabel("Текст входящего").inputValue(), long);
      await click("Отмена");
      await click("В архив");
      await click("Архив");
      await click("Вернуть");
      await click("К списку");
      await click("В задачу");
      const titleInput = p.getByLabel("Название задачи", { exact: true });
      assert.equal(await titleInput.inputValue(), "");
      await titleInput.fill("Разобрано");
      await p.getByLabel("Дата распределения").fill("2031-12-24");
      await fits();
      await click("Перенести");
      await p.getByText("Всё разобрано").waitFor();
      await find("длинный");
      assert.equal(await p.locator(".taskDetails").textContent(), long);
      await click("Отмена");
      await click("Входящие");
      await quick.fill("Из входящих");
      await click("Во входящие");
      await click("В дневник");
      await p.getByLabel("Дата распределения").fill("2031-12-24");
      await fits();
      await click("Перенести");
      await p.getByText("Всё разобрано").waitFor();
      await find("из ВХОДЯЩИХ");
      assert.equal(await p.getByLabel("Время записи").inputValue(), "");
      await click("Выйти");
      await p.getByLabel("Логин").waitFor();
      assert.equal(await p.locator("article").count(), 0);
      await p.close();
      console.log(width, "OK");
    }
  } finally {
    await browser.close();
  }
} finally {
  await app.close();
  await pg?.drop();
}
