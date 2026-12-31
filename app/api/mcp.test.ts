import { embedded } from "./database";
import { createServer } from "node:http";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { fixture } from "./fixture";
import { invites } from "./accounts";
import { secret, digest } from "./tokens";
import { start } from "./start";
import { launch, client } from "./oauth";
import { scopes } from "./task-service";
import { localDay } from "@life/contracts";
const callback = "http://localhost:55923/callback";
const fixtureDb = process.argv.includes("--embedded")
  ? undefined
  : await fixture();
const path = ".tools/test-" + crypto.randomUUID();
const open = () => fixtureDb?.open() ?? embedded(path);
const codes = await invites(open(), ["bravo", "alpha"]);
const db = open();
const { app, url } = await start(0, db);
const { issuer, resource, close } = await launch(db, app, 55922, 55923);
const browser = await chromium.launch({ channel: "msedge" });
const receiver = createServer((req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "text/plain");
  res.end("OAuth callback");
});
await new Promise<void>((resolve, reject) =>
  receiver.once("error", reject).listen(55923, "127.0.0.1", resolve),
);
const clients: Client[] = [];
const key = () => crypto.randomUUID();
try {
  const p = await (await browser.newContext()).newPage();
  p.setDefaultTimeout(5000);
  const click = (name: string) =>
    p.getByRole("button", { name, exact: true }).click();
  await p.goto(url);
  await p.getByText("По приглашению").click();
  await p.getByLabel("Код приглашения").fill(codes.pop()!);
  await p.getByLabel("Логин").fill("alpha");
  await p.getByLabel("Пароль", { exact: true }).fill(secret());
  await click("Создать аккаунт");
  await p.getByText("alpha · Сеансы").waitFor();
  const meta = await fetch(
    issuer + "/.well-known/oauth-protected-resource/mcp",
  ).then((r) => r.json());
  assert.equal(meta.resource, resource);
  const config = await fetch(issuer + "/.well-known/openid-configuration").then(
    (r) => r.json(),
  );
  assert.ok(config.code_challenge_methods_supported.includes("S256"));
  async function login(scope: string, context = p.context(), readOnly = false) {
    const page = await context.newPage();
    page.setDefaultTimeout(3000);
    const verifier = secret(),
      state = secret();
    const params = new URLSearchParams({
      response_type: "code",
      client_id: client,
      redirect_uri: callback,
      scope,
      resource,
      state,
      code_challenge: Buffer.from(digest(verifier), "hex").toString(
        "base64url",
      ),
      code_challenge_method: "S256",
    });

    await page.goto(config.authorization_endpoint + "?" + params);
    if (readOnly) {
      await page.getByLabel("Создание и изменение задач").uncheck();
      await page
        .getByLabel("Предложения удаления с подтверждением в приложении")
        .uncheck();
    }
    await page.getByText("Разрешить", { exact: true }).click();
    await page.waitForURL(callback + "**").catch(() => {
      throw Error(
        "Callback failed " + new URL(page.url()).pathname.split("/")[1],
      );
    });
    const result = new URL(page.url()).searchParams;
    assert.ok(
      result.get("state") === state &&
        result.get("code") &&
        result.get("iss") === issuer,
    );
    await page.close();
    const exchange = (target: string, proof: string) =>
      fetch(config.token_endpoint, {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: client,
          redirect_uri: callback,
          code: result.get("code")!,
          code_verifier: proof,
          resource: target,
        }),
      });
    assert.equal((await exchange(issuer + "/bad", verifier)).status, 400);
    if (scope === scopes[0]) {
      assert.equal((await exchange(resource, secret())).status, 400);
      throw Error("verifier rejected");
    }
    const response = await exchange(resource, verifier);
    const { access_token: token } = await response.json();
    assert.ok(token);
    const sdk = new Client({ name: "life-local", version: "1.0" });
    clients.push(sdk);
    const headers = { Authorization: "Bearer " + token };
    await sdk.connect(
      new StreamableHTTPClientTransport(new URL(resource), {
        requestInit: { headers },
      }),
    );
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = await sdk.callTool({
        name:
          name === "search" || /^(journal|inbox)_/.test(name)
            ? name
            : "tasks_" + name,
        arguments: args,
      });
      assert.ok(!JSON.stringify(r).includes(token));
      return {
        ...r,
        structuredContent: r.structuredContent as
          Record<string, unknown> | undefined,
      };
    };
    return { sdk, call, headers };
  }
  assert.equal((await fetch(resource)).status, 401);
  assert.equal(
    (await fetch(resource, { headers: { Origin: "https://example.invalid" } }))
      .status,
    403,
  );
  assert.equal(
    (
      await fetch(resource, {
        headers: { Authorization: "Bearer " + secret() },
      })
    ).status,
    401,
  );
  await assert.rejects(login(scopes[0]), /verifier rejected/);
  const { sdk, call, headers } = await login(scopes.join(" "));
  assert.equal((await sdk.listTools()).tools.length, 22);
  const recurringInput={key:key(),title:"Synthetic MCP recurring",rule:{frequency:"daily",start_day:"2026-01-01",end:{type:"count",count:13}}};
  const recurringResult=await call("recurring_create_series",recurringInput);
  const recurringId=recurringResult.structuredContent?.series_id;
  assert.ok(recurringId);
  assert.deepEqual((await call("recurring_create_series",recurringInput)).structuredContent,recurringResult.structuredContent);
  const recurringPage=await call("recurring_list_occurrences",{series_id:recurringId,from_day:"2026-01-01",through_day:"2026-01-31"});
  assert.equal((recurringPage.structuredContent?.occurrences as unknown[]).length,13);
  const recurringDone={series_id:recurringId,series_version:1,original_day:"2026-01-13",occurrence_version:0,key:key()};
  const recurringCompleted=await call("recurring_complete_occurrence",recurringDone);
  assert.equal(recurringCompleted.structuredContent?.occurrence_version,1);
  assert.deepEqual((await call("recurring_complete_occurrence",recurringDone)).structuredContent,recurringCompleted.structuredContent);

  const input = {
    key: key(),
    title: "MCP sample",
    day: localDay(new Date(), Intl.DateTimeFormat().resolvedOptions().timeZone),
    show_on_calendar: true,
  };
  const a = await call("create", input);
  assert.equal(a.structuredContent?.undo, "tasks_propose_delete");
  assert.ok(a.structuredContent?.id);
  await p.reload();
  await p.getByText(input.title).click();
  await p.getByLabel("Название").fill("Browser edit");
  await click("Сохранить");
  await p.getByText("Browser edit").waitFor();
  const id = a.structuredContent.id;
  assert.equal(
    (await call("get", { id })).structuredContent?.title,
    "Browser edit",
  );

  async function forbidden(
    c: typeof call,
    name: string,
    args: Record<string, unknown>,
  ) {
    const denied = await c(name, args).then(
      (r) => !!r.isError,
      () => true,
    );
    assert.ok(denied);
  }

  async function approve(page: typeof p, id: unknown) {
    return page.evaluate(async (proposal) => {
      const sid = (await (await fetch("/api/auth/me")).json()).sid;
      const csrf = (await (await fetch("/api/auth/csrf")).json()).token;
      return (
        await fetch("/api/access", {
          method: "POST",
          headers: {
            "x-session-id": sid,
            "x-csrf-token": csrf,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ action: "approve", id: proposal }),
        })
      ).status;
    }, id);
  }
  const read = await login(scopes.join(" "), p.context(), true);
  assert.equal((await read.sdk.listTools()).tools.length, 7);
  await forbidden(read.call, "create", { ...input, key: key() });
  await forbidden(read.call, "recurring_create_series", {...recurringInput,key:key()});
  const write = await login(scopes[1]);
  assert.equal((await write.sdk.listTools()).tools.length, 14);
  await forbidden(write.call, "get", { id });
  await forbidden(write.call, "recurring_get_series", {series_id:recurringId});
  await forbidden(call, "delete", { id, version: 2, key: key() });
  await forbidden(call, "create", { ...input, key: key(), owner_id: key() });
  const other = await browser.newContext();
  const page = await other.newPage();
  await page.goto(url);
  await page.getByText("По приглашению").click();
  await page.getByLabel("Код приглашения").fill(codes.pop()!);
  await page.getByLabel("Логин").fill("bravo");
  await page.getByLabel("Пароль", { exact: true }).fill(secret());
  await page.getByRole("button", { name: "Создать аккаунт" }).click();
  await page.getByText("bravo · Сеансы").waitFor();
  const b = await login(scopes.join(" "), other);
  await forbidden(b.call,"recurring_get_series",{series_id:recurringId});
  for (const name of ["get", "complete", "propose_delete"])
    await forbidden(
      b.call,
      name,
      name === "get" ? { id } : { id, version: 2, key: key() },
    );
  assert.deepEqual((await b.call("list", {})).structuredContent?.tasks, []);
  assert.equal((await call("create", input)).structuredContent?.id, id);
  await forbidden(call, "create", { ...input, title: "different" });
  console.log("concurrency");
  const edit = {
    key: key(),
    id,
    version: 2,
    title: "Changed",
    show_on_calendar: false,
  };
  const race = await Promise.all([
    write.call("edit", edit),
    call("edit", edit),
  ]);
  assert.ok(race.every((r) => r.structuredContent?.version === 3));
  const move = { id, version: 3, day: "2030-08-22" };
  const moves = await Promise.all([
    call("move", { ...move, key: key() }),
    call("move", { ...move, key: key() }),
  ]);
  assert.equal(moves.filter((r) => r.isError).length, 1);
  assert.equal(
    (await call("get", { id })).structuredContent?.show_on_calendar,
    false,
  );
  const proposal = async (version: number) => {
    const args = { id, version, key: key() };
    const first = await call("propose_delete", args);
    const proposal = first.structuredContent?.proposal;
    assert.ok(proposal);
    assert.equal(
      (await call("propose_delete", args)).structuredContent?.proposal,
      proposal,
    );
    return proposal;
  };
  console.log("proposals");

  const js = "journal:read journal:write journal:delete:propose";
  const jr = await login("journal:read"),
    jw = await login("journal:write"),
    j = await login(js),
    jb = await login(js, other);
  assert.equal((await j.sdk.listTools()).tools.length, 7);
  assert.equal((await jr.sdk.listTools()).tools.length, 3);
  assert.equal((await jw.sdk.listTools()).tools.length, 3);
  const note = {
    day: input.day,
    text: "Private synthetic diary",
    key: key(),
    mark: { mood: 4, moodVersion: 0 },
  };
  await forbidden(call, "journal_list", {});
  await forbidden(jr.call, "journal_create", note);
  await forbidden(jw.call, "journal_list", {});
  await forbidden(j.call, "list", {});
  const first = await jw.call("journal_create", note);
  const eid = first.structuredContent?.id;
  assert.ok(eid);
  assert.equal(
    (await jw.call("journal_create", note)).structuredContent?.id,
    eid,
  );
  assert.equal(
    (await jr.call("journal_get", { id: eid })).structuredContent?.time,
    null,
  );
  await forbidden(jb.call, "journal_get", { id: eid });
  await forbidden(jb.call, "journal_edit", {
    id: eid,
    version: 1,
    key: key(),
    text: "wrong",
  });
  await forbidden(j.call, "journal_delete", {
    id: eid,
    version: 1,
    key: key(),
  });
  await click("Дневник");
  await p.getByText(note.text).click();
  const text = p.getByLabel("Текст записи");
  await text.fill("Browser draft");
  assert.equal(
    (
      await j.call("journal_edit", {
        id: eid,
        version: 1,
        key: key(),
        text: "Remote diary",
      })
    ).structuredContent?.version,
    2,
  );
  await click("Сохранить запись");
  await p.getByText("Применить мой черновик").waitFor();
  assert.equal(await text.inputValue(), "Browser draft");
  await click("Применить мой черновик");
  // A textarea can match the draft before the save commits. Wait for the rendered record.
  await text.waitFor({ state: "hidden" });
  await p
    .locator(".diary .note")
    .getByText("Browser draft", { exact: true })
    .waitFor();
  assert.equal(
    (await jr.call("journal_get", { id: eid })).structuredContent?.text,
    "Browser draft",
  );
  assert.equal(
    (
      await j.call("journal_mood", {
        day: input.day,
        mood: 1,
        moodVersion: 1,
        key: key(),
      })
    ).structuredContent?.moodVersion,
    2,
  );
  await p
    .locator(".note .stamp")
    .getByText("Грустно", { exact: true })
    .first()
    .waitFor({ timeout: 15000 });
  const del = { id: eid, version: 3, key: key() };
  await forbidden(jw.call, "journal_propose_delete", del);
  assert.ok(
    (await j.call("journal_propose_delete", del)).structuredContent?.proposal,
  );
  assert.equal(
    (await jr.call("journal_get", { id: eid })).structuredContent?.version,
    3,
  );
  await p.getByText("Доступ MCP").click();
  await p.getByText("Подтвердить удаление").waitFor();
  p.once("dialog", (d) => d.accept());
  await click("Подтвердить удаление");
  await p.getByText("Подтвердить удаление").waitFor({ state: "hidden" });
  await forbidden(j.call, "journal_get", { id: eid });
  const journalDay = (await jr.call("journal_list", { day: input.day }))
    .structuredContent;
  assert.deepEqual(journalDay?.entries, []);
  assert.deepEqual(journalDay?.marks, [
    { day: input.day, mood: null, moodVersion: 3 },
  ]);
  await forbidden(call, "inbox_list", {});
  const inbox = await login("inbox:read inbox:write"),
    full = await login("inbox:read inbox:write tasks:write journal:write"),
    foreign = await login("inbox:read inbox:write", other);
  const capture = { key: key(), text: "Synthetic inbox capture" };
  const receipt = (await inbox.call("inbox_create", capture))
    .structuredContent!;
  assert.ok(receipt?.id);
  assert.deepEqual(
    (await inbox.call("inbox_create", capture)).structuredContent,
    receipt,
  );
  await forbidden(foreign.call, "inbox_get", { id: receipt.id });
  const lookup = { section: "inbox", query: "SYNTHETIC inbox" };
  assert.equal(
    (await inbox.call("search", lookup)).structuredContent?.items instanceof
      Array,
    true,
  );
  assert.ok(
    JSON.stringify(
      (await inbox.call("search", lookup)).structuredContent,
    ).includes(receipt.id as string),
  );
  assert.deepEqual(
    (await foreign.call("search", lookup)).structuredContent?.items,
    [],
  );
  await forbidden(call, "search", lookup);
  await forbidden(inbox.call, "search", { ...lookup, section: "journal" });
  await forbidden(inbox.call, "search", { ...lookup, section: "tasks" });
  await forbidden(write.call, "search", { ...lookup, section: "tasks" });
  assert.ok(
    (await jr.call("search", { section: "journal", query: "test" }))
      .structuredContent,
  );
  assert.ok(
    (await read.call("search", { section: "tasks", query: "test" }))
      .structuredContent,
  );
  const routing = { ...receipt, key: key(), day: input.day };
  for (const tool of ["inbox_route_task", "inbox_route_journal"])
    await forbidden(inbox.call, tool, routing);
  await p.bringToFront();
  await click("Входящие");
  await click("Изменить");
  const field = p.getByLabel("Текст входящего");
  await field.fill("Inbox draft");
  assert.equal(
    (
      await inbox.call("inbox_edit", {
        ...receipt,
        key: key(),
        text: "External edit",
      })
    ).structuredContent?.version,
    2,
  );
  await p.evaluate(() => window.dispatchEvent(new Event("focus")));
  await p.getByText("Сохранённая версия изменилась").waitFor();
  assert.equal(await field.inputValue(), "Inbox draft");
  await click("Применить мой текст");
  await p.getByText("Изменения сохранены").waitFor();
  const routed = (
    await full.call("inbox_route_journal", { ...routing, version: 3 })
  ).structuredContent;
  assert.equal(
    (await jr.call("journal_get", { id: routed?.targetId })).structuredContent
      ?.text,
    "Inbox draft",
  );
  await p.evaluate(() => window.dispatchEvent(new Event("focus")));
  await p.getByText("Всё разобрано").waitFor();
  const stale = await proposal(4);
  assert.equal(await approve(page, stale), 409);
  assert.equal(
    (await call("complete", { id, version: 4, key: key() })).structuredContent
      ?.version,
    5,
  );
  assert.equal(await approve(p, stale), 409);
  await p.reload();
  await p.getByText("Доступ MCP").click();
  await p
    .getByText(/sirius-local/)
    .first()
    .waitFor();
  assert.equal(await p.getByText("Подтвердить удаление").count(), 0);
  assert.equal(
    (await call("reopen", { id, version: 5, key: key() })).structuredContent
      ?.version,
    6,
  );
  const expired = await proposal(6);
  await db.query("update mcp_proposals set expires=now() where id=$1", [
    expired,
  ]);
  assert.equal(await approve(p, expired), 409);
  const denied = await proposal(6);
  await click("Обновить разрешения");
  await click("Отклонить");
  await p.getByText("Отклонить").waitFor({ state: "hidden" });
  assert.equal(await approve(p, denied), 409);
  assert.equal((await call("get", { id })).structuredContent?.version, 6);
  const confirmed = await proposal(6);
  await click("Обновить разрешения");
  await p.getByText("Подтвердить удаление").waitFor();
  assert.equal((await call("get", { id })).structuredContent?.version, 6);
  p.once("dialog", (d) => d.accept());
  await click("Подтвердить удаление");
  await p.getByText("Подтвердить удаление").waitFor({ state: "hidden" });
  assert.equal(await approve(p, confirmed), 409);
  await forbidden(call, "get", { id });
  const second = (await call("create", { ...input, key: key() }))
    .structuredContent?.id;
  const pending = (
    await call("propose_delete", { id: second, version: 1, key: key() })
  ).structuredContent?.proposal;
  assert.ok(pending);
  const grants = p.getByRole("button", { name: "Отозвать доступ" });
  for (let count = 9; count > 0; count--) {
    await grants.first().click();
    await p.waitForFunction(
      (n) =>
        Array.from(document.querySelectorAll("button")).filter(
          (b) => b.textContent === "Отозвать доступ",
        ).length === n,
      count - 1,
    );
  }
  assert.equal((await fetch(resource, { headers })).status, 401);
  assert.equal((await fetch(resource, { headers: full.headers })).status, 401);
  assert.equal(await approve(p, pending), 409);
  assert.equal((await fetch(resource, { headers: j.headers })).status, 401);
  assert.equal((await fetch(resource, { headers: inbox.headers })).status, 401);
  await db.query("update mcp_grants set expires=now()");
  assert.equal(
    (await fetch(resource, { headers: foreign.headers })).status,
    401,
  );
  assert.equal((await fetch(resource, { headers: b.headers })).status, 401);
  const log = JSON.stringify((await db.query("select * from mcp_audit")).rows);
  assert.ok(
    log.includes("approve") &&
      !log.includes(lookup.query) &&
      !log.includes(capture.text) &&
      !log.includes("Inbox draft") &&
      !log.includes(note.text) &&
      !log.includes("Browser draft") &&
      !log.includes("Changed") &&
      !log.includes("MCP sample"),
  );
  console.log(
    "OAuth, scopes, SDK, tenant isolation, replay, versions, deletion, expiry, revoke and Edge OK",
  );
} finally {
  await Promise.allSettled(clients.map((c) => c.close()));
  receiver.close();
  await browser.close();
  await close();
  await app.close();
  await fixtureDb?.drop();
}
