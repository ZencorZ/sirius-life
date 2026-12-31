import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  recurringTaskCreated,
  recurringTaskOccurrence,
  recurringTaskOccurrencePage,
  recurringTaskSeries,
  recurringTaskSeriesPage,
} from "@life/contracts";
import { embedded, postgres, type Database, type Sql } from "./database";
import { migrate } from "./migrations";
import { seedApp005, seedApp006 } from "./test-fixture-data";
import { RecurringTaskService } from "./recurring-task-service";
import { TaskService, type Actor } from "./task-service";

const oldTables = [
  "auth_audit",
  "auth_limits",
  "auth_tokens",
  "completions",
  "inbox_items",
  "journal_entries",
  "journal_moods",
  "journal_proposals",
  "mcp_audit",
  "mcp_grants",
  "mcp_proposals",
  "receipts",
  "schema_migrations",
  "sessions",
  "tasks",
  "users",
];
const key = randomUUID;
const day = "2026-01-01";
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
      async remove() {
        const db = postgres();
        try {
          await db.query("DROP SCHEMA " + schema + " CASCADE");
        } finally {
          await db.close();
        }
      },
    };
  }
  const folder = await mkdtemp(join(tmpdir(), "life-recurring-test-"));
  return {
    open: () => embedded(join(folder, "data")),
    remove: () => rm(folder, { recursive: true, force: true }),
  };
}
async function count(
  db: Sql,
  table:
    | "task_series"
    | "task_occurrence_states"
    | "account_preferences"
    | "finance_accounts" | "finance_events" | "finance_postings"
    | "tasks"
    | "completions"
    | "journal_entries",
) {
  return Number(
    (
      await db.query<{ n: number | string }>(
        "SELECT count(*) AS n FROM " + table,
      )
    ).rows[0].n,
  );
}
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
async function applyOld(db: Database, index: number) {
  const name = String(index).padStart(3, "0") + ".sql";
  const sql = await sqlFile("./" + name);
  await db.transaction(async (tx) => {
    await tx.exec(sql);
    await tx.query("INSERT INTO schema_migrations(name,digest) VALUES($1,$2)", [
      name,
      sha(sql),
    ]);
  });
}
async function oldSnapshot(db: Sql, upgraded = false) {
  const result = [];
  for (const table of oldTables) {
    const filter =
      table === "schema_migrations" && upgraded
        ? "WHERE name NOT IN ('007.sql','008.sql','009.sql','010.sql','011.sql')"
        : "";
    const rows = (
      await db.query<{ row: string }>(
        `SELECT to_jsonb(t)::text AS row FROM ${table} t ${filter} ORDER BY to_jsonb(t)::text COLLATE "C"`,
      )
    ).rows;
    assert.ok(rows.length, table + " must be populated");
    result.push([table, rows.length, sha(rows.map((r) => r.row).join("\n"))]);
  }
  return result;
}

