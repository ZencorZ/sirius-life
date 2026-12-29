import { chromium } from "playwright";
import assert from "node:assert/strict";
import { start } from "../api/start";
const { app, url } = await start(0);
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
      await p.goto(url);
      await click("Задача");
      await fits();
      await p.getByLabel("Название").fill("Sample");
      await click("Сохранить");
      await p.getByText("Sample").waitFor();
      await p.reload();
      await p.getByText("Sample").waitFor();
      await click("Календарь");
      await fits();
      await p.getByText("Sample").click();
      await p.getByLabel("В календаре").uncheck();
      await p.getByLabel("Дата", { exact: true }).fill("2035-02-01");
      await click("Сохранить");
      await p.getByText("Нет данных").waitFor();
      await click("Планы");
      await click("Выполнить");
      await click("Хронология");
      await p.getByText("Sample").waitFor();
      await fits();
      await click("Вернуть в планы");
      await p.getByText("Нет данных").waitFor();
      await click("Планы");
      await p.getByText("Sample").click();
      p.once("dialog", (d) => d.accept());
      await click("Удалить");
      await p.getByText("Нет данных").waitFor();
      await p.close();
      console.log(width, "OK");
    }
  } finally {
    await browser.close();
  }
} finally {
  await app.close();
}
