import { chromium } from "playwright";
import {
  X509Certificate,
  createHash,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
const origin = "https://localhost:8443";
const cert = new X509Certificate(readFileSync("/run/secrets/certificate"));
assert.equal(cert.checkHost("localhost"), "localhost");
assert(
  Date.parse(cert.validFrom) <= Date.now() &&
    Date.now() < Date.parse(cert.validTo),
);
const pin = createHash("sha256")
  .update(cert.publicKey.export({ type: "spki", format: "der" }))
  .digest("base64");
const input = readFileSync(0, "utf8").trim().split("\n");
assert(input.length === 4);
let browser;
let step = "launch";
try {
  browser = await chromium.launch({
    args: ["--ignore-certificate-errors-spki-list=" + pin],
  });
  async function account(i) {
    step = "register " + i;
    const login = input[i * 2],
      code = input[i * 2 + 1];
    assert(/^qa_[a-f0-9]{16}_[ab]$/.test(login) && /^[\w-]{43}$/.test(code));
    const password = randomBytes(32).toString("base64url");
    const page = await browser.newPage();
    page.setDefaultTimeout(20000);
    await page.route("**/*", (route) =>
      new URL(route.request().url()).origin === origin
        ? route.continue()
        : route.abort(),
    );
    await page.goto(origin);
    await page.getByText("По приглашению").click();
    await page.getByLabel("Код приглашения").fill(code);
    const click = (name) =>
      page.getByRole("button", { name, exact: true }).click();
    for (const label of ["Создать аккаунт", "Войти"]) {
      await page.getByLabel("Логин").fill(login);
      await page.getByLabel("Пароль", { exact: true }).fill(password);
      await click(label);
      await page.getByText(login + " · Сеансы").waitFor();
      if (label !== "Войти") {
        step = "login " + i;
        await click("Выйти");
      }
    }
    const cookie = (await page.context().cookies()).find(
      (c) => c.name === "__Host-life",
    );
    assert(cookie?.secure && cookie.httpOnly);
    const sid = await page.evaluate(
      async () => (await (await fetch("/api/auth/me")).json()).sid,
    );
    assert(sid);
    const call = async (
      body,
      key = randomUUID(),
      csrf = true,
      path = "/api/tasks",
    ) =>
      page.evaluate(
        async ({ body, key, csrf, path, sid }) => {
          const headers = { "x-session-id": sid };
          if (body) {
            headers["content-type"] = "application/json";
            headers["idempotency-key"] = key;
            if (csrf)
              headers["x-csrf-token"] = (
                await (await fetch("/api/auth/csrf")).json()
              ).token;
          }
          const r = await fetch(path, {
            method: body ? "POST" : "GET",
            headers,
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(5000),
          });
          return {
            status: r.status,
            ok: r.ok,
            rows: r.ok && !body ? await r.json() : null,
          };
        },
        { body, key, csrf, path, sid },
      );
    call.restoreCookie = () => page.context().addCookies([cookie]);
    return call;
  }
  const a = await account(0),
    b = await account(1);
  step = "CSRF and CRUD";
  const create = {
    action: "create",
    title: input[0],
    day: "2026-01-02",
    show_on_calendar: true,
  };
  assert.equal((await a(create, randomUUID(), false)).status, 403);
  assert.equal((await a()).rows.length, 0);
  assert((await a(create)).ok);
  const [task] = (await a()).rows;
  assert.equal((await b()).rows.length, 0);
  const remove = { action: "delete", id: task.id, version: task.version };
  assert.equal((await b(remove)).status, 404);
  assert(
    (await a({ ...create, ...remove, action: "edit", title: "edited" })).ok,
  );
  const [edited] = (await a()).rows;
  assert.equal(edited.title, "edited");
  assert((await a({ ...remove, version: edited.version })).ok);
  assert.equal((await a()).rows.length, 0);
  step = "revoke";
  assert.equal(
    (await b({}, randomUUID(), true, "/api/auth/logout-all")).status,
    204,
  );
  await b.restoreCookie();
  assert.equal((await b()).status, 401);
  step = "retry";
  const key = randomUUID();
  assert((await a(create, key)).ok);
  console.log("TERM_READY");
  let down = false,
    up = false;
  for (let i = 0; i < 240; i++) {
    const r = await a(create, key).catch(() => null);
    if (!r || [502, 503, 504].includes(r.status)) down = true;
    else {
      assert(r.ok);
      if (down) {
        up = true;
        break;
      }
    }
    await delay(150);
  }
  assert(down && up);
  const rows = (await a()).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, create.title);
  console.log("BROWSER_PASS");
} catch {
  console.error("Browser failed at " + step);
  process.exitCode = 1;
} finally {
  await browser?.close();
}
