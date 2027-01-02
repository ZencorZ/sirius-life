import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID as key } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { embedded } from "./database";
import { fixture } from "./fixture";
import { migrate } from "./migrations";
import { server } from "./server";
import { client } from "./accounts";
import { issue, secret } from "./tokens";
import { HabitService, habitScopes } from "./habit-service";
import { registerHabits } from "./habit-tools";
import type { Actor } from "./task-service";
import {
  habitCreated,
  habitDay,
  habitHistory,
  habitStreak,
  habitView,
  localDay,
  recurringTaskCreated,
  recurringOwnerOccurrencePage,
} from "@life/contracts";
const shift = (day: string, n: number) =>
  new Date(Date.parse(day + "T00:00:00Z") + n * 86400000)
    .toISOString()
    .slice(0, 10);
for (const mode of ["embedded", "postgres"]) {
  if (mode === "postgres" && !process.env.LIFE_PG_PASSWORD) continue;
  test(
    "Habits " +
      mode +
      ": authenticated REST and scoped MCP SDK share one service",
    async (t) => {
      const f = mode === "postgres" ? await fixture() : undefined,
        db = f?.open() ?? embedded();
      await migrate(db);
      const codeA = await issue(db, "habit_adapter_a"),
        codeB = await issue(db, "habit_adapter_b"),
        app = await server(db);
      t.after(async () => {
        await app.close();
        await f?.drop();
      });
      const signup = async (login: string, token: string) => {
        const c = client(app);
        await c.call("auth/csrf");
        assert.equal(
          (await c.call("auth/register", { login, password: secret(), token }))
            .statusCode,
          204,
        );
        await c.call("auth/csrf");
        const me = (await c.call("auth/me")).json();
        return { c, owner: me.id as string };
      };
      const a = await signup("habit_adapter_a", codeA),
        b = await signup("habit_adapter_b", codeB);
      const today = localDay(new Date(), "UTC"),
        d = (n: number) => shift(today, n);
      const create = {
        action: "create_habit",
        key: key(),
        title: "Synthetic habit title",
        time_zone: "UTC",
        rule: {
          frequency: "daily",
          start_day: d(-4),
          end: { type: "count", count: 3 },
        },
      };
      const anon = client(app);
      await anon.call("auth/csrf");
      assert.equal((await anon.call("habits", create)).statusCode, 401);
      assert.equal(
        (await a.c.call("habits", create, { "x-csrf-token": "" })).statusCode,
        403,
      );
      assert.equal(
        (await a.c.call("habits", create, { "x-session-id": key() }))
          .statusCode,
        401,
      );
      assert.equal(
        (
          await a.c.call("habits", create, {
            origin: "https://example.invalid",
          })
        ).statusCode,
        403,
      );
      assert.equal(
        (await a.c.call("habits", { ...create, owner_id: b.owner })).statusCode,
        400,
      );
      const made = await a.c.call("habits", create, { "x-dev-user": "B" });
      assert.equal(made.statusCode, 200);
      const h = habitCreated.parse(made.json());
      const read = {
        action: "list_history",
        habit_id: h.habit_id,
        from_day: d(-4),
        through_day: d(0),
      };
      assert.equal((await b.c.call("habits", read)).statusCode, 404);
      assert.equal(
        habitHistory.parse((await a.c.call("habits", read)).json()).days.length,
        3,
      );
      const grant = async (owner: string, scopes: string[]) => {
        const id = key();
        await db.query(
          "INSERT INTO mcp_grants(id,owner_id,client,scopes,expires,interaction_hash) VALUES($1,$2,'synthetic',$3::text[],now()+interval '1 hour',$4)",
          [id, owner, scopes, key()],
        );
        return {
          owner,
          client: "synthetic",
          grant: id,
          permissions: scopes,
        } satisfies Actor;
      };
      const actor = await grant(a.owner, [...habitScopes]),
        readActor = await grant(a.owner, [habitScopes[0]]),
        writeActor = await grant(a.owner, [habitScopes[1]]),
        foreign = await grant(b.owner, [...habitScopes]),
        legacy = await grant(a.owner, ["tasks:read", "tasks:write"]);
      const connect = async (actor: Actor) => {
        const mcp = new McpServer({ name: "habit-test", version: "1.0" }),
          sdk = new Client({ name: "habit-client", version: "1.0" });
        registerHabits(mcp, actor, new HabitService(db));
        const [c, s] = InMemoryTransport.createLinkedPair();
        await mcp.connect(s);
        await sdk.connect(c);
        t.after(async () => {
          await sdk.close();
          await mcp.close();
        });
        return sdk;
      };
      const sdk = await connect(actor),
        ro = await connect(readActor),
        wo = await connect(writeActor),
        other = await connect(foreign),
        old = await connect(legacy),
        forged = await connect({ ...readActor, permissions: [habitScopes[1]] });
      assert.equal((await sdk.listTools()).tools.length, 12);
      assert.equal((await ro.listTools()).tools.length, 5);
      assert.equal((await wo.listTools()).tools.length, 7);
      assert.equal((await old.listTools()).tools.length, 0);
      const env = process.env.NODE_ENV;
      try {
        process.env.NODE_ENV = "production";
        const closed = await connect(actor);
        assert.equal((await closed.listTools()).tools.length, 0);
      } finally {
        if (env === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = env;
      }
      const call = (sdk: Client, name: string, args: Record<string, unknown>) =>
        sdk.callTool({ name: "habits_" + name, arguments: args });
      const plain = (c: Record<string, unknown>) => {
        const { action, ...rest } = c;
        return rest;
      };
      const err = async (
        sdk: Client,
        name: string,
        args: Record<string, unknown>,
        message?: string,
      ) => {
        let r;
        try {
          r = await call(sdk, name, args);
        } catch (error) {
          if (message) throw error;
          return;
        }
        assert.equal(r.isError, true);
        if (message) assert.ok(JSON.stringify(r.content).includes(message));
      };
      assert.deepEqual(
        (await call(sdk, "create_habit", plain(create))).structuredContent,
        h,
      );
      const alias = {
        ...create,
        key: key(),
        title: "Synthetic alias",
        time_zone: "US/Eastern",
      };
      const aliased = habitCreated.parse(
        (await call(wo, "create_habit", plain(alias))).structuredContent,
      );
      assert.deepEqual(
        (
          await a.c.call("habits", { ...alias, time_zone: "America/New_York" })
        ).json(),
        aliased,
      );
      assert.equal(
        habitView.parse(
          (await call(ro, "get_habit", { habit_id: aliased.habit_id }))
            .structuredContent,
        ).time_zone,
        "America/New_York",
      );
      await err(ro, "create_habit", plain({ ...create, key: key() }));
      await err(wo, "get_habit", { habit_id: h.habit_id });
      await err(other, "get_habit", { habit_id: h.habit_id }, "NOT_FOUND");
      await err(
        forged,
        "create_habit",
        plain({ ...create, key: key() }),
        "FORBIDDEN",
      );
      assert.deepEqual(
        habitHistory.parse(
          (await call(ro, "list_history", plain(read))).structuredContent,
        ),
        habitHistory.parse((await a.c.call("habits", read)).json()),
      );
      const op = (
        day: string,
        action: string,
        day_version = 0,
        request = key(),
      ) => ({ ...h, day, day_version, key: request, action });
      const mark = op(d(-4), "mark_day");
      const same = await Promise.all([
        a.c.call("habits", mark),
        call(sdk, "mark_day", plain(mark)),
      ]);
      assert.equal(same[0].statusCode, 200);
      assert.deepEqual(same[0].json(), same[1].structuredContent);
      const done = habitDay.parse(same[0].json());
      assert.equal(done.day_version, 1);
      assert.ok(done.completed_at);
      const reopen = habitDay.parse(
        (await call(wo, "reopen_day", plain(op(d(-4), "reopen_day", 1))))
          .structuredContent,
      );
      assert.equal(reopen.completed_at, null);
      assert.equal(reopen.day_version, 2);
      habitDay.parse(
        (await a.c.call("habits", op(d(-4), "mark_day", 2))).json(),
      );
      const skip = habitDay.parse(
        (await a.c.call("habits", op(d(-3), "skip_day"))).json(),
      );
      assert.equal(skip.skipped, true);
      assert.equal(skip.completed_at, null);
      const restore = habitDay.parse(
        (await call(sdk, "restore_day", plain(op(d(-3), "restore_day", 1))))
          .structuredContent,
      );
      assert.equal(restore.skipped, false);
      habitDay.parse(
        (await call(wo, "mark_day", plain(op(d(-3), "mark_day", 2))))
          .structuredContent,
      );
      const one = op(d(-2), "mark_day"),
        two = op(d(-2), "mark_day");
      const race = await Promise.all([
        a.c.call("habits", one),
        call(sdk, "mark_day", plain(two)),
      ]);
      assert.equal(
        Number(race[0].statusCode === 200) + Number(race[1].isError !== true),
        1,
      );
      if (race[0].statusCode !== 200) assert.equal(race[0].statusCode, 409);
      else assert.ok(JSON.stringify(race[1].content).includes("CONFLICT"));
      const extra = habitDay.parse(
        (await call(sdk, "add_day", plain(op(d(-1), "add_day"))))
          .structuredContent,
      );
      assert.equal(extra.added, true);
      assert.equal(extra.completed_at, null);
      const edit = {
        ...h,
        action: "edit_habit",
        key: key(),
        effective_from: d(2),
        title: "Synthetic changed habit",
        details: null,
        mode: "active",
        rule: { frequency: "daily", start_day: d(2), end: { type: "never" } },
      };
      const revised = habitCreated.parse(
        (await call(sdk, "edit_habit", plain(edit))).structuredContent,
      );
      assert.equal(revised.habit_version, 2);
      assert.deepEqual((await a.c.call("habits", edit)).json(), revised);
      assert.equal(
        (await a.c.call("habits", op(d(-1), "mark_day", 1))).statusCode,
        409,
      );
      const saved = habitDay.parse(
        (
          await a.c.call("habits", { ...op(d(-1), "mark_day", 1), ...revised })
        ).json(),
      );
      assert.equal(saved.title, create.title);
      assert.ok(saved.completed_at);
      assert.deepEqual(
        (await call(sdk, "mark_day", plain(mark))).structuredContent,
        done,
      ); // historical receipt unchanged after edit
      const future = { ...op(d(7), "mark_day"), ...revised };
      await err(sdk, "mark_day", plain(future), "CONFLICT");
      assert.equal((await a.c.call("habits", future)).statusCode, 409);
      assert.equal(
        habitView.parse(
          (
            await a.c.call("habits", {
              action: "get_habit",
              habit_id: h.habit_id,
            })
          ).json(),
        ).habit_version,
        2,
      );
      const long = habitCreated.parse(
        (
          await a.c.call("habits", {
            action: "create_habit",
            key: key(),
            title: "Synthetic long history",
            time_zone: "UTC",
            rule: {
              frequency: "daily",
              start_day: "2000-01-01",
              end: { type: "count", count: 1 },
            },
          })
        ).json(),
      );
      const chunk = habitStreak.parse(
        (await call(ro, "streak_chunk", { habit_id: long.habit_id }))
          .structuredContent,
      );
      assert.ok(chunk.next_through_day);
      assert.equal(chunk.complete, false);
      const cont = {
        habit_id: long.habit_id,
        through_day: chunk.next_through_day,
        snapshot: chunk.snapshot,
      };
      assert.deepEqual(
        (await call(ro, "streak_chunk", cont)).structuredContent,
        (await a.c.call("habits", { ...cont, action: "streak_chunk" })).json(),
      );
      await err(
        ro,
        "streak_chunk",
        { habit_id: long.habit_id, through_day: chunk.next_through_day },
        "INVALID_INPUT",
      );
      habitDay.parse(
        (
          await call(wo, "mark_day", {
            ...long,
            key: key(),
            day: "2000-01-01",
            day_version: 0,
          })
        ).structuredContent,
      );
      await err(ro, "streak_chunk", cont, "CONFLICT");
      assert.equal(
        (await a.c.call("habits", { ...cont, action: "streak_chunk" }))
          .statusCode,
        409,
      );
      const planResponse = await a.c.call("recurring-tasks", {
        action: "create_series",
        key: key(),
        title: "Calendar plan",
        show_on_calendar: true,
        rule: { frequency: "daily", start_day: d(0) },
      });
      const plan = recurringTaskCreated.parse(planResponse.json());
      const cal = recurringOwnerOccurrencePage.parse(
        (
          await a.c.call("recurring-tasks", {
            action: "list_owner_occurrences",
            from_day: d(0),
            through_day: d(0),
            calendar_only: true,
          })
        ).json(),
      );
      assert.deepEqual(
        cal.occurrences.map((x) => x.series_id),
        [plan.series_id],
      );
      const shared = key();
      const collide = await Promise.all([
        a.c.call("habits", {
          ...create,
          key: shared,
          title: "Synthetic conflict habit",
        }),
        a.c.call("recurring-tasks", {
          action: "create_series",
          key: shared,
          title: "Synthetic conflict task",
          rule: { frequency: "daily", start_day: d(0) },
        }),
      ]);
      assert.deepEqual(collide.map((x) => x.statusCode).sort(), [200, 409]);
      for (const table of ["tasks", "completions", "journal_entries"]) {
        assert.equal(
          Number(
            (
              await db.query<{ n: string }>(
                `SELECT count(*) AS n FROM ${table}`,
              )
            ).rows[0].n,
          ),
          0,
        );
      }
      assert.equal(
        Number(
          (
            await db.query<{ n: string }>(
              "SELECT count(*) AS n FROM habit_day_states WHERE day>$1",
              [today],
            )
          ).rows[0].n,
        ),
        0,
      );
      assert.equal(
        (await b.c.call("access", { action: "revoke", id: actor.grant }))
          .statusCode,
        409,
      );
      assert.notEqual(
        (await call(sdk, "get_habit", { habit_id: h.habit_id })).isError,
        true,
      );
      assert.equal(
        (await a.c.call("access", { action: "revoke", id: actor.grant }))
          .statusCode,
        200,
      );
      await err(sdk, "get_habit", { habit_id: h.habit_id }, "FORBIDDEN");
      await db.query("UPDATE mcp_grants SET expires=now() WHERE id=$1", [
        readActor.grant,
      ]);
      await err(ro, "get_habit", { habit_id: h.habit_id }, "FORBIDDEN");
      const audit = JSON.stringify(
        (await db.query("SELECT * FROM mcp_audit")).rows,
      );
      assert.ok(
        audit.includes("habit_mark_day") &&
          audit.includes("forbidden") &&
          !audit.includes(create.title) &&
          !audit.includes(edit.title),
      );
    },
  );
}
