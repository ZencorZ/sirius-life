import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fixture } from "./fixture";
import { server } from "./server";
import { migrate } from "./migrations";

test("PostgreSQL: independent clients, concurrent receipts, versions, isolation and restart", async (t) => {
  const { open, drop } = await fixture();

  const db = open(),
    peer = open();
  const app = await server(db),
    second = await server(peer);
  let restarted: typeof app | undefined;
  t.after(async () => {
    await Promise.all([app.close(), second.close(), restarted?.close()]);
    await drop();
  });
  await Promise.all([migrate(db), migrate(peer)]);
  assert.equal(
    (await db.query("select name from schema_migrations")).rows.length,
    1,
  );
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.query("delete from schema_migrations");
      throw Error("abort");
    }),
    /abort/,
  );
  assert.equal(
    (await peer.query("select name from schema_migrations")).rows.length,
    1,
  );
  const send = (
    api: typeof app,
    payload?: object,
    key: string = randomUUID(),
    user = "A",
  ) =>
    api.inject({
      method: payload ? "POST" : "GET",
      url: "/api/tasks",
      headers: {
        host: "127.0.0.1",
        "idempotency-key": key,
        "x-dev-user": user,
      },
      payload,
    });
  const create = {
    action: "create",
    title: "Синтетика ' $1",
    day: "2026-12-30",
    show_on_calendar: true,
  };
  const key = randomUUID();
  const retries = await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      i % 2 ? send(app, create, key) : send(second, create, key.toUpperCase()),
    ),
  );
  const id = retries[0].json().id;
  assert.ok(id);
  for (const r of retries) {
    assert.equal(r.statusCode, 200);
    assert.equal(r.json().id, id);
  }
  assert.equal((await send(app)).json().length, 1);
  assert.deepEqual((await send(second, undefined, key, "B")).json(), []);
  const other = (await send(second, { ...create, title: "B" }, key, "B")).json()
    .id;
  assert.ok(other && other !== id);
  const done = { action: "complete", id, version: 1 };
  assert.equal((await send(second, done, randomUUID(), "B")).statusCode, 404);
  const race = await Promise.all([send(app, done), send(second, done)]);
  assert.deepEqual(race.map((r) => r.statusCode).sort(), [200, 409]);
  await app.close();
  await second.close();
  restarted = await server(open());
  const [saved] = (await send(restarted)).json();
  assert.equal(saved.id, id);
  assert.equal(saved.version, 2);
  assert.ok(saved.completed_at);
  assert.equal(saved.show_on_calendar, true);
  assert.equal((await send(restarted, create, key)).json().id, id);
  const clash = randomUUID();
  const conflicting = await Promise.all(
    ["a", "b"].map((title) =>
      send(
        restarted!,
        {
          ...create,
          action: "edit",
          title,
          id,
          version: 2,
          day: "2027-01-01",
          show_on_calendar: false,
        },
        clash,
      ),
    ),
  );
  assert.deepEqual(conflicting.map((r) => r.statusCode).sort(), [200, 409]);
  const [edited] = (await send(restarted)).json();
  assert.equal(edited.day, "2027-01-01");
  assert.equal(edited.show_on_calendar, false);
  assert.equal(
    (await send(restarted, { action: "delete", id, version: 3 })).statusCode,
    200,
  );
  assert.deepEqual((await send(restarted)).json(), []);
  assert.equal((await send(restarted, create, key)).json().id, id);
  assert.deepEqual((await send(restarted)).json(), []);
  assert.equal(
    (await send(restarted, undefined, key, "B")).json()[0].id,
    other,
  );
});

test("PostgreSQL: migrate unversioned data, reject drift", async (t) => {
  const { open, drop } = await fixture();
  const db = open();
  t.after(async () => {
    await db.close();
    await drop();
  });
  await db.query("DROP TABLE schema_migrations");
  const owner = randomUUID(),
    id = randomUUID();
  await db.query(
    "INSERT INTO tasks(owner_id,id,title,day,show_on_calendar) VALUES($1,$2,'legacy','2026-10-01',true)",
    [owner, id],
  );
  await db.query("INSERT INTO receipts VALUES($1,$2,$3,$4)", [
    owner,
    randomUUID(),
    JSON.stringify({ title: "legacy" }),
    JSON.stringify({ id }),
  ]);
  await Promise.all([migrate(db), migrate(db)]);
  assert.equal((await db.query("SELECT id FROM tasks")).rows[0].id, id);
  assert.match(
    String((await db.query("SELECT payload FROM receipts")).rows[0].payload),
    /^[0-9a-f]{64}$/,
  );
  await db.query("UPDATE schema_migrations SET digest='drift'");
  await assert.rejects(migrate(db), /history mismatch/);
});
