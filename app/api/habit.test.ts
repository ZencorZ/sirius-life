import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { embedded, postgres, type Database, type Sql } from "./database";
import { migrate } from "./migrations";
import { seedApp005, seedApp006, seedApp007 } from "./test-fixture-data";
import { HabitService } from "./habit-service";
import { RecurringTaskService } from "./recurring-task-service";
import { list } from "./domain";
import {
  habitCreated,
  habitDay,
  habitHistory,
  habitOwnerHistory,
  habitStreak,
  habitView,
  recurringTaskCreated,
  recurringOwnerOccurrencePage,
} from "@life/contracts";
const key = randomUUID;
const sha = (v: string) => createHash("sha256").update(v).digest("hex");
const sqlFile = async (name: string) =>
  (await readFile(new URL(name, import.meta.url), "utf8")).replaceAll(
    "\r\n",
    "\n",
  );
async function fresh(mode: string) {
  if (mode === "postgres") {
    const schema = "test_" + key().replaceAll("-", "");
    const admin = postgres();
    try {
      await admin.query("CREATE SCHEMA " + schema);
    } finally {
      await admin.close();
    }
    return {
      open: () => postgres(schema),
      async drop() {
        const db = postgres();
        try {
          await db.query("DROP SCHEMA " + schema + " CASCADE");
        } finally {
          await db.close();
        }
      },
    };
  }
  const dir = await mkdtemp(join(tmpdir(), "life-habit-test-"));
  return {
    open: () => embedded(join(dir, "data")),
    drop: () => rm(dir, { recursive: true, force: true }),
  };
}
async function old(db: Database, n: number) {
  const name = String(n).padStart(3, "0") + ".sql",
    sql = await sqlFile("./" + name);
  await db.transaction(async (tx) => {
    await tx.exec(sql);
    await tx.query("INSERT INTO schema_migrations(name,digest) VALUES($1,$2)", [
      name,
      sha(sql),
    ]);
  });
}
async function tables(db: Sql) {
  return (
    await db.query<{ tablename: string }>(
      'SELECT tablename FROM pg_tables WHERE schemaname=current_schema() ORDER BY tablename COLLATE "C"',
    )
  ).rows.map((x) => x.tablename);
}
async function snapshot(db: Sql, ts: string[], after = false) {
  const result = [];
  for (const t of ts) {
    const filter =
      after && t === "schema_migrations" ? "WHERE name NOT IN ('009.sql','010.sql','011.sql')" : "";
    const rows = (
      await db.query<{ row: string }>(
        `SELECT to_jsonb(t)::text AS row FROM ${t} t ${filter} ORDER BY to_jsonb(t)::text COLLATE "C"`,
      )
    ).rows;
    assert.ok(rows.length, t);
    result.push([t, rows.length, sha(rows.map((r) => r.row).join("\n"))]);
  }
  return result;
}
async function count(
  db: Sql,
  t:
    | "habits"
    | "habit_revisions"
    | "habit_day_states"
    | "account_preferences"
    | "finance_accounts" | "finance_events" | "finance_postings"
    | "tasks"
    | "completions"
    | "journal_entries",
) {
  return Number(
    (await db.query<{ n: string | number }>("SELECT count(*) AS n FROM " + t))
      .rows[0].n,
  );
}
const daily = (start_day: string) => ({
  frequency: "daily",
  start_day,
  end: { type: "never" },
});
for (const mode of ["embedded", "postgres"]) {
  if (mode === "postgres" && !process.env.LIFE_PG_PASSWORD) continue;
  test(
    "Habits " + mode + ": populated 008 -> 011 preserves every old table",
    async (t) => {
      const f = await fresh(mode),
        db = f.open();
      t.after(async () => {
        await db.close();
        await f.drop();
      });
      await db.exec(
        "CREATE TABLE schema_migrations(name text PRIMARY KEY,digest text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())",
      );
      for (let i = 1; i <= 5; i++) await old(db, i);
      const fixtureData = await seedApp005(db);
      await old(db, 6);
      await seedApp006(db);
      await old(db, 7);
      await seedApp007(db, fixtureData);
      await old(db, 8);
      const beforeTables = await tables(db);
      assert.equal(beforeTables.length, 19);
      const before = await snapshot(db, beforeTables);
      await assert.rejects(migrate(db, true), /migrate:pg/);
      assert.deepEqual(await tables(db), beforeTables);
      await migrate(db);
      await migrate(db);
      await migrate(db, true);
      assert.deepEqual(
        await tables(db),
        [
          ...beforeTables,
          "account_preferences",
          "finance_accounts", "finance_events", "finance_postings",
          "habits",
          "habit_revisions",
          "habit_day_states",
        ].sort(),
      );
      assert.deepEqual(await snapshot(db, beforeTables, true), before);
      assert.deepEqual(
        (await db.query<{ name: string }>("SELECT name FROM schema_migrations ORDER BY name")).rows.map((r) => r.name),
        ["001.sql","002.sql","003.sql","004.sql","005.sql","006.sql","007.sql","008.sql","009.sql","010.sql","011.sql"],
      );
      for (const n of [
        "habits",
        "habit_revisions",
        "habit_day_states",
        "account_preferences",
        "finance_accounts", "finance_events", "finance_postings",
      ] as const)
        assert.equal(await count(db, n), 0);
    },
  );
  test(
    "Habits " +
      mode +
      ": explicit marks, exceptions, local today, tenancy, replay and calendar exclusion",
    async (t) => {
      const f = await fresh(mode);
      let db = f.open();
      t.after(async () => {
        await db.close();
        await f.drop();
      });
      await migrate(db);
      const a = key(),
        b = key();
      await db.query(
        "INSERT INTO users(id,login,password_hash) VALUES($1,'habit_a','synthetic'),($2,'habit_b','synthetic')",
        [a, b],
      );
      let now = new Date("2026-03-08T04:59:00Z"),
        s = new HabitService(db, () => now);
      const create = {
        action: "create_habit",
        key: key(),
        title: "Read",
        time_zone: "America/New_York",
        rule: daily("2026-03-04"),
      };
      const h = habitCreated.parse(await s.run(a, create));
      assert.deepEqual(await s.run(a, create), h);
      assert.equal(await s.run(a, { ...create, title: "Other" }), 409);
      assert.equal(
        await s.run(b, { action: "get_habit", habit_id: h.habit_id }),
        404,
      );
      assert.equal(
        habitView.parse(
          await s.run(a, { action: "get_habit", habit_id: h.habit_id }),
        ).today,
        "2026-03-07",
      );
      const op = (
        day: string,
        action: string,
        day_version = 0,
        request = key(),
      ) => ({ action, day, day_version, key: request, ...h });
      const mark4 = op("2026-03-04", "mark_day");
      const concurrent = await Promise.all([s.run(a, mark4), s.run(a, mark4)]);
      assert.deepEqual(concurrent[0], concurrent[1]);
      assert.equal(habitDay.parse(concurrent[0]).day_version, 1);
      assert.equal(await s.run(a, op("2026-03-04", "mark_day")), 409);
      assert.equal(await s.run(b, op("2026-03-04", "mark_day")), 404);
      habitDay.parse(await s.run(a, op("2026-03-05", "skip_day")));
      habitDay.parse(await s.run(a, op("2026-03-06", "mark_day")));
      const streak = () =>
        s.run(a, { action: "streak_chunk", habit_id: h.habit_id });
      assert.equal(habitStreak.parse(await streak()).count, 2); // unfinished today preserves; intentional skip preserves
      assert.equal(await s.run(a, op("2026-03-08", "mark_day")), 409);
      assert.equal(await count(db, "habit_day_states"), 3);
      const restore = habitDay.parse(
        await s.run(a, op("2026-03-05", "restore_day", 1)),
      );
      assert.equal(restore.skipped, false);
      assert.equal(habitStreak.parse(await streak()).count, 1); // restored past day was missed
      habitDay.parse(await s.run(a, op("2026-03-05", "skip_day", 2)));
      assert.equal(habitStreak.parse(await streak()).count, 2);
      const mark7 = op("2026-03-07", "mark_day");
      const done7 = habitDay.parse(await s.run(a, mark7));
      assert.equal(done7.completed_at, now.toISOString());
      assert.equal(habitStreak.parse(await streak()).count, 3);
      now = new Date("2026-03-08T05:00:00Z");
      assert.equal(
        habitView.parse(
          await s.run(a, { action: "get_habit", habit_id: h.habit_id }),
        ).today,
        "2026-03-08",
      );
      habitDay.parse(await s.run(a, op("2026-03-08", "mark_day")));
      assert.equal(habitStreak.parse(await streak()).count, 4);
      now = new Date("2026-03-08T08:30:00Z");
      assert.equal(
        habitView.parse(
          await s.run(a, { action: "get_habit", habit_id: h.habit_id }),
        ).today,
        "2026-03-08",
      ); // DST transition same date
      const reopened = habitDay.parse(
        await s.run(a, op("2026-03-08", "reopen_day", 1)),
      );
      assert.equal(reopened.completed_at, null);
      assert.equal(reopened.day_version, 2);
      assert.equal(habitStreak.parse(await streak()).count, 3);
      assert.equal(await s.run(a, op("2026-03-08", "mark_day")), 409);
      assert.deepEqual(await s.run(a, mark7), done7);
      const before = habitHistory.parse(
        await s.run(a, {
          action: "list_history",
          habit_id: h.habit_id,
          from_day: "2026-03-04",
          through_day: "2026-03-09",
        }),
      );
      assert.deepEqual(
        before.days.map((x) => x.status),
        ["done", "skipped", "done", "done", "pending", "upcoming"],
      );
      assert.equal(
        await s.run(a, {
          action: "list_owner_history",
          from_day: "2026-01-01",
          through_day: "2026-02-01",
        }),
        400,
      );
      assert.equal(
        habitOwnerHistory.parse(
          await s.run(b, {
            action: "list_owner_history",
            from_day: "2026-03-04",
            through_day: "2026-03-09",
          }),
        ).habits.length,
        0,
      );
      assert.equal(
        habitOwnerHistory.parse(
          await s.run(a, {
            action: "list_owner_history",
            from_day: "2026-03-04",
            through_day: "2026-03-09",
          }),
        ).habits.length,
        1,
      );
      assert.equal(await count(db, "tasks"), 0);
      assert.equal(await count(db, "completions"), 0);
      assert.equal(await count(db, "journal_entries"), 0);
      assert.deepEqual(await list(db, a), []);
      const r = new RecurringTaskService(db);
      const plan = recurringTaskCreated.parse(
        await r.run(a, {
          action: "create_series",
          key: key(),
          title: "Calendar plan",
          show_on_calendar: true,
          rule: daily("2026-03-08"),
        }),
      );
      const cal = recurringOwnerOccurrencePage.parse(
        await r.run(a, {
          action: "list_owner_occurrences",
          from_day: "2026-03-08",
          through_day: "2026-03-08",
          calendar_only: true,
        }),
      );
      assert.deepEqual(
        cal.occurrences.map((x) => x.series_id),
        [plan.series_id],
      );
      assert.equal(
        await r.run(a, {
          action: "create_series",
          key: create.key,
          title: "Wrong receipt",
          rule: daily("2026-03-08"),
        }),
        409,
      );
      await db.close();
      db = f.open();
      s = new HabitService(db, () => now);
      assert.deepEqual(
        habitHistory.parse(
          await s.run(a, {
            action: "list_history",
            habit_id: h.habit_id,
            from_day: "2026-03-04",
            through_day: "2026-03-09",
          }),
        ),
        before,
      );
      await db.query("UPDATE users SET active=false WHERE id=$1", [a]);
      assert.equal(
        await s.run(a, { action: "get_habit", habit_id: h.habit_id }),
        403,
      );
    },
  );
  test(
    "Habits " +
      mode +
      ": weekly/monthly revisions, pause/archive, extra days, bounded streak",
    async (t) => {
      const f = await fresh(mode),
        db = f.open();
      t.after(async () => {
        await db.close();
        await f.drop();
      });
      await migrate(db);
      const owner = key();
      await db.query(
        "INSERT INTO users(id,login,password_hash) VALUES($1,'habit_schedule','synthetic')",
        [owner],
      );
      let now = new Date("2024-02-29T12:00:00Z"),
        s = new HabitService(db, () => now);
      const create = async (title: string, rule: object) =>
        habitCreated.parse(
          await s.run(owner, {
            action: "create_habit",
            key: key(),
            title,
            time_zone: "UTC",
            rule,
          }),
        );
      let h = await create("Monthly", {
        frequency: "monthly",
        start_day: "2024-01-31",
        month_days: [29, 30, 31],
        end: { type: "never" },
      });
      const hist = (from_day: string, through_day: string) =>
        s.run(owner, {
          action: "list_history",
          habit_id: h.habit_id,
          from_day,
          through_day,
        });
      assert.deepEqual(
        habitHistory
          .parse(await hist("2024-01-31", "2024-03-31"))
          .days.map((x) => x.day),
        ["2024-01-31", "2024-02-29", "2024-03-29", "2024-03-30", "2024-03-31"],
      );
      const change = (day: string, action: string, day_version = 0) =>
        s.run(owner, { ...h, key: key(), day, action, day_version });
      habitDay.parse(await change("2024-01-31", "mark_day"));
      habitDay.parse(await change("2024-02-29", "mark_day"));
      const rule = daily("2024-03-01");
      const edit = (effective_from: string, mode: string) =>
        s.run(owner, {
          ...h,
          key: key(),
          action: "edit_habit",
          effective_from,
          title: "Revised",
          details: null,
          mode,
          rule,
        });
      assert.equal(await edit("2024-02-28", "active"), 409);
      h = habitCreated.parse(await edit("2024-03-01", "paused"));
      assert.equal(
        habitView.parse(
          await s.run(owner, { action: "get_habit", habit_id: h.habit_id }),
        ).today_mode,
        "active",
      );
      now = new Date("2024-03-02T12:00:00Z");
      assert.equal(
        habitView.parse(
          await s.run(owner, { action: "get_habit", habit_id: h.habit_id }),
        ).today_mode,
        "paused",
      );
      assert.equal(
        habitStreak.parse(
          await s.run(owner, { action: "streak_chunk", habit_id: h.habit_id }),
        ).count,
        2,
      );
      assert.equal(
        habitHistory.parse(await hist("2024-03-01", "2024-03-04")).days.length,
        0,
      );
      h = habitCreated.parse(await edit("2024-03-04", "active"));
      assert.equal(
        habitView.parse(
          await s.run(owner, { action: "get_habit", habit_id: h.habit_id }),
        ).today_mode,
        "paused",
      );
      now = new Date("2024-03-05T12:00:00Z");
      habitDay.parse(await change("2024-03-04", "mark_day"));
      habitDay.parse(await change("2024-03-05", "mark_day"));
      assert.equal(
        habitStreak.parse(
          await s.run(owner, { action: "streak_chunk", habit_id: h.habit_id }),
        ).count,
        4,
      );
      h = habitCreated.parse(await edit("2024-03-05", "archived"));
      assert.equal(
        habitHistory
          .parse(await hist("2024-01-31", "2024-03-10"))
          .days.filter((x) => x.status === "done").length,
        4,
      );
      assert.equal(
        habitHistory.parse(await hist("2024-03-06", "2024-03-10")).days.length,
        0,
      );
      let w = await create("Weekly", {
        frequency: "weekly",
        start_day: "2024-03-04",
        weekdays: [1, 3],
        end: { type: "count", count: 2 },
      });
      now = new Date("2024-03-08T12:00:00Z");
      const wx = (day: string, action: string, day_version = 0) =>
        s.run(owner, { ...w, key: key(), day, action, day_version });
      habitDay.parse(await wx("2024-03-04", "mark_day"));
      habitDay.parse(await wx("2024-03-06", "mark_day"));
      assert.equal(
        habitStreak.parse(
          await s.run(owner, { action: "streak_chunk", habit_id: w.habit_id }),
        ).count,
        2,
      );
      assert.equal(await wx("2024-03-04", "add_day"), 409);
      assert.equal(await wx("2024-03-03", "add_day"), 404);
      const extra = habitDay.parse(await wx("2024-03-08", "add_day"));
      assert.equal(extra.added, true);
      assert.equal(extra.completed_at, null);
      habitDay.parse(await wx("2024-03-08", "mark_day", 1));
      assert.equal(
        habitStreak.parse(
          await s.run(owner, { action: "streak_chunk", habit_id: w.habit_id }),
        ).count,
        3,
      );
      const long = await create("Long", {
        frequency: "daily",
        start_day: "2000-01-01",
        end: { type: "count", count: 1 },
      });
      const chunk = habitStreak.parse(
        await s.run(owner, { action: "streak_chunk", habit_id: long.habit_id }),
      );
      assert.equal(chunk.complete, false);
      assert.ok(chunk.next_through_day);
      assert.equal(chunk.count, 0);
      const continuation = {
        action: "streak_chunk",
        habit_id: long.habit_id,
        through_day: chunk.next_through_day,
        snapshot: chunk.snapshot,
      };
      const next = habitStreak.parse(await s.run(owner, continuation));
      assert.deepEqual(await s.run(owner, continuation), next);
      const longMark = {
        ...long,
        action: "mark_day",
        key: key(),
        day: "2000-01-01",
        day_version: 0,
      };
      const longDone = habitDay.parse(await s.run(owner, longMark));
      assert.equal(await s.run(owner, continuation), 409);
      const freshChunk = habitStreak.parse(
        await s.run(owner, { action: "streak_chunk", habit_id: long.habit_id }),
      );
      assert.notEqual(
        freshChunk.snapshot.state_epoch,
        chunk.snapshot.state_epoch,
      );
      assert.deepEqual(await s.run(owner, longMark), longDone); // replay does not advance epoch
      const continued = { ...continuation, snapshot: freshChunk.snapshot };
      assert.equal(
        await s.run(owner, {
          ...continued,
          snapshot: { ...freshChunk.snapshot, state_epoch: "bad" },
        }),
        400,
      );
      assert.equal(
        await s.run(owner, { ...continued, through_day: "2024-03-09" }),
        400,
      );
      assert.equal(
        habitStreak.parse(await s.run(owner, continued)).snapshot.state_epoch,
        freshChunk.snapshot.state_epoch,
      );
      now = new Date("2024-03-09T12:00:00Z");
      assert.equal(await s.run(owner, continued), 409); // local day change invalidates continuation
      assert.equal(
        await s.run(owner, {
          action: "streak_chunk",
          habit_id: w.habit_id,
          through_day: "2024-03-09",
        }),
        400,
      );
      assert.equal(
        await s.run(owner, {
          action: "create_habit",
          key: key(),
          title: "Bad zone",
          time_zone: "+05:00",
          rule: daily("2024-03-01"),
        }),
        400,
      );
      const saved = process.env.NODE_ENV;
      try {
        process.env.NODE_ENV = "production";
        assert.equal(
          await s.run(owner, { action: "get_habit", habit_id: w.habit_id }),
          403,
        );
      } finally {
        if (saved === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = saved;
      }
    },
  );
}
