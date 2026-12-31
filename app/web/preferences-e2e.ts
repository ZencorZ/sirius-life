// Synthetic browser fixture; HTTPS origin is reserved and every request intercepted.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium, type Page, type Route } from "playwright";
import {
  applyPreferencesPatch,
  defaultAccountPreferences,
  preferencesNavigation,
  type AccountPreferences,
  type PreferenceModule,
  type PreferencesPatch,
} from "../contracts/account-preferences";
const ready: PreferenceModule[] = ["tasks", "journal"],
  origin = "https://life.example.test";
const day = new Date().toISOString().slice(0, 10),
  taskTitle = "Synthetic retained task",
  journalTitle = "Synthetic retained journal";
const id = "00000000-0000-4000-8000-000000000001";
const browser = await chromium.launch(
  process.argv.includes("--edge") ? { channel: "msedge" } : {},
);
const json = (route: Route, data: unknown, status = 200) =>
  route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(data),
  });
function account() {
  return {
    preferences: defaultAccountPreferences(),
    receipts: new Map<string, { request: string; result: unknown }>(),
    posts: [] as PreferencesPatch[],
    reads: [] as string[],
    writes: 0,
    capability: true as boolean | undefined,
    unavailable: false,
    missing: false,
    preferencesReads: 0,
    ambiguous: false,
    conflict: false,
  };
}
type Account = ReturnType<typeof account>;
async function fixture(page: Page, a: Account) {
  page.setDefaultTimeout(15000);
  await page.route("**/*", async (route) => {
    const u = new URL(route.request().url()),
      path = u.pathname,
      method = route.request().method();
    if (u.origin !== origin) return route.abort();
    if (path === "/api/auth/me")
      return json(route, {
        login: "synthetic",
        sid: "synthetic-sid",
        showAccess: false,
        ...(a.capability !== undefined
          ? { accountPreferences: a.capability }
          : {}),
      });
    if (path === "/api/auth/csrf")
      return json(route, { token: "synthetic-csrf" });
    if (path === "/api/account-preferences") {
      if (method === "GET") a.preferencesReads++;
      if (a.missing) return json(route, {}, 404);
      if (a.unavailable) return json(route, {}, 503);
      if (method === "GET")
        return json(route, {
          preferences: a.preferences,
          available_modules: ready,
          navigation: preferencesNavigation(a.preferences, ready),
        });
      const input = route.request().postDataJSON() as PreferencesPatch;
      a.posts.push(input);
      assert.equal(route.request().headers()["x-session-id"], "synthetic-sid");
      assert.equal(route.request().headers()["x-csrf-token"], "synthetic-csrf");
      const body = JSON.stringify(input),
        receipt = a.receipts.get(input.key);
      if (receipt) {
        assert.equal(body, receipt.request);
        return json(route, receipt.result);
      }
      if (a.conflict) {
        a.conflict = false;
        a.preferences = {
          ...a.preferences,
          version: a.preferences.version + 1,
          hidden_modules: ["journal"],
        };
      }
      const result = applyPreferencesPatch(a.preferences, input, ready);
      if (result.status !== "changed" && result.status !== "unchanged")
        return json(route, result, 409);
      a.preferences = result.preferences;
      a.receipts.set(input.key, { request: body, result });
      if (a.ambiguous) {
        a.ambiguous = false;
        return route.abort("connectionreset");
      }
      return json(route, result);
    }
    if (path === "/api/account-preferences/search" || path === "/api/search") {
      const input = route.request().postDataJSON();
      a.reads.push(path + ":" + input.section);
      const p = { items: [], more: false };
      return json(
        route,
        path === "/api/search"
          ? p
          : { preferences_version: a.preferences.version, page: p },
      );
    }
    if (path.startsWith("/api/")) {
      a.reads.push(path);
      if (method !== "GET") a.writes++;
      if (path === "/api/tasks")
        return json(route, [
          {
            id,
            version: 1,
            title: taskTitle,
            day,
            show_on_calendar: true,
            completed_at: null,
            details: null,
          },
        ]);
      if (path === "/api/journal")
        return json(route, {
          entries: [
            {
              id,
              version: 1,
              title: journalTitle,
              text: "Synthetic note",
              day,
              time: null,
              mood: null,
              moodVersion: 0,
            },
          ],
          marks: [],
        });
      if (path === "/api/inbox")
        return json(route, [
          {
            id,
            version: 1,
            text: "Synthetic inbox note",
            created_at: day + "T08:00:00Z",
            archived: false,
          },
        ]);
      return json(route, {}, 404);
    }
    const rel = path === "/" ? "/index.html" : path;
    if (!/^\/(index\.html|assets\/[a-zA-Z0-9._-]+)$/.test(rel))
      return route.abort();
    const bytes = await readFile(new URL("dist" + rel, import.meta.url));
    return route.fulfill({
      status: 200,
      body: bytes,
      contentType: rel.endsWith(".js")
        ? "text/javascript"
        : rel.endsWith(".css")
          ? "text/css"
          : "text/html",
    });
  });
  await page.goto(origin);
  await page.getByRole("heading", { name: "Сегодня", exact: true }).waitFor();
}
async function navigate(page: Page, name: string) {
  const direct = page.locator("nav").getByRole("button", { name, exact: true });
  if (await direct.isVisible()) await direct.click();
  else {
    await page.getByRole("button", { name: "Ещё", exact: true }).click();
    await page
      .getByRole("navigation", { name: "Ещё разделы" })
      .getByRole("button", { name, exact: true })
      .click();
  }
  await page.getByRole("heading", { name, exact: true, level: 1 }).waitFor();
}
const tasks = (page: Page) =>
  page.getByRole("switch", { name: "Показывать раздел «Задачи»" });
