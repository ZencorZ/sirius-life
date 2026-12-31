import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  listOccurrenceDays,
  recurringTaskCreated,
  recurringTaskOccurrence,
  recurringTaskOperation,
  recurringTaskSeries,
  type RecurringTaskCreated,
  type RecurringTaskOccurrence,
  type RecurringTaskOccurrencePage,
  type RecurringTaskSeries,
  type RecurringTaskSeriesPage,
} from "@life/contracts";
import { authorized, record, scopes, type Actor } from "./task-service";
import type { Database, Sql } from "./database";
import { digest } from "./tokens";

// The same personal-task scopes; no new implicit privileges.
type Operation = z.output<typeof recurringTaskOperation>;
type Change = Extract<Operation, { key: string }>;
type Mutation = RecurringTaskCreated | RecurringTaskOccurrence;
type Outcome =
  | Mutation
  | RecurringTaskSeries
  | RecurringTaskSeriesPage
  | RecurringTaskOccurrencePage
  | 400
  | 403
  | 404
  | 409;
type State = {
  original_day: string;
  version: number;
  completed_at: Date | string | null;
};
const MAX_VERSION = 2147483647;
const selectFields =
  "id AS series_id,version AS series_version,title,details,show_on_calendar,rule";

export const recurringTaskScope = (action: Operation["action"]) =>
  action === "list_series" ||
  action === "get_series" ||
  action === "list_occurrences"
    ? scopes[0]
    : scopes[1];

async function getSeries(tx: Sql, owner: string, id: string, lock = false) {
  const row = (
    await tx.query(
      "SELECT " +
        selectFields +
        " FROM task_series WHERE owner_id=$1 AND id=$2" +
        (lock ? " FOR UPDATE" : ""),
      [owner, id],
    )
  ).rows[0];
  return row ? recurringTaskSeries.parse(row) : undefined;
}
async function pageSeries(
  tx: Sql,
  owner: string,
  op: Extract<Operation, { action: "list_series" }>,
): Promise<RecurringTaskSeriesPage> {
  const rows = (
    await tx.query(
      "SELECT " +
        selectFields +
        " FROM task_series WHERE owner_id=$1 ORDER BY id LIMIT $2 OFFSET $3",
      [owner, op.limit + 1, op.offset],
    )
  ).rows;
  return {
    series: rows
      .slice(0, op.limit)
      .map((row) => recurringTaskSeries.parse(row)),
    more: rows.length > op.limit,
  };
}
function occurrence(
  series: RecurringTaskSeries,
  day: string,
  state?: State,
): RecurringTaskOccurrence {
  return recurringTaskOccurrence.parse({
    series_id: series.series_id,
    series_version: series.series_version,
    original_day: day,
    occurrence_version: state?.version ?? 0,
    completed_at:
      state?.completed_at == null
        ? null
        : new Date(state.completed_at).toISOString(),
  });
}
async function pageOccurrences(
  tx: Sql,
  owner: string,
  op: Extract<Operation, { action: "list_occurrences" }>,
): Promise<RecurringTaskOccurrencePage | 404> {
  const series = await getSeries(tx, owner, op.series_id);
  if (!series) return 404;
  const days = listOccurrenceDays(series.rule, {
    from_day: op.from_day,
    through_day: op.through_day,
  });
  const states = (
    await tx.query<State>(
      "SELECT original_day::text,version,completed_at FROM task_occurrence_states WHERE owner_id=$1 AND series_id=$2 AND original_day BETWEEN $3 AND $4 ORDER BY original_day",
      [owner, op.series_id, op.from_day, op.through_day],
    )
  ).rows;
  const dateSet = new Set(days);
  // Current rules are immutable. An unexpected persisted day is corruption;
  // never silently lose a completed occurrence from a changed rule.
  if (states.some((state) => !dateSet.has(state.original_day)))
    throw Error("Unexpected recurrence state");
  const byDay = new Map(states.map((state) => [state.original_day, state]));
  return {
    series,
    occurrences: days.map((day) => occurrence(series, day, byDay.get(day))),
  };
}