for (const mode of ["embedded", "postgres"]) {
  if (mode === "postgres" && !process.env.LIFE_PG_PASSWORD) continue;
  test(
    "Recurring tasks " +
      mode +
      ": true populated 006 -> 011 preserves all old tables",
    async (t) => {
      const fixture = await fresh(mode);
      const db = fixture.open();
      t.after(async () => {
        await db.close();
        await fixture.remove();
      });
      await db.exec(
        "CREATE TABLE schema_migrations(name text PRIMARY KEY,digest text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())",
      );
      for (let i = 1; i <= 5; i++) await applyOld(db, i);
      await seedApp005(db);
      await applyOld(db, 6);
      await seedApp006(db);
      const tables = async () =>
        (
          await db.query<{ tablename: string }>(
            'SELECT tablename FROM pg_tables WHERE schemaname=current_schema() ORDER BY tablename COLLATE "C"',
          )
        ).rows.map((r) => r.tablename);
      assert.deepEqual(await tables(), oldTables);
      const snapshot = await oldSnapshot(db);
      await assert.rejects(migrate(db, true), /migrate:pg/);
      assert.deepEqual(await tables(), oldTables);
      await migrate(db);
      await migrate(db);
      await migrate(db, true);
      assert.deepEqual(
        await tables(),
        [
          ...oldTables,
          "account_preferences",
          "finance_accounts", "finance_events", "finance_postings",
          "task_occurrence_states",
          "task_series",
          "task_series_revisions",
          "habits",
          "habit_revisions",
          "habit_day_states",
        ].sort(),
      );
      assert.deepEqual(await oldSnapshot(db, true), snapshot);
      assert.equal(await count(db, "task_series"), 0);
      assert.equal(await count(db, "task_occurrence_states"), 0);
      assert.equal(await count(db, "account_preferences"), 0);
      for (const table of ["finance_accounts","finance_events","finance_postings"] as const) assert.equal(await count(db,table),0);
      assert.deepEqual(
        (
          await db.query<{ name: string }>(
            "SELECT name FROM schema_migrations ORDER BY name",
          )
        ).rows.map((r) => r.name),
        [
          "001.sql",
          "002.sql",
          "003.sql",
          "004.sql",
          "005.sql",
          "006.sql",
          "007.sql",
          "008.sql",
          "009.sql",
          "010.sql",
          "011.sql",
        ],
      );
      assert.equal(await count(db, "tasks"), 2);
      assert.equal(await count(db, "completions"), 2);
    },
  );

  test(
    "Recurring tasks " +
      mode +
      ": bounded real occurrence state, replay, restart and owner scopes",
    async (t) => {
      const fixture = await fresh(mode);
      let db = fixture.open();
      let peer: Database | undefined;
      t.after(async () => {
        await peer?.close();
        await db.close();
        await fixture.remove();
      });
      await migrate(db);
      if (mode === "postgres") peer = fixture.open();
      const a = key(),
        b = key(),
        inactive = key();
      await db.query(
        "INSERT INTO users(id,login,password_hash,active) VALUES($1,'recurrence_a','synthetic',true),($2,'recurrence_b','synthetic',true),($3,'recurrence_inactive','synthetic',false)",
        [a, b, inactive],
      );
      let service = new RecurringTaskService(db);
      const other = new RecurringTaskService(peer ?? db);
      const create = {
        action: "create_series",
        key: key(),
        title: "Синтетическая задача ' $1",
        details: "Synthetic details",
        rule: { frequency: "daily", start_day: day },
      };
      const originalEnv = process.env.NODE_ENV;
      try {
        process.env.NODE_ENV = "production";
        assert.equal(await service.run(a, create), 403);
      } finally {
        if (originalEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = originalEnv;
      }
      assert.equal(await count(db, "task_series"), 0);
      const replay = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          (i % 2 ? other : service).run(a, {
            ...create,
            key: i % 2 ? create.key.toUpperCase() : create.key,
          }),
        ),
      );
      const series = recurringTaskCreated.parse(replay[0]);
      assert.ok(
        replay.every((r) => JSON.stringify(r) === JSON.stringify(series)),
      );
      assert.equal(await count(db, "task_series"), 1);
      assert.equal(await count(db, "task_occurrence_states"), 0);
      assert.equal(
        await service.run(a, { ...create, title: "different" }),
        409,
      );
      assert.equal(await service.run(inactive, create), 403);
      assert.equal(await service.run(a, { ...create, owner_id: b }), 400);
      assert.equal(await service.run(a, { ...create, title: "x\0y" }), 400);
      assert.equal(await service.run(a, { ...create, details: "\ud800" }), 400);
      assert.equal(
        await service.run(b, {
          action: "get_series",
          series_id: series.series_id,
        }),
        404,
      );
      const page = async (
        owner: string,
        series_id: string,
        from_day: string,
        through_day: string,
      ) =>
        recurringTaskOccurrencePage.parse(
          await service.run(owner, {
            action: "list_occurrences",
            series_id,
            from_day,
            through_day,
          }),
        );
      const first = await page(a, series.series_id, day, "2026-04-15");
      assert.equal(first.series.show_on_calendar, false);
      assert.equal(first.occurrences.length, 105);
      assert.equal(first.occurrences[12].original_day, "2026-01-13");
      assert.equal(first.occurrences[99].original_day, "2026-04-10");
      assert.ok(
        first.occurrences.every(
          (o) => o.occurrence_version === 0 && o.completed_at === null,
        ),
      );
      assert.equal(await count(db, "task_occurrence_states"), 0);
      assert.equal(await count(db, "tasks"), 0);
      assert.equal(await count(db, "completions"), 0);
      assert.equal(await count(db, "journal_entries"), 0);
      for (const range of [
        { from_day: day, through_day: "2040-01-01" },
        { from_day: "2026-02-01", through_day: day },
        { from_day: "2026-02-29", through_day: "2026-03-01" },
      ])
        assert.equal(
          await service.run(a, {
            action: "list_occurrences",
            series_id: series.series_id,
            ...range,
          }),
          400,
        );
      assert.equal(
        await service.run(b, {
          action: "list_occurrences",
          series_id: series.series_id,
          from_day: day,
          through_day: day,
        }),
        404,
      );
      const weekly = recurringTaskCreated.parse(
        await service.run(a, {
          ...create,
          key: key(),
          title: "Synthetic weekly",
          show_on_calendar: true,
          rule: {
            frequency: "weekly",
            start_day: "2026-01-08",
            weekdays: [1, 3, 5],
            end: { type: "count", count: 13 },
          },
        }),
      );
      const weeks = await page(a, weekly.series_id, day, "2026-12-31");
      assert.equal(weeks.occurrences.length, 13);
      assert.equal(weeks.occurrences[0].original_day, "2026-01-09");
      assert.equal(weeks.occurrences.at(-1)?.original_day, "2026-02-06");
      assert.equal(weeks.series.show_on_calendar, true);
      const monthly = recurringTaskCreated.parse(
        await service.run(a, {
          ...create,
          key: key(),
          title: "Synthetic monthly",
          rule: {
            frequency: "monthly",
            start_day: "2024-01-31",
            month_days: [31],
            end: { type: "count", count: 100 },
          },
        }),
      );
      const months = await page(
        a,
        monthly.series_id,
        "2024-01-01",
        "2032-12-31",
      );
      assert.equal(months.occurrences.length, 100);
      assert.equal(months.occurrences[1].original_day, "2024-02-29");
      assert.equal(months.occurrences[13].original_day, "2025-02-28");
      assert.equal(months.occurrences.at(-1)?.original_day, "2032-04-30");
      const dedup = recurringTaskCreated.parse(
        await service.run(a, {
          ...create,
          key: key(),
          title: "Monthly clamped",
          rule: {
            frequency: "monthly",
            start_day: "2025-02-01",
            month_days: [29, 30, 31],
            end: { type: "count", count: 1 },
          },
        }),
      );
      assert.deepEqual(
        (
          await page(a, dedup.series_id, "2025-02-01", "2025-04-30")
        ).occurrences.map((x) => x.original_day),
        ["2025-02-28"],
      );
      assert.equal(await count(db, "task_occurrence_states"), 0);
      const list0 = recurringTaskSeriesPage.parse(
        await service.run(a, { action: "list_series", limit: 2 }),
      );
      const list1 = recurringTaskSeriesPage.parse(
        await service.run(a, { action: "list_series", limit: 2, offset: 2 }),
      );
      assert.equal(list0.series.length, 2);
      assert.equal(list0.more, true);
      assert.equal(list1.series.length, 2);
      assert.equal(list1.more, false);
      assert.equal(
        new Set([...list0.series, ...list1.series].map((s) => s.series_id))
          .size,
        4,
      );
      assert.deepEqual(await service.run(b, { action: "list_series" }), {
        series: [],
        more: false,
      });

      const complete = {
        action: "complete_occurrence",
        key: key(),
        ...series,
        original_day: "2026-01-13",
        occurrence_version: 0,
      };
      assert.equal(
        await service.run(a, {
          ...complete,
          action: "reopen_occurrence",
          key: key(),
        }),
        409,
      );
      assert.equal(
        await service.run(a, { ...complete, series_version: 2, key: key() }),
        409,
      );
      assert.equal(
        await service.run(a, {
          ...complete,
          ...weekly,
          original_day: "2026-01-10",
          key: key(),
        }),
        404,
      );
      assert.equal(
        await service.run(a, {
          ...complete,
          ...weekly,
          original_day: "2026-02-09",
          key: key(),
        }),
        404,
      );
      assert.equal(await service.run(b, complete), 404);
      const raceInputs = [complete, { ...complete, key: key() }];
      const race = await Promise.all([
        service.run(a, raceInputs[0]),
        other.run(a, raceInputs[1]),
      ]);
      const won = race.findIndex((r) => typeof r !== "number");
      assert.ok(won >= 0);
      assert.equal(race[1 - won], 409);
      const completed = recurringTaskOccurrence.parse(race[won]);
      assert.equal(completed.occurrence_version, 1);
      assert.ok(completed.completed_at);
      assert.deepEqual(await service.run(a, raceInputs[won]), completed);
      assert.deepEqual(
        await service.run(a, {
          ...raceInputs[won],
          key: raceInputs[won].key.toUpperCase(),
          series_id: series.series_id.toUpperCase(),
        }),
        completed,
      );
      assert.equal(
        await service.run(a, {
          ...raceInputs[won],
          original_day: "2026-01-14",
        }),
        409,
      );
      assert.equal(
        await service.run(a, {
          ...complete,
          key: key(),
          occurrence_version: 1,
        }),
        409,
      );
      assert.equal(await count(db, "task_occurrence_states"), 1);
      const afterComplete = await page(
        a,
        series.series_id,
        "2026-01-12",
        "2026-01-14",
      );
      assert.deepEqual(
        afterComplete.occurrences.map((o) => o.occurrence_version),
        [0, 1, 0],
      );
      assert.deepEqual(afterComplete.occurrences[1], completed);
      const reopen = {
        ...complete,
        action: "reopen_occurrence",
        key: key(),
        occurrence_version: 1,
      };
      const reopened = recurringTaskOccurrence.parse(
        await service.run(a, reopen),
      );
      assert.equal(reopened.occurrence_version, 2);
      assert.equal(reopened.completed_at, null);
      assert.deepEqual(await service.run(a, reopen), reopened);
      assert.equal(await count(db, "task_occurrence_states"), 1);
      assert.equal(await service.run(a, { ...complete, key: key() }), 409);
      assert.deepEqual(await service.run(a, raceInputs[won]), completed); // receipt replay is not a new write
      assert.deepEqual(
        (
          await page(
            a,
            series.series_id,
            complete.original_day,
            complete.original_day,
          )
        ).occurrences,
        [reopened],
      );
      const recomplete = { ...complete, key: key(), occurrence_version: 2 };
      const sameKey = await Promise.all([
        service.run(a, recomplete),
        other.run(a, recomplete),
      ]);
      const saved = recurringTaskOccurrence.parse(sameKey[0]);
      assert.equal(saved.occurrence_version, 3);
      assert.ok(saved.completed_at);
      assert.deepEqual(sameKey[1], saved);

      // Inject a failure at the receipt insertion after the occurrence state
      // was written. The outer service transaction must roll both back.
      const fault: Database = {
        ...db,
        transaction<T>(work: (tx: Sql) => Promise<T>) {
          return db.transaction((tx) =>
            work({
              ...tx,
              query<T extends object>(sql: string, params?: unknown[]) {
                if (sql.startsWith("INSERT INTO receipts"))
                  throw Error("synthetic receipt failure");
                return tx.query<T>(sql, params);
              },
            }),
          );
        },
      };
      const interrupted = {
        ...complete,
        key: key(),
        original_day: "2026-01-14",
      };
      await assert.rejects(
        new RecurringTaskService(fault).run(a, interrupted),
        /synthetic receipt failure/,
      );
      assert.equal(
        (
          await page(
            a,
            series.series_id,
            interrupted.original_day,
            interrupted.original_day,
          )
        ).occurrences[0].occurrence_version,
        0,
      );
      assert.equal(
        (
          await db.query(
            "SELECT 1 FROM receipts WHERE owner_id=$1 AND key=$2",
            [a, interrupted.key],
          )
        ).rows.length,
        0,
      );
      const recovered = recurringTaskOccurrence.parse(
        await service.run(a, interrupted),
      );
      assert.equal(recovered.occurrence_version, 1);

      // Shared receipt namespace with legacy one-off tasks; no conversion.
      const legacyKey = key();
      const legacyCommand = {
        action: "create" as const,
        title: "Legacy task",
        day,
        show_on_calendar: true,
      };
      const legacy = await new TaskService(db).write(
        a,
        legacyKey,
        legacyCommand,
      );
      assert.equal(await service.run(a, { ...create, key: legacyKey }), 409);
      assert.deepEqual(
        await new TaskService(db).write(a, legacyKey, legacyCommand),
        legacy,
      );
      assert.equal(
        await new TaskService(db).write(a, create.key, legacyCommand),
        409,
      );
      assert.equal(await count(db, "tasks"), 1);
      assert.equal(await count(db, "completions"), 0);
      assert.equal(await count(db, "journal_entries"), 0);

      // Same key is a separate namespace for a different owner.
      const independent = recurringTaskCreated.parse(
        await service.run(b, create),
      );
      assert.notEqual(independent.series_id, series.series_id);
      // Composite FK blocks accidental cross-owner state. Deliberate synthetic
      // same UUID across owners is supported and isolated by all queries.
      await assert.rejects(
        db.query(
          "INSERT INTO task_occurrence_states(owner_id,series_id,original_day,version,revision,display_day) VALUES($1,$2,$3,1,1,$3)",
          [b, series.series_id, day],
        ),
      );
      await db.query(
        "INSERT INTO task_series(owner_id,id,title,rule) VALUES($1,$2,'Same series ID, B',$3::jsonb)",
        [
          b,
          series.series_id,
          JSON.stringify({ ...create.rule, end: { type: "never" } }),
        ],
      );
      await db.query(
        "INSERT INTO task_series_revisions(owner_id,series_id,revision,from_day,title,rule) VALUES($1,$2,1,$3,'Same series ID, B',$4::jsonb)",
        [
          b,
          series.series_id,
          day,
          JSON.stringify({ ...create.rule, end: { type: "never" } }),
        ],
      );
      assert.equal(
        recurringTaskSeries.parse(
          await service.run(b, {
            action: "get_series",
            series_id: series.series_id,
          }),
        ).title,
        "Same series ID, B",
      );
      const bcomplete = recurringTaskOccurrence.parse(
        await service.run(b, complete),
      );
      assert.equal(bcomplete.occurrence_version, 1);
      assert.equal(
        (
          await page(
            a,
            series.series_id,
            complete.original_day,
            complete.original_day,
          )
        ).occurrences[0].occurrence_version,
        3,
      );
      assert.equal(
        (
          await page(
            b,
            series.series_id,
            complete.original_day,
            complete.original_day,
          )
        ).occurrences[0].occurrence_version,
        1,
      );

      // Internal MCP service adapter rechecks both live and token scopes
      // before reading or replaying a receipt. No tools are exposed yet.
      const grant = "recurrence-synthetic-grant";
      await db.query(
        "INSERT INTO mcp_grants(id,owner_id,client,scopes,expires,interaction_hash) VALUES($1,$2,'synthetic',ARRAY['tasks:read','tasks:write'],now()+interval '1 hour','recurrence-synthetic-hash')",
        [grant, a],
      );
      const actor: Actor = {
        owner: a,
        client: "synthetic",
        grant,
        permissions: ["tasks:read", "tasks:write"],
      };
      const readOp = { action: "get_series", series_id: series.series_id };
      assert.equal(
        recurringTaskSeries.parse(await service.run(actor, readOp)).series_id,
        series.series_id,
      );
      assert.equal(
        await service.run({ ...actor, permissions: ["tasks:write"] }, readOp),
        403,
      );
      assert.equal(await service.run({ ...actor, owner: b }, readOp), 403);
      assert.equal(
        await service.run({ ...actor, client: "wrong" }, readOp),
        403,
      );
      const mcpChange = { ...complete, key: key(), original_day: "2026-01-15" };
      assert.equal(
        await service.run({ ...actor, permissions: ["tasks:read"] }, mcpChange),
        403,
      );
      const mcpSaved = recurringTaskOccurrence.parse(
        await service.run(actor, mcpChange),
      );
      assert.deepEqual(await service.run(actor, mcpChange), mcpSaved);
      await db.query(
        "UPDATE mcp_grants SET scopes=ARRAY['tasks:read'] WHERE id=$1",
        [grant],
      );
      assert.equal(await service.run(actor, mcpChange), 403);
      await db.query(
        "UPDATE mcp_grants SET expires=now()-interval '1 minute',scopes=ARRAY['tasks:read','tasks:write'] WHERE id=$1",
        [grant],
      );
      assert.equal(await service.run(actor, readOp), 403);
      await db.query(
        "UPDATE mcp_grants SET expires=now()+interval '1 hour',revoked=now() WHERE id=$1",
        [grant],
      );
      assert.equal(await service.run(actor, mcpChange), 403);
      assert.equal(await service.run(actor, readOp), 403);
      assert.ok(
        (
          await db.query(
            "SELECT 1 FROM mcp_audit WHERE owner_id=$1 AND action='recurrence_complete_occurrence' AND outcome='ok' AND object_id=$2",
            [a, series.series_id],
          )
        ).rows.length >= 1,
      );

      if (peer) {
        await peer.close();
        peer = undefined;
      }
      await db.close();
      db = fixture.open();
      await migrate(db, true);
      service = new RecurringTaskService(db);
      assert.deepEqual(
        (
          await page(
            a,
            series.series_id,
            complete.original_day,
            complete.original_day,
          )
        ).occurrences,
        [saved],
      );
      assert.deepEqual(await service.run(a, recomplete), saved);
      assert.deepEqual(
        (
          await page(
            a,
            series.series_id,
            interrupted.original_day,
            interrupted.original_day,
          )
        ).occurrences,
        [recovered],
      );
      assert.equal(await count(db, "tasks"), 1);
      assert.equal(await count(db, "completions"), 0);
      assert.equal(await count(db, "journal_entries"), 0);
    },
  );
}

