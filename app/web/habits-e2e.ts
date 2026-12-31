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
      const hb = p.locator(".hb");
      const card = hb.locator(".hbCard").filter({ hasText: "Чтение" });
      const box = card.getByRole("checkbox");
      const button = (name: string) =>
        hb.getByRole("button", { name, exact: true });
      const act = async (name: string) => {
        await button(name).click();
        await hb.locator("button.primary:enabled").waitFor();
      };
      const streak = async (n: number) =>
        card.getByText("Серия " + n, { exact: true }).waitFor();
      const day = hb.getByLabel("День истории");
      await button("Привычка").click();
      await hb.getByLabel("Название привычки").fill("Чтение");
      const startInput = hb.getByLabel("Дата начала");
      const today = await startInput.inputValue();
      const offset = (n: number) =>
        new Date(Date.parse(today + "T12:00Z") + n * 86400000)
          .toISOString()
          .slice(0, 10);
      await startInput.fill(offset(-2));
      assert.equal(await hb.locator("time").count(), 3);
      await fits();
      await button("Создать привычку").click();
      await streak(0);
      assert.equal(await box.isChecked(), false);
      await fits();
      await hb.screenshot({ path: ".tools/habits-" + width + ".png" });
      await act("История привычек");
      await day.fill(offset(-2));
      await card.getByText(/· Пропуск/).waitFor();
      await box.click();
      await card.getByText(/· Выполнено/).waitFor();
      await streak(0);
      await day.fill(offset(-1));
      await act("Сделать выходным");
      await streak(1);
      await act("Вернуть в план");
      await streak(0);
      await act("Сделать выходным");
      await streak(1);
      await act("Текущая неделя");
      await card.getByText(/· Сегодня/).waitFor();
      await fits();
      await act("К сегодня");
      await streak(1);
      let writes: string[] = [];
      await p.route("**/api/habits", async (r) => {
        const op = r.request().postDataJSON();
        if (op.action === "mark_day") {
          writes.push(op.key);
          if (writes.length === 1) {
            await r.fetch();
            await r.abort();
            return;
          }
        }
        await r.continue();
      });
      await p.context().setOffline(true);
      await box.click();
      await button("Повторить запрос").waitFor();
      assert.equal(await box.isChecked(), false);
      await p.context().setOffline(false);
      await button("Повторить запрос").focus();
      await p.keyboard.press("Space");
      await button("Повторить запрос").click();
      await button("Повторить запрос").waitFor({ state: "hidden" });
      await streak(2);
      assert.equal(writes.length, 2);
      assert.equal(writes[0], writes[1]);
      await p.unroute("**/api/habits");
      await box.click();
      await streak(1);
      if (width === 360) {
        const other = await browser.newPage({
          timezoneId: "Pacific/Pago_Pago",
        });
        await enter(other);
        const remote = other.locator(".hb").getByRole("checkbox");
        await remote.waitFor();
        assert.equal(
          await remote.getAttribute("aria-label"),
          await box.getAttribute("aria-label"),
        );
        await remote.click();
        await other.getByText("Серия 2", { exact: true }).waitFor();
        await box.click();
        await hb.getByText(/Данные изменились/).waitFor();
        await streak(2);
        await other.close();
        await box.click();
        await streak(1);
      }
      await act("История привычек");
      await act("Пауза");
      await card.getByText(/На паузе/).waitFor();
      await act("К сегодня");
      await hb.locator(".hbOther summary").click();
      await hb.locator(".hbOther").getByText("На паузе").waitFor();
      assert.equal(await card.count(), 0);
      await act("История привычек");
      await act("Возобновить");
      await card.getByText(/Активна/).waitFor();
      await act("В архив");
      await card.getByText(/В архиве/).waitFor();
      await act("Возобновить");
      await card.getByText(/Активна/).waitFor();
      await button("Привычка").click();
      await hb.getByLabel("Название привычки").fill("Бег");
      await button("По неделям").click();
      assert.ok(await button("Создать привычку").isDisabled());
      await hb
        .locator(".scDays button")
        .nth((new Date(today + "T12:00Z").getUTCDay() + 6) % 7)
        .click();
      await button("До даты").click();
      await hb.locator(".schedule input[type=date]").last().fill(offset(28));
      await button("Создать привычку").click();
      const run = hb.locator(".hbCard").filter({ hasText: "Бег" });
      await run.waitFor();
      await day.fill(offset(1));
      await run.getByRole("button", { name: "Добавить день" }).click();
      await run.getByText(/дополнительно/).waitFor();
      assert.equal(await run.getByRole("checkbox").count(), 0);
      await button("Привычка").click();
      await hb.getByLabel("Название привычки").fill("Бассейн");
      await button("По месяцам").click();
      await startInput.fill("2032-01-31");
      await button("31").click();
      await button("После N повторений").click();
      await hb.locator(".schedule input:not([type=date])").fill("25");
      assert.deepEqual(await hb.locator("time").allTextContents(), [
        "31.01.2032",
        "29.02.2032",
        "31.03.2032",
      ]);
      await fits();
      await button("Создать привычку").click();
      await hb.getByText("Бассейн", { exact: true }).waitFor();
      await day.fill("2032-02-29");
      await hb
        .locator(".hbCard")
        .filter({ hasText: "Бассейн" })
        .getByText("29.02.2032 · В плане")
        .waitFor();
      await click("Календарь");
      await p.getByLabel("Дата календаря").fill("2032-02-29");
      assert.equal(await hb.count(), 0);
      assert.equal(await p.getByText("Бассейн", { exact: true }).count(), 0);
      await click("Сегодня");
      await streak(1);
      await hb.locator(".hbOther summary").click();
      await hb.locator(".hbOther").getByText("Бассейн").waitFor();
      assert.equal(
        await hb.locator(".hbOther").getByRole("checkbox").count(),
        0,
      );
      await act("История привычек");
      await run.getByRole("button", { name: "Изменить привычку" }).click();
      const effective = hb.getByLabel("Действует с");
      await effective.fill(offset(-1));
      assert.ok(await button("Сохранить изменения").isDisabled());
      await effective.fill(offset(3));
      await hb.getByLabel("Название привычки").fill("Прогулка");
      await button("Каждый день").click();
      await button("Без окончания").click();
      await fits();
      await button("Сохранить изменения").click();
      const walk = hb.locator(".hbCard").filter({ hasText: "Прогулка" });
      await walk.getByText("Бег", { exact: true }).waitFor();
      await day.fill(offset(3));
      await walk.getByText(/· В плане/).waitFor();
      assert.equal(await walk.getByRole("checkbox").count(), 0);
      await day.fill(offset(1));
      await walk.getByText(/дополнительно/).waitFor();
      await act("К сегодня");
      await run.waitFor();
      await streak(1);
      if (width === 360) {
        // Hold an actual background read while a user writes. Observe the fetch signal.
        await p.evaluate(() => {
          const orig = window.fetch.bind(window);
          window.fetch = async (input, init) => {
            if (
              String(input) === "/api/habits" &&
              JSON.parse(String(init?.body)).action === "list_owner_history"
            ) {
              const response = await orig(input, init);
              window.fetch = orig;
              document.body.dataset.reader = "started";
              await new Promise<void>((resolve) =>
                init?.signal?.addEventListener(
                  "abort",
                  () => {
                    document.body.dataset.reader = "aborted";
                    resolve();
                  },
                  { once: true },
                ),
              );
              return response;
            }
            return orig(input, init);
          };
          window.dispatchEvent(new Event("focus"));
        });
        await p.locator("body[data-reader=started]").waitFor();
        await box.click();
        await p.locator("body[data-reader=aborted]").waitFor();
        await streak(2);
        await box.click();
        await streak(1);
      }
      if (width === 1440) {
        const req = p.waitForRequest(
          (r) =>
            r.url().endsWith("/api/habits") &&
            r.postDataJSON().action === "list_owner_history",
        );
        await p.evaluate(() => window.dispatchEvent(new Event("focus")));
        const headers = (await req).headers();
        for (let i = 0; i < 18; i++) {
          const res = await p.request.post(url + "/api/habits", {
            headers: {
              "x-session-id": headers["x-session-id"],
              "x-csrf-token": headers["x-csrf-token"],
              origin: url,
            },
            data: {
              action: "create_habit",
              key: crypto.randomUUID(),
              title: "Page " + i,
              time_zone: "UTC",
              rule: {
                frequency: "daily",
                start_day: offset(-2),
                end: { type: "never" },
              },
            },
          });
          assert.ok(res.ok(), String(res.status()));
        }
        await p.reload();
        await button("Далее").waitFor();
        assert.equal(await hb.locator(".hbCard,.hbOther div").count(), 20);
        await act("Далее");
        assert.equal(await hb.locator(".hbCard,.hbOther div").count(), 1);
        await act("Назад");
        assert.equal(await hb.locator(".hbCard,.hbOther div").count(), 20);
      }
      if (width === 360) {
        await click("Выйти");
        await p.getByLabel("Логин").waitFor();
        login = "isolated_b";
        await enter(p, true);
        await hb.getByText("Нет активных привычек").waitFor();
        assert.equal(await card.count(), 0);
      }
      await p.close();
      console.log(width, "Habits OK");
    }
  } finally {
    await browser.close();
  }
} finally {
  await app.close();
  await pg?.drop();
}