async function write(
  tx: Sql,
  owner: string,
  command: Change,
): Promise<Mutation | 404 | 409> {
  // Common owner/key lock and receipt namespace: a key used by a legacy
  // task, journal or inbox command cannot be reused for a recurrence.
  await tx.query(
    "SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text || $2::uuid::text,0))",
    [owner, command.key],
  );
  const hash = digest(JSON.stringify(["recurring_task", command]));
  const saved = (
    await tx.query<{ payload: string; result: unknown }>(
      "SELECT payload,result FROM receipts WHERE owner_id=$1 AND key=$2",
      [owner, command.key],
    )
  ).rows[0];
  if (saved) {
    if (saved.payload !== hash) return 409;
    return command.action === "create_series"
      ? recurringTaskCreated.parse(saved.result)
      : recurringTaskOccurrence.parse(saved.result);
  }
  let result: Mutation;
  if (command.action === "create_series") {
    const id = randomUUID();
    await tx.query(
      "INSERT INTO task_series(owner_id,id,title,details,show_on_calendar,rule) VALUES($1,$2,$3,$4,$5,$6::jsonb)",
      [
        owner,
        id,
        command.title,
        command.details,
        command.show_on_calendar,
        JSON.stringify(command.rule),
      ],
    );
    result = { series_id: id, series_version: 1 };
  } else {
    // Serialize the series before inspecting virtual occurrence state.
    // This also serializes two independent keys racing for an absent row.
    const series = await getSeries(tx, owner, command.series_id, true);
    if (!series) return 404;
    if (series.series_version !== command.series_version) return 409;
    const day = command.original_day;
    if (
      listOccurrenceDays(series.rule, { from_day: day, through_day: day })
        .length !== 1
    )
      return 404;
    const ids = [owner, command.series_id, day];
    const before = (
      await tx.query<State>(
        "SELECT original_day::text,version,completed_at FROM task_occurrence_states WHERE owner_id=$1 AND series_id=$2 AND original_day=$3 FOR UPDATE",
        ids,
      )
    ).rows[0];
    const version = before?.version ?? 0;
    const complete = command.action === "complete_occurrence";
    if (
      command.occurrence_version !== version ||
      version === MAX_VERSION ||
      complete === (before?.completed_at != null)
    )
      return 409;
    const after = !before
      ? (
          await tx.query<State>(
            "INSERT INTO task_occurrence_states(owner_id,series_id,original_day,version,completed_at) VALUES($1,$2,$3,1,clock_timestamp()) RETURNING original_day::text,version,completed_at",
            ids,
          )
        ).rows[0]
      : (
          await tx.query<State>(
            "UPDATE task_occurrence_states SET version=version+1,completed_at=CASE WHEN $5::boolean THEN clock_timestamp() ELSE NULL END WHERE owner_id=$1 AND series_id=$2 AND original_day=$3 AND version=$4 RETURNING original_day::text,version,completed_at",
            [...ids, version, complete],
          )
        ).rows[0];
    if (!after) throw Error("Occurrence write conflict");
    result = occurrence(series, day, after);
  }
  await tx.query(
    "INSERT INTO receipts(owner_id,key,payload,result) VALUES($1,$2,$3,$4)",
    [owner, command.key, JSON.stringify(hash), JSON.stringify(result)],
  );
  return result;
}

/**
 * Internal service for the next REST/MCP slice. Nothing registers this
 * service as a route or grants new production database permissions here.
 */
export class RecurringTaskService {
  constructor(private db: Database) {}
  async run(actor: Actor | string, input: unknown): Promise<Outcome> {
    // Internal persistence only: production activation needs a separately
    // reviewed adapter, grants and release. Fail closed even if called.
    if (process.env.NODE_ENV === "production") return 403;
    const parsed = recurringTaskOperation.safeParse(input);
    if (!parsed.success) return 400;
    const command = parsed.data;
    const owner = z
      .uuid()
      .toLowerCase()
      .safeParse(typeof actor === "string" ? actor : actor.owner);
    if (!owner.success) return 403;
    return this.db.transaction(async (tx) => {
      if (typeof actor === "string") {
        // The future authenticated adapter supplies its resolved owner.
        // Lock active account for the lifetime of the operation.
        if (
          !(
            await tx.query(
              "SELECT id FROM users WHERE id=$1 AND active FOR SHARE",
              [owner.data],
            )
          ).rows.length
        )
          return 403;
      } else {
        const grant = await authorized(tx, actor);
        const scope = recurringTaskScope(command.action);
        if (
          !grant?.scopes.includes(scope) ||
          !actor.permissions.includes(scope)
        ) {
          await record(tx, actor, "recurrence_" + command.action, "forbidden");
          return 403;
        }
      }
      const result =
        command.action === "list_series"
          ? await pageSeries(tx, owner.data, command)
          : command.action === "get_series"
            ? ((await getSeries(tx, owner.data, command.series_id)) ?? 404)
            : command.action === "list_occurrences"
              ? await pageOccurrences(tx, owner.data, command)
              : await write(tx, owner.data, command);
      if (typeof actor !== "string") {
        await record(
          tx,
          actor,
          "recurrence_" + command.action,
          typeof result === "number" ? String(result) : "ok",
          typeof result === "object" && "series_id" in result
            ? result.series_id
            : "series_id" in command
              ? command.series_id
              : undefined,
          "key" in command ? command.key : undefined,
          "occurrence_version" in command
            ? command.occurrence_version
            : undefined,
          typeof result === "object" &&
            "occurrence_version" in result &&
            typeof result.occurrence_version === "number"
            ? result.occurrence_version
            : undefined,
        );
      }
      return result;
    });
  }
}
