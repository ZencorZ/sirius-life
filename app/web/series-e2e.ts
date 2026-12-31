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
      p.setDefaultTimeout(15000);
      const section = p.locator(".series"),
        row = section.locator("article").first();
      const button = (name: string) =>
        section.getByRole("button", { name, exact: true }).first();
      const input = (name: string) => p.getByLabel(name, { exact: true });
      await click("Задача");
      await input("Название").fill("Series A");
      await click("Каждый день");
      const today = await input("Дата начала").inputValue();
      const inDays = (n: number) =>
        new Date(Date.parse(today + "T00:00Z") + n * 86400000)
          .toISOString()
          .slice(0, 10);
      assert.equal(await p.locator(".scPreview time").count(), 3);
      await fits();
      await p.route("**/api/recurring-tasks", async (r) => {
        if (r.request().postDataJSON().action === "create_series") {
          await r.fetch();
          await r.abort();
          await p.unroute("**/api/recurring-tasks");
        } else await r.continue();
      });
      await click("Сохранить");
      await p
        .getByText(/Нет связи/)
        .first()
        .waitFor();
      assert.equal(await input("Название").inputValue(), "Series A");
      await click("Сохранить");
      await row.getByText("Series A").waitFor();
      assert.equal(await section.locator("article").count(), 1);
      await click("Выполнить повтор");
      await row.locator("s").waitFor();
      await click("Отменить выполнение");
      await row.locator("s").waitFor({ state: "hidden" });
      await click("Календарь");
      await row.getByText("Series A").waitFor();
      await row.locator(".task").click();
      await click("Изменить серию с этой даты");
      await input("Название серии").fill("Series B");
      await input("Дата начала").fill(inDays(1));
      await input("В календаре").uncheck();
      await fits();
      await click("Изменить с этой даты");
      await section.locator("form").waitFor({ state: "hidden" });
      await p.locator(".grid .primary").waitFor();
      await input("Дата календаря").fill(inDays(1));
      await section.getByText("На выбранный период повторов нет").waitFor();
      await click("Планы");
      const month = input("Месяц");
      await month.fill(inDays(1).slice(0, 7));
      await row.locator(".task").waitFor();
      const b = section
        .locator("article")
        .filter({ hasText: "Series B" })
        .first();
      await b.locator(".task").click();
      await input("Перенести на").fill(today);
      await click("Перенести");
      await section.locator("form").waitFor({ state: "hidden" });
      await click("Сегодня");
      const moved = section.locator("article").filter({ hasText: "Series B" });
      await moved.locator(".task").click();
      await click("Пропустить этот раз");
      await moved.waitFor({ state: "hidden" });
      await click("Планы");
      await section.locator("summary").filter({ hasText: "Все серии" }).click();
      await section.getByRole("button", { name: /Series B · с/ }).click();
      await click("По неделям");
      await p
        .locator(".scDays button")
        .nth((new Date(inDays(1) + "T12:00Z").getUTCDay() + 6) % 7)
        .click();
      await click("Изменить с этой даты");
      await section.locator("form").waitFor({ state: "hidden" });
      await p.reload();
      await click("Планы");
      await section.locator("summary").filter({ hasText: "Все серии" }).click();
      await section.getByRole("button", { name: /Series B · с/ }).click();
      await section
        .locator("summary")
        .filter({ hasText: "Особые даты" })
        .click();
      await input("Дата экземпляра").fill(inDays(2));
      await click("Проверить дату");
      await click("Добавить дату");
      await section.locator("form").waitFor({ state: "hidden" });
      await month.fill(inDays(2).slice(0, 7));
      await section.getByText(/дополнительно/).waitFor();
      await fits();
      await click("Сегодня");
      await click("Задача");
      await input("Название").fill("February");
      const monthly = p.getByRole("button", {
        name: "По месяцам",
        exact: true,
      });
      await monthly.focus();
      await p.keyboard.press("Space");
      await input("Дата начала").fill("2032-01-31");
      await click("31");
      await click("После N повторений");
      await p.locator(".schedule input:not([type=date])").fill("25");
      assert.deepEqual(await p.locator(".scPreview time").allTextContents(), [
        "31.01.2032",
        "29.02.2032",
        "31.03.2032",
      ]);
      await fits();
      await click("Сохранить");
      await p.locator(".schedule").waitFor({ state: "hidden" });
      await click("Планы");
      await month.fill("2032-02");
      await section
        .locator("article")
        .filter({ hasText: "February" })
        .filter({ hasText: "29.02.2032" })
        .waitFor();
      await fits();
      await p.close();
      console.log(width, "Series OK");
    }
  } finally {
    await browser.close();
  }
} finally {
  await app.close();
  await pg?.drop();
}
