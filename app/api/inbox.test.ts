import { dropFinanceFixture } from "./finance-test-fixture";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID as key } from "node:crypto";
import { fixture } from "./fixture";
import { embedded } from "./database";
import { server } from "./server";
import { migrate } from "./migrations";
import { client, invites } from "./accounts";
import { secret } from "./tokens";

for (const mode of ["embedded", "postgres"]) {
  if (mode === "postgres" && !process.env.LIFE_PG_PASSWORD) continue;
  test(
    "Inbox " +
      mode +
      " upgrade, rollback, one route, isolation, replay and restart",
    async (t) => {
      const file = ".tools/test-" + key(),
        pg = mode === "postgres" ? await fixture() : undefined;
      const open = () => (pg ? pg.open() : embedded(file));
      const codes = await invites(open(), ["bravo", "alpha"]);
      let db = open();
      await dropFinanceFixture(db);
      await db.exec(
        "DROP TABLE account_preferences,habit_day_states,habit_revisions,habits,task_occurrence_states,task_series_revisions,task_series,inbox_items; ALTER TABLE tasks DROP COLUMN details; DELETE FROM schema_migrations WHERE name>='005.sql'",
      );
      const owner = key();
      await db.query(
        "INSERT INTO users(id,login,password_hash) VALUES($1,'legacy','unused')",
        [owner],
      );
      await db.query(
        "INSERT INTO tasks(owner_id,id,title,day,show_on_calendar) VALUES($1,$2,'legacy','2025-03-11',false)",
        [owner, key()],
      );
      await db.query(
        "INSERT INTO journal_entries(owner_id,day,body,version) VALUES($1,'2025-03-11','legacy note',3)",
        [owner],
      );
      await db.query(
        "INSERT INTO mcp_grants(id,owner_id,client,scopes,expires,interaction_hash) VALUES('legacy',$1,'local',ARRAY['tasks:read','journal:write'],now()+interval '1 hour','legacy')",
        [owner],
      );
      const snapshot = async () =>
        (
          await db.query(
            "SELECT j.id,j.day,j.body,j.version,g.id AS grant_id,g.client,g.scopes,g.expires,g.revoked FROM journal_entries j JOIN mcp_grants g USING(owner_id) WHERE j.owner_id=$1",
            [owner],
          )
        ).rows;
      const before = await snapshot();
      assert.equal(before.length, 1);
      await assert.rejects(migrate(db, true), /migrate/);
      await migrate(db);
      assert.deepEqual(await snapshot(), before);
      await migrate(db, true);
      assert.equal(
        Number((await db.query<{ n: string | number }>("SELECT count(*) AS n FROM account_preferences")).rows[0].n),
        0,
      );
      assert.equal(
        (await db.query("SELECT title FROM tasks WHERE details IS NULL"))
          .rows[0].title,
        "legacy",
      );
      let app = await server(db);
      t.after(async () => {
        await app.close();
        await pg?.drop();
      });
      async function signup(login: string) {
        const c = client(app);
        await c.call("auth/csrf");
        assert.equal(
          (
            await c.call("auth/register", {
              login,
              password: secret(),
              token: codes.pop(),
            })
          ).statusCode,
          204,
        );
        await c.call("auth/csrf");
        await c.call("auth/me");
        return c;
      }
      const a = await signup("alpha"),
        b = await signup("bravo");
      const lookup = { section: "inbox", query: "ёж_%'\\", limit: 1 };
      for (const query of ["", "  ", "x".repeat(161), "\0"])
        assert.equal(
          (await a.call("search", { ...lookup, query })).statusCode,
          400,
        );
      for (const bad of [
        { section: "users" },
        { limit: 26 },
        { offset: -1 },
        { owner_id: owner },
      ])
        assert.equal(
          (await a.call("search", { ...lookup, ...bad })).statusCode,
          400,
        );
      const ids = [];
      for (const text of ["ЁЖ_%'\\", "ёж_%'\\2", "ёжxyz"]) {
        const result = (
          await a.call("inbox", { action: "create", key: key(), text })
        ).json();
        ids.push(result.id);
      }
      const first = (await a.call("search", lookup)).json();
      assert.equal(first.more, true);
      const nextPage = (await a.call("search", { ...lookup, offset: 1 })).json();
      assert.equal(nextPage.more, false);
      assert.deepEqual(
        [first.items[0].id, nextPage.items[0].id].sort(),
        ids.slice(0, 2).sort(),
      );
      assert.deepEqual((await b.call("search", lookup)).json().items, []);
      for (const id of ids)
        await a.call("inbox", {
          action: "archive",
          id,
          version: 1,
          key: key(),
        });
      assert.deepEqual((await a.call("search", lookup)).json().items, []);
      const send = (payload?: object) => a.call("inbox", payload);
      const create = {
        action: "create",
        text: "synthetic private ".repeat(25).trim(),
        key: key(),
      };
      for (const bad of ["  ", "X".repeat(4001)])
        assert.equal((await send({ ...create, text: bad })).statusCode, 400);
      assert.equal(
        (await send({ ...create, owner_id: owner })).statusCode,
        400,
      );
      const { id } = (await send(create)).json();
      assert.ok(id);
      assert.equal((await send(create)).json().id, id);
      assert.equal((await send({ ...create, text: "other" })).statusCode, 409);
      assert.deepEqual((await b.call("inbox")).json(), []);
      const base = { id, version: 1, key: key() };
      const route = {
        ...base,
        action: "route_task",
        day: "2028-02-29",
        show_on_calendar: true,
      };
      assert.equal((await b.call("inbox", route)).statusCode, 404);
      assert.equal((await send(route)).statusCode, 422);
      for (const day of [undefined, "2027-02-29", "2028-04-31", "today", ""])
        assert.equal(
          (await send({ ...route, day, title: "short" })).statusCode,
          400,
        );
      const journal = { ...base, action: "route_journal", day: route.day };
      assert.equal((await send({ ...journal, time: "25:01" })).statusCode, 400);
      assert.equal(
        (await send({ ...journal, category: "wrong" })).statusCode,
        400,
      );
      assert.equal(
        (await send({ ...route, title: "T".repeat(161) })).statusCode,
        400,
      );
      const task = { ...route, title: "Задача" };
      await db.exec(
        "ALTER TABLE inbox_items ADD CONSTRAINT test_link_failure CHECK (target_id IS NULL)",
      );
      for (const attempt of [task, journal])
        assert.equal((await send(attempt)).statusCode, 500);
      assert.deepEqual((await a.call("tasks")).json(), []);
      assert.deepEqual((await a.call("journal")).json().entries, []);
      assert.equal((await send()).json()[0].text, create.text);
      await db.exec(
        "ALTER TABLE inbox_items DROP CONSTRAINT test_link_failure",
      );
      const replay = await Promise.all([send(task), send(task)]);
      assert.equal(replay[0].statusCode, 200);
      assert.deepEqual(replay[0].json(), replay[1].json());
      assert.equal((await send(journal)).statusCode, 409);
      assert.equal((await send({ ...journal, key: key() })).statusCode, 409);
      const tasks = (await a.call("tasks")).json();
      assert.equal(tasks.length, 1);
      assert.equal(tasks[0].details, create.text);
      assert.equal(tasks[0].show_on_calendar, true);
      assert.equal(tasks[0].id, replay[0].json().targetId);
      assert.deepEqual((await send()).json(), []);
      const second = (await send({ ...create, key: key() })).json().id;
      const edit = {
        action: "edit",
        text: "Journal body",
        id: second,
        version: 1,
        key: key(),
      };
      assert.equal((await send(edit)).json().version, 2);
      assert.equal((await send({ ...edit, key: key() })).statusCode, 409);
      assert.equal(
        (await send({ action: "archive", id: second, key: key(), version: 2 }))
          .statusCode,
        200,
      );
      assert.equal(
        (await send({ ...journal, key: key(), id: second, version: 3 }))
          .statusCode,
        409,
      );
      assert.equal(
        (await send({ action: "restore", id: second, key: key(), version: 3 }))
          .statusCode,
        200,
      );
      const moved = await send({
        ...journal,
        id: second,
        version: 4,
        key: key(),
      });
      assert.equal(moved.json().target, "journal");
      const saved = (await a.call("journal")).json().entries[0];
      assert.equal(saved.id, moved.json().targetId);
      assert.equal(saved.text, edit.text);
      assert.equal(saved.time, null);
      const third = (await send({ ...create, key: key() })).json().id;
      const race = await Promise.all(
        [task, journal].map((c) => send({ ...c, key: key(), id: third })),
      );
      assert.deepEqual(race.map((r) => r.statusCode).sort(), [200, 409]);
      assert.equal(
        (await a.call("tasks")).json().length +
          (await a.call("journal")).json().entries.length,
        3,
      );
      assert.equal(
        (
          await db.query(
            "SELECT id FROM inbox_items WHERE body IS NULL AND target_id IS NOT NULL",
          )
        ).rows.length,
        3,
      );
      for (const sql of ["SELECT * FROM mcp_audit", "SELECT * FROM receipts"]) {
        const log = JSON.stringify((await db.query(sql)).rows);
        assert.ok(
          !log.includes("synthetic private") && !log.includes(edit.text),
        );
      }
      await app.close();
      db = open();
      app = await server(db);
      const back = client(app);
      for (const [k, v] of a.cookies) back.cookies.set(k, v);
      await back.call("auth/me");
      await back.call("auth/csrf");
      assert.deepEqual(
        (await back.call("inbox", task)).json(),
        replay[0].json(),
      );
      assert.deepEqual((await back.call("inbox")).json(), []);
    },
  );
}
