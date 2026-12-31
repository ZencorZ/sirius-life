import { dropFinanceFixture } from "./finance-test-fixture";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID as key } from "node:crypto";
import { embedded } from "./database";
import { fixture } from "./fixture";
import { client, invites } from "./accounts";
import { secret } from "./tokens";
import { server } from "./server";
import { migrate } from "./migrations";
import type { Snapshot } from "@life/contracts";
for (const mode of ["embedded", "postgres"]) {
  if (mode === "postgres" && !process.env.LIFE_PG_PASSWORD) continue;
  test(
    "Journal " +
      mode +
      " migration, race, versioned mood, tenant, deletion and restart",
    async (t) => {
      const file = ".tools/test-" + key();
      const pg = mode === "postgres" ? await fixture() : undefined;
      const open = () => (pg ? pg.open() : embedded(file));
      const codes = await invites(open(), ["bravo", "alpha"]);
      let db = open();
      await dropFinanceFixture(db);
      await db.exec(
        "DROP TABLE account_preferences,habit_day_states,habit_revisions,habits,task_occurrence_states,task_series_revisions,task_series,journal_proposals,journal_moods,journal_entries; DELETE FROM schema_migrations WHERE name>='004.sql'",
      );
      const owner = key();
      await db.query(
        "INSERT INTO users(id,login,password_hash) VALUES($1,'legacy','unused')",
        [owner],
      );
      await db.query(
        "INSERT INTO mcp_grants VALUES('legacy',$1,'sirius-local',ARRAY['tasks:read'],now()+interval '1 hour',NULL,'test')",
        [owner],
      );
      await migrate(db);
      await migrate(db, true);
      assert.equal(
        Number((await db.query<{ n: string | number }>("SELECT count(*) AS n FROM account_preferences")).rows[0].n),
        0,
      );
      assert.deepEqual(
        (await db.query("select scopes from mcp_grants")).rows[0].scopes,
        ["tasks:read"],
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
      const send = (c: object) => a.call("journal", c);
      const read = async () => (await a.call("journal")).json() as Snapshot;
      const day = "2026-04-11",
        next = "2026-04-12";
      const create = {
        action: "create",
        text: "Synthetic journal",
        day,
        key: key(),
        mark: { mood: 0, moodVersion: 0 },
      };

      const source = "2026-05-01",
        destination = "2026-05-02";
      const add = async (marked = false) =>
        (
          await send({
            ...create,
            day: source,
            key: key(),
            mark: marked ? { mood: 4, moodVersion: 0 } : undefined,
          })
        ).json().id;
      const prepare = async (id: string) => ({
        action: "approve",
        target: "journal",
        id: (
          await send({ action: "propose_delete", id, version: 1, key: key() })
        ).json().proposal,
      });
      const sourceMark = async () =>
        (await read()).marks.find((m) => m.day === source);
      const one = await add(true),
        two = await add();
      await b.call("journal", { ...create, day: source, key: key() });
      assert.equal(
        (await a.call("access", await prepare(one))).statusCode,
        200,
      );
      assert.deepEqual(await sourceMark(), {
        day: source,
        mood: 4,
        moodVersion: 1,
      });
      const last = await prepare(two);
      assert.equal((await a.call("access", last)).statusCode, 200);
      assert.equal((await a.call("access", last)).statusCode, 409);
      assert.deepEqual(await sourceMark(), {
        day: source,
        mood: null,
        moodVersion: 2,
      });
      assert.equal((await b.call("journal")).json().entries[0].mood, 0);
      await b.call("access", {
        action: "approve",
        target: "journal",
        id: (
          await b.call("journal", {
            action: "propose_delete",
            id: (await b.call("journal")).json().entries[0].id,
            version: 1,
            key: key(),
          })
        ).json().proposal,
      });
      const mood = (moodVersion: number) =>
        send({ action: "mood", day: source, moodVersion, mood: 4, key: key() });
      assert.equal((await mood(1)).statusCode, 409);
      assert.equal((await mood(2)).statusCode, 200);
      const three = await add(),
        four = await add();
      const move = {
        action: "edit",
        id: three,
        day: destination,
        version: 1,
        key: key(),
        mark: { mood: 2, moodVersion: 0 },
      };
      const approval = await prepare(four);
      const results = await Promise.all([
        send(move),
        a.call("access", approval),
      ]);
      assert.ok(results.every((r) => r.statusCode === 200));
      assert.equal((await send(move)).statusCode, 200);
      assert.deepEqual(await sourceMark(), {
        day: source,
        mood: null,
        moodVersion: 4,
      });
      assert.equal(
        (await read()).marks.find((m) => m.day === destination)?.mood,
        2,
      );
      const moved = await send({
        action: "edit",
        id: three,
        day: source,
        version: 2,
        key: key(),
      });
      assert.equal(moved.statusCode, 200);
      assert.deepEqual(
        (await read()).marks.find((m) => m.day === destination),
        { day: destination, mood: null, moodVersion: 2 },
      );
      const cleanup = (
        await send({
          action: "propose_delete",
          id: three,
          version: 3,
          key: key(),
        })
      ).json();
      await a.call("access", {
        action: "approve",
        target: "journal",
        id: cleanup.proposal,
      });
      for (const bad of [
        { text: " " },
        { day: undefined },
        { time: "24:00" },
        { day: "2025-02-29" },
        { owner_id: owner },
        { category: "invented" },
      ])
        assert.equal((await send({ ...create, ...bad })).statusCode, 400);
      const race = await Promise.all([send(create), send(create)]);
      assert.ok(race.every((r) => r.statusCode === 200));
      const id = race[0].json().id;
      assert.equal(id, race[1].json().id);
      assert.equal(
        (await send({ ...create, text: "duplicate" })).statusCode,
        409,
      );
      assert.equal((await read()).entries[0].time, null);
      assert.equal((await read()).entries[0].title, null);
      assert.equal((await b.call("journal")).json().entries.length, 0);
      const edit = {
        action: "edit",
        id,
        version: 1,
        text: "different",
        key: key(),
      };
      assert.equal((await b.call("journal", edit)).statusCode, 404);
      assert.equal(
        (await send({ ...create, key: key(), time: "11:45", mark: undefined }))
          .statusCode,
        200,
      );
      const changes = await Promise.all(
        [1, 4].map((mood) =>
          send({ action: "mood", day, mood, moodVersion: 1, key: key() }),
        ),
      );
      assert.deepEqual(changes.map((r) => r.statusCode).sort(), [200, 409]);
      const rows = (await read()).entries;
      assert.equal(rows.length, 2);
      assert.equal(rows[0].mood, rows[1].mood);
      assert.equal(
        (await send({ ...edit, mark: { mood: 3, moodVersion: 1 } })).statusCode,
        409,
      );
      assert.ok((await read()).entries.every((e) => e.text === create.text));
      assert.equal(
        (await send({ ...edit, day: next, mark: { mood: 3, moodVersion: 0 } }))
          .statusCode,
        200,
      );
      assert.equal((await send({ ...edit, key: key() })).statusCode, 409);
      const proposal = { action: "propose_delete", id, version: 2, key: key() };
      const action = {
        action: "approve",
        id: (await send(proposal)).json().proposal,
        target: "journal",
      };
      assert.equal((await b.call("access", action)).statusCode, 409);
      assert.equal(
        (await a.call("access", { ...action, target: "task" })).statusCode,
        409,
      );
      await send({ ...edit, key: key(), version: 2, text: "Revised" });
      assert.equal((await a.call("access", action)).statusCode, 409);
      await app.close();
      db = open();
      app = await server(db);
      const back = client(app);
      for (const [k, v] of a.cookies) back.cookies.set(k, v);
      await back.call("auth/me");
      await back.call("auth/csrf");
      const data: Snapshot = (await back.call("journal")).json();
      assert.equal(data.entries.length, 2);
      assert.equal(data.entries[0].day, next);
      assert.equal(data.entries[0].mood, 3);
      assert.equal(data.entries[0].version, 3);
      assert.equal(data.entries[0].time, null);
      assert.equal(data.entries[1].time, "11:45");
      const p = (
        await back.call("journal", { ...proposal, key: key(), version: 3 })
      ).json().proposal;
      assert.equal(
        (await back.call("access", { ...action, id: p })).statusCode,
        200,
      );
      assert.equal(
        (await back.call("access", { ...action, id: p })).statusCode,
        409,
      );
      assert.equal((await back.call("journal", create)).json().id, id);
      assert.equal((await back.call("journal")).json().entries.length, 1);
      assert.ok(
        !JSON.stringify(
          (await db.query("select * from mcp_audit")).rows,
        ).includes(create.text),
      );
    },
  );
}
