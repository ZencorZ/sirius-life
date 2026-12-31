import { dropFinanceFixture } from "./finance-test-fixture";
import { accounts, invites } from "./accounts";
import { PGlite } from "@electric-sql/pglite";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { localDay } from "@life/contracts";
import { server } from "./server";
test("midnight", () =>
  assert.equal(
    localDay(new Date("2026-01-01T23:30Z"), "Asia/Tokyo"),
    "2026-01-02",
  ));
test("tenant, receipts, optimistic locking and facts", async (t) => {
  const path = ".tools/test-" + randomUUID();
  const tokens = await invites(new PGlite(path));
  let app = await server(path);
  t.after(() => app.close());
  const sendAs = await accounts(app, tokens);
  const send = (payload?: object, user = "A", key = randomUUID()) =>
    sendAs(app, payload, key, user);
  const fields = { title: "Test", day: "2026-12-30", show_on_calendar: true };
  const create = { action: "create", ...fields },
    key = randomUUID();
  assert.equal((await send({ ...create, owner_id: "B" })).statusCode, 400);
  assert.equal((await send(create, "C")).statusCode, 401);
  const { id } = (await send(create, "A", key)).json();
  assert.ok(id);
  assert.equal((await send(create, "A", key)).json().id, id);
  assert.equal(
    (await send({ ...create, title: "different" }, "A", key)).statusCode,
    409,
  );
  assert.deepEqual((await send(undefined, "B")).json(), []);
  const done = { action: "complete", id, version: 1 };
  assert.equal((await send(done, "B")).statusCode, 404);
  const results = await Promise.all([send(done), send(done)]);
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 409]);
  await app.close();
  app = await server(path);
  const rows = (await send()).json();
  assert.equal(rows.length, 1);
  assert.ok(rows[0].completed_at);
  await send({ ...done, action: "reopen", version: 2 });
  assert.equal((await send()).json()[0].completed_at, null);
  await send({
    ...fields,
    id,
    version: 3,
    action: "edit",
    day: "2027-02-01",
    show_on_calendar: false,
  });
  assert.equal((await send()).json()[0].day, "2027-02-01");
  await send({ action: "delete", id, version: 4 });

  assert.equal((await send(create, "A", key)).json().id, id);
  assert.deepEqual((await send()).json(), []);
  await app.close();
  const db = new PGlite(path);
  try {
    const receipts = await db.query<{ payload: string }>(
      "select payload from receipts",
    );
    assert.ok(receipts.rows.length);
    for (const r of receipts.rows) assert.match(r.payload, /^[a-f0-9]{64}$/);
    // Simulate the unversioned dev database before the first migration.
    await dropFinanceFixture(db);
    await db.query("DROP TABLE schema_migrations");
    await db.query("update receipts set payload=$1 where key=$2", [
      JSON.stringify(create),
      key,
    ]);
  } finally {
    await db.close();
  }
  app = await server(path);
  assert.equal((await send(create, "A", key)).json().id, id);
  assert.deepEqual((await send()).json(), []);
});
import { authChecks } from "./auth-check";
authChecks(false);