const journal = (page: Page) =>
  page.getByRole("switch", { name: "Показывать раздел «Дневник»" });
const save = (page: Page) =>
  page
    .getByRole("button", { name: "Сохранить настройки", exact: true })
    .click();
async function saved(page: Page) {
  await page.getByText("Настройки сохранены.", { exact: true }).waitFor();
}
async function noOverflow(page: Page) {
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
}
try {
  for (const width of [1440, 390, 360]) {
    const context = await browser.newContext({
        viewport: { width, height: 900 },
      }),
      page = await context.newPage(),
      a = account();
    await fixture(page, a);
    await navigate(page, "Настройки");
    await tasks(page).waitFor();
    assert.equal(await page.getByRole("switch").count(), 2);
    assert.equal(await tasks(page).isChecked(), true);
    await noOverflow(page);
    await tasks(page).uncheck();
    await journal(page).uncheck();
    await save(page);
    await saved(page);
    assert.deepEqual(a.preferences.hidden_modules, ["tasks", "journal"]);
    const before = a.reads.length;
    await navigate(page, "Сегодня");
    assert.equal(
      await page.getByRole("button", { name: "Задача", exact: true }).count(),
      0,
    );
    assert.equal(await page.getByText(taskTitle, { exact: false }).count(), 0);
    await navigate(page, "Календарь");
    assert.equal(await page.locator(".grid .dot").count(), 0);
    await navigate(page, "Хронология");
    await page
      .locator(".ibNav")
      .getByRole("button", { name: "Входящие", exact: true })
      .click();
    await page.getByText("Synthetic inbox note", { exact: true }).waitFor();
    assert.equal(
      await page.getByRole("button", { name: /в задачу|в дневник/i }).count(),
      0,
    );
    await page
      .getByRole("searchbox", { name: "Глобальный поиск" })
      .fill("Synthetic");
    await page.getByRole("button", { name: "Найти", exact: true }).click();
    await page.getByText("Совпадений нет.", { exact: false }).waitFor();
    assert.deepEqual(
      a.reads
        .slice(before)
        .filter(
          (s) =>
            s.includes("/api/tasks") ||
            s.includes("/api/journal") ||
            s.includes("/search:"),
        ),
      ["/api/account-preferences/search:inbox"],
    );
    if (width === 1440) {
      const readsBefore = a.reads.length;
      a.missing = true;
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await page
        .getByRole("button", { name: "Обновить настройки", exact: true })
        .waitFor();
      await navigate(page, "Сегодня");
      assert.equal(
        await page.getByRole("button", { name: "Задача", exact: true }).count(),
        0,
      );
      assert.equal(
        await page.getByText(taskTitle, { exact: false }).count(),
        0,
      );
      assert.equal(
        await page.getByText(journalTitle, { exact: false }).count(),
        0,
      );
      await page
        .getByRole("searchbox", { name: "Глобальный поиск" })
        .fill("Synthetic");
      await page.getByRole("button", { name: "Найти", exact: true }).click();
      await page.getByText("Совпадений нет.", { exact: false }).waitFor();
      assert.deepEqual(
        a.reads
          .slice(readsBefore)
          .filter(
            (s) =>
              s.includes("/api/tasks") ||
              s.includes("/api/journal") ||
              s.includes("/search:"),
          ),
        ["/api/account-preferences/search:inbox"],
      );
      await navigate(page, "Настройки");
      await page
        .getByRole("button", { name: "Повторить загрузку", exact: true })
        .waitFor();
      a.missing = false;
      await page
        .getByRole("button", { name: "Повторить загрузку", exact: true })
        .click();
      await tasks(page).waitFor();
      assert.equal(await tasks(page).isChecked(), false);
      assert.equal(await journal(page).isChecked(), false);
      console.log("SYNTHETIC_PREFERENCES_CONTRADICTORY_404_FAIL_CLOSED_PASS");
    }
    await navigate(page, "Настройки");
    await tasks(page).check();
    await journal(page).check();
    await save(page);
    await saved(page);
    await navigate(page, "Планы");
    await page.locator("article").filter({ hasText: taskTitle }).waitFor();
    await navigate(page, "Дневник");
    await page.getByText(journalTitle, { exact: false }).first().waitFor();
    await navigate(page, "Настройки");
    await noOverflow(page);
    if (width === 1440) {
      const nextPatch = () =>
        page.waitForRequest(
          (r) =>
            new URL(r.url()).pathname === "/api/account-preferences" &&
            r.method() === "POST",
        );
      // A concurrent journal change must survive our unrelated task intent.
      await tasks(page).uncheck();
      const staleVersion = a.preferences.version,
        staleIndex = a.posts.length;
      a.conflict = true;
      const staleRequest = nextPatch();
      await save(page);
      const stale = (await staleRequest).postDataJSON() as PreferencesPatch;
      assert.deepEqual(stale.changes, { module_visibility: { tasks: false } });
      assert.equal(stale.version, staleVersion);
      await page
        .getByRole("button", { name: "Применить к новой версии" })
        .waitFor();
      assert.equal(a.posts.length, staleIndex + 1);
      assert.deepEqual(a.posts[staleIndex], stale);
      assert.equal(a.preferences.version, staleVersion + 1);
      assert.deepEqual(a.preferences.hidden_modules, ["journal"]);
      assert.equal(a.receipts.has(stale.key), false);
      const rebasedRequest = nextPatch();
      await page
        .getByRole("button", { name: "Применить к новой версии" })
        .click();
      const rebased = (await rebasedRequest).postDataJSON() as PreferencesPatch;
      assert.notEqual(stale.key, rebased.key);
      assert.equal(rebased.version, staleVersion + 1);
      assert.deepEqual(rebased.changes, {
        module_visibility: { tasks: false },
      });
      await saved(page);
      assert.equal(a.posts.length, staleIndex + 2);
      assert.deepEqual(a.posts[staleIndex + 1], rebased);
      assert.equal(a.preferences.version, staleVersion + 2);
      assert.deepEqual(a.preferences.hidden_modules, ["tasks", "journal"]);
      assert.equal(
        a.receipts.get(rebased.key)?.request,
        JSON.stringify(rebased),
      );

      await tasks(page).check();
      const retryVersion = a.preferences.version,
        retryIndex = a.posts.length,
        receiptCount = a.receipts.size;
      a.ambiguous = true;
      const firstRequest = nextPatch();
      await save(page);
      const exact = (await firstRequest).postDataJSON() as PreferencesPatch;
      assert.equal(exact.version, retryVersion);
      assert.deepEqual(exact.changes, { module_visibility: { tasks: true } });
      // The Retry button exists during CSRF acquisition too. Wait for the
      // actual committed response loss and the enabled retry action before
      // capturing/validating this operation, never use a previous post.
      await page
        .getByText(
          "Ответ не получен. Повторите отправку без изменения черновика.",
          { exact: true },
        )
        .waitFor();
      const retryButton = page
        .getByRole("button", { name: "Повторить отправку", exact: true })
        .and(page.locator("button:enabled"));
      await retryButton.waitFor();
      assert.equal(a.ambiguous, false);
      assert.equal(a.posts.length, retryIndex + 1);
      assert.deepEqual(a.posts[retryIndex], exact);
      assert.equal(a.receipts.size, receiptCount + 1);
      assert.equal(a.receipts.get(exact.key)?.request, JSON.stringify(exact));
      assert.equal(a.preferences.version, retryVersion + 1);
      assert.deepEqual(a.preferences.hidden_modules, ["journal"]);
      const exactReceipt = structuredClone(a.receipts.get(exact.key));
      const replayRequest = nextPatch();
      await retryButton.click();
      const replay = (await replayRequest).postDataJSON() as PreferencesPatch;
      assert.deepEqual(replay, exact);
      await saved(page);
      assert.equal(a.posts.length, retryIndex + 2);
      assert.deepEqual(a.posts[retryIndex + 1], exact);
      assert.equal(a.receipts.size, receiptCount + 1);
      assert.deepEqual(a.receipts.get(exact.key), exactReceipt);
      assert.equal(a.preferences.version, retryVersion + 1);
      assert.deepEqual(a.preferences.hidden_modules, ["journal"]);
      await page.getByRole("button", { name: "Выше: Моя жизнь" }).click();
      await save(page);
      await saved(page);
      assert.equal(a.preferences.group_order.indexOf("personal"), 3);
      await page.reload();
      await navigate(page, "Настройки");
      await journal(page).waitFor();
      assert.equal(await journal(page).isChecked(), false);
    }
    assert.equal(a.writes, 0);
    assert.equal(a.reads.filter((x) => x === "/api/habits").length, 0);
    assert.equal(await page.locator(".hb").count(), 0);
    await context.close();
    console.log("SYNTHETIC_PREFERENCES_VIEWPORT_PASS", width);
  }
  for (const capability of [false, undefined]) {
    const context = await browser.newContext(),
      legacy = account();
    legacy.capability = capability;
    const page = await context.newPage();
    await fixture(page, legacy);
    await page
      .locator("nav")
      .getByRole("button", { name: "Планы", exact: true })
      .waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "Настройки", exact: true })
        .count(),
      0,
    );
    await page
      .getByRole("searchbox", { name: "Глобальный поиск" })
      .fill("Synthetic");
    await page.getByRole("button", { name: "Найти", exact: true }).click();
    await page.getByText("Совпадений нет.", { exact: false }).waitFor();
    assert.equal(
      legacy.reads.filter((x) => x.startsWith("/api/search:")).length,
      3,
    );
    assert.equal(
      legacy.reads.filter((x) => x.startsWith("/api/account-preferences"))
        .length,
      0,
    );
    assert.equal(legacy.preferencesReads, 0);
    assert.equal(legacy.reads.filter((x) => x === "/api/habits").length, 0);
    assert.equal(await page.locator(".hb").count(), 0);
    await context.close();
  }
  const errorContext = await browser.newContext(),
    errorPage = await errorContext.newPage(),
    errorA = account();
  errorA.unavailable = true;
  await fixture(errorPage, errorA);
  await navigate(errorPage, "Настройки");
  await errorPage.getByRole("button", { name: "Повторить загрузку" }).waitFor();
  assert.equal(
    errorA.reads.filter((x) => x === "/api/tasks" || x === "/api/journal")
      .length,
    0,
  );
  errorA.unavailable = false;
  await errorPage.getByRole("button", { name: "Повторить загрузку" }).click();
  await tasks(errorPage).waitFor();
  await errorContext.close();
  console.log("SYNTHETIC_PREFERENCES_LEGACY_AND_FAILURE_PASS");
} finally {
  await browser.close();
}