for (const mode of ["embedded", "postgres"]) {
  if (mode === "postgres" && !process.env.LIFE_PG_PASSWORD) continue;
  test(
    "Recurring tasks " +
      mode +
      ": true 007 -> 011 preserves old occurrence and receipt",
    async (t) => {
      const f = await fresh(mode),
        db = f.open();
      t.after(async () => {
        await db.close();
        await f.remove();
      });
      await db.exec(
        "CREATE TABLE schema_migrations(name text PRIMARY KEY,digest text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())",
      );
      for (let i = 1; i <= 7; i++) await applyOld(db, i);
      const owner = key(),
        id = key(),
        receiptKey = key();
      await db.query(
        "INSERT INTO users(id,login,password_hash) VALUES($1,'revision_legacy','synthetic')",
        [owner],
      );
      const rule = {
        frequency: "daily",
        start_day: day,
        end: { type: "never" },
      };
      await db.query(
        "INSERT INTO task_series(owner_id,id,title,details,show_on_calendar,rule) VALUES($1,$2,'Old title','Old details',true,$3::jsonb)",
        [owner, id, JSON.stringify(rule)],
      );
      const oldTime = "2026-01-02T18:30:00.123Z";
      await db.query(
        "INSERT INTO task_occurrence_states(owner_id,series_id,original_day,version,completed_at) VALUES($1,$2,$3,1,$4)",
        [owner, id, day, oldTime],
      );
      const command = {
        series_id: id,
        series_version: 1,
        original_day: day,
        occurrence_version: 0,
        key: receiptKey,
        action: "complete_occurrence",
      };
      const oldReceipt = {
        series_id: id,
        series_version: 1,
        original_day: day,
        occurrence_version: 1,
        completed_at: oldTime,
      };
      const hash = sha(JSON.stringify(["recurring_task", command]));
      await db.query(
        "INSERT INTO receipts(owner_id,key,payload,result) VALUES($1,$2,$3,$4)",
        [owner, receiptKey, JSON.stringify(hash), JSON.stringify(oldReceipt)],
      );
      const before = (await db.query("SELECT payload,result FROM receipts"))
        .rows;
      await assert.rejects(migrate(db, true), /migrate:pg/);
      await migrate(db);
      await migrate(db);
      await migrate(db, true);
      assert.equal(await count(db, "account_preferences"), 0);
      for (const table of ["finance_accounts","finance_events","finance_postings"] as const) assert.equal(await count(db,table),0);
      assert.deepEqual(
        (await db.query("SELECT payload,result FROM receipts")).rows,
        before,
      );
      const s = new RecurringTaskService(db);
      const replay = recurringTaskOccurrence.parse(await s.run(owner, command));
      assert.equal(replay.completed_at, oldTime);
      assert.equal(replay.original_day, day);
      assert.equal(replay.series_revision, 1);
      assert.equal(replay.title, "Old title");
      const edit = recurringTaskCreated.parse(
        await s.run(owner, {
          action: "edit_series",
          key: key(),
          series_id: id,
          series_version: 1,
          effective_from: day,
          title: "New title",
          details: null,
          show_on_calendar: false,
          rule: {
            frequency: "monthly",
            start_day: "2026-01-31",
            month_days: [31],
          },
        }),
      );
      assert.equal(edit.series_version, 2);
      assert.deepEqual(await s.run(owner, command), replay);
      const page = recurringTaskOccurrencePage.parse(
        await s.run(owner, {
          action: "list_occurrences",
          series_id: id,
          from_day: day,
          through_day: "2026-01-31",
        }),
      );
      assert.equal(page.occurrences.length, 2);
      assert.equal(page.occurrences[0].title, "Old title");
      assert.equal(page.occurrences[0].completed_at, oldTime);
      assert.equal(page.occurrences[0].series_version, 2);
      assert.equal(page.occurrences[1].title, "New title");
      assert.deepEqual(
        (
          await db.query("SELECT payload,result FROM receipts WHERE key=$1", [
            receiptKey,
          ])
        ).rows,
        before,
      );
    },
  );

  test(
    "Recurring tasks " +
      mode +
      ": revision edits, exceptions, stable dates and owner calendar projection",
    async (t) => {
      const f = await fresh(mode),
        db = f.open();
      t.after(async () => {
        await db.close();
        await f.remove();
      });
      await migrate(db);
      const a = key(),
        b = key();
      await db.query(
        "INSERT INTO users(id,login,password_hash) VALUES($1,'revision_a','synthetic'),($2,'revision_b','synthetic')",
        [a, b],
      );
      const s = new RecurringTaskService(db);
      const original = recurringTaskCreated.parse(
        await s.run(a, {
          action: "create_series",
          key: key(),
          title: "Old daily",
          details: "Old details",
          rule: { frequency: "daily", start_day: day },
        }),
      );
      const op = (
        action: string,
        original_day: string,
        occurrence_version: number,
        extra: object = {},
      ) => ({
        ...original,
        action,
        key: key(),
        original_day,
        occurrence_version,
        ...extra,
      });
      const done = recurringTaskOccurrence.parse(
        await s.run(a, op("complete_occurrence", "2026-01-02", 0)),
      );
      const moved = recurringTaskOccurrence.parse(
        await s.run(
          a,
          op("edit_occurrence", "2026-01-03", 0, {
            display_day: "2026-01-10",
            title: "Moved",
            details: null,
            show_on_calendar: true,
          }),
        ),
      );
      assert.equal(moved.original_day, "2026-01-03");
      assert.equal(moved.display_day, "2026-01-10");
      assert.equal(moved.details, null);
      assert.equal(moved.completed_at, null);
      const cancelled = recurringTaskOccurrence.parse(
        await s.run(a, op("cancel_occurrence", "2026-01-04", 0)),
      );
      assert.equal(cancelled.cancelled, true);
      assert.equal(
        await s.run(a, op("complete_occurrence", "2026-01-04", 1)),
        409,
      );
      assert.equal(
        await s.run(a, op("cancel_occurrence", "2026-01-02", 1)),
        409,
      );
      const editCommand = {
        action: "edit_series",
        key: key(),
        ...original,
        effective_from: "2026-01-05",
        title: "New Monday",
        details: null,
        show_on_calendar: true,
        rule: { frequency: "weekly", start_day: "2026-01-05", weekdays: [1] },
      };
      const edited = recurringTaskCreated.parse(await s.run(a, editCommand));
      assert.equal(edited.series_version, 2);
      assert.deepEqual(await s.run(a, editCommand), edited);
      assert.equal(await s.run(a, { ...editCommand, key: key() }), 409);
      assert.equal(
        await s.run(b, { ...editCommand, key: key(), series_version: 2 }),
        404,
      );
      assert.equal(
        await s.run(a, op("complete_occurrence", "2026-01-12", 0)),
        409,
      );
      const read = async (
        from_day: string,
        through_day: string,
        include_cancelled = false,
      ) =>
        recurringTaskOccurrencePage.parse(
          await s.run(a, {
            action: "list_occurrences",
            series_id: original.series_id,
            from_day,
            through_day,
            include_cancelled,
          }),
        ).occurrences;
      const items = await read(day, "2026-01-12");
      assert.deepEqual(
        items.map((o) => [o.original_day, o.display_day, o.title]),
        [
          [day, day, "Old daily"],
          ["2026-01-02", "2026-01-02", "Old daily"],
          ["2026-01-05", "2026-01-05", "New Monday"],
          ["2026-01-03", "2026-01-10", "Moved"],
          ["2026-01-12", "2026-01-12", "New Monday"],
        ],
      );
      assert.equal(items[1].completed_at, done.completed_at);
      assert.equal(
        (await read("2026-01-04", "2026-01-04", true))[0].cancelled,
        true,
      );
      assert.equal((await read("2026-01-03", "2026-01-03")).length, 0);
      assert.deepEqual(
        (await read("2026-01-10", "2026-01-10")).map((o) => o.original_day),
        ["2026-01-03"],
      );
      const calendar = await s.run(a, {
        action: "list_owner_occurrences",
        from_day: day,
        through_day: "2026-01-12",
        calendar_only: true,
      });
      assert.ok(typeof calendar === "object" && "occurrences" in calendar);
      assert.deepEqual(
        calendar.occurrences.map((o) => o.original_day),
        ["2026-01-05", "2026-01-03", "2026-01-12"],
      );
      assert.deepEqual(
        await s.run(b, {
          action: "list_owner_occurrences",
          from_day: day,
          through_day: "2026-01-12",
        }),
        { occurrences: [], more_series: false },
      );
      assert.equal(
        await s.run(a, {
          action: "list_owner_occurrences",
          from_day: day,
          through_day: "2026-02-01",
        }),
        400,
      );
      const all = recurringTaskCreated.parse(
        await s.run(a, {
          ...editCommand,
          key: key(),
          series_version: 2,
          effective_from: day,
          title: "New monthly",
          rule: {
            frequency: "monthly",
            start_day: "2026-01-31",
            month_days: [31],
            end: { type: "count", count: 1 },
          },
        }),
      );
      assert.equal(all.series_version, 3);
      const after = await read(day, "2026-01-31");
      assert.deepEqual(
        after.map((o) => o.original_day),
        ["2026-01-02", "2026-01-03", "2026-01-31"],
      );
      assert.equal(after[0].completed_at, done.completed_at);
      const reopened = recurringTaskOccurrence.parse(
        await s.run(
          a,
          op("reopen_occurrence", "2026-01-02", 1, { series_version: 3 }),
        ),
      );
      assert.equal(reopened.completed_at, null);
      assert.equal(reopened.series_revision, 1);
      const reset = recurringTaskOccurrence.parse(
        await s.run(
          a,
          op("reset_occurrence", "2026-01-03", 1, { series_version: 3 }),
        ),
      );
      assert.equal(reset.display_day, "2026-01-03");
      assert.equal(reset.title, "Old daily");
      assert.equal(reset.series_revision, 1);
      const restored = recurringTaskOccurrence.parse(
        await s.run(
          a,
          op("restore_occurrence", "2026-01-04", 1, { series_version: 3 }),
        ),
      );
      assert.equal(restored.cancelled, false);
      const addedCommand = op("add_occurrence", "2026-03-02", 0, {
        series_version: 3,
        title: "Explicit extra date",
      });
      const extra = recurringTaskOccurrence.parse(await s.run(a, addedCommand));
      assert.equal(extra.added, true);
      assert.equal(extra.completed_at, null);
      assert.deepEqual(await s.run(a, addedCommand), extra);
      assert.equal(
        await s.run(
          a,
          op("add_occurrence", "2026-01-31", 0, { series_version: 3 }),
        ),
        409,
      );
      assert.equal(
        await s.run(
          a,
          op("add_occurrence", "2026-01-01", 0, { series_version: 3 }),
        ),
        404,
      );
      assert.deepEqual(await read("2026-03-02", "2026-03-02"), [extra]);
      const next = recurringTaskCreated.parse(
        await s.run(a, {
          ...editCommand,
          key: key(),
          series_version: 3,
          effective_from: "2026-03-02",
          title: "New daily",
          rule: { frequency: "daily", start_day: "2026-03-02" },
        }),
      );
      const overlap = await read("2026-03-02", "2026-03-02");
      assert.equal(overlap.length, 1);
      assert.equal(overlap[0].added, true);
      assert.equal(overlap[0].series_version, next.series_version);
      assert.equal(await count(db, "task_occurrence_states"), 4);
      assert.equal(await count(db, "tasks"), 0);
      assert.equal(await count(db, "completions"), 0);
      assert.equal(await count(db, "journal_entries"), 0);
    },
  );
}
