import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  listOccurrenceDays,
  recurringOccurrenceOverrides,
  recurringTaskCreated,
  recurringTaskOccurrence,
  recurringTaskOperation,
  recurringTaskSeries,
  type RecurringOccurrenceOverrides,
  type RecurringOwnerOccurrencePage,
  type RecurringTaskCreated,
  type RecurringTaskOccurrence,
  type RecurringTaskOccurrencePage,
  type RecurringTaskSeries,
  type RecurringTaskSeriesPage,
} from "@life/contracts";
import { authorized, record, scopes, type Actor } from "./task-service";
import type { Database, Sql } from "./database";
import { digest } from "./tokens";

type Operation = z.output<typeof recurringTaskOperation>;
type Change = Extract<Operation, { key: string }>;
type Mutation = RecurringTaskCreated | RecurringTaskOccurrence;
type Outcome =
  | Mutation
  | RecurringTaskSeries
  | RecurringTaskSeriesPage
  | RecurringTaskOccurrencePage
  | RecurringOwnerOccurrencePage
  | 400
  | 403
  | 404
  | 409;
type Window = { from_day: string; through_day: string };
type Revision = {
  revision: number;
  from_day: string;
  through_day: string | null;
  title: string;
  details: string | null;
  show_on_calendar: boolean;
  rule: RecurringTaskSeries["rule"];
};
type State = {
  original_day: string;
  display_day: string;
  version: number;
  completed_at: Date | string | null;
  cancelled: boolean;
  added: boolean;
  overrides: RecurringOccurrenceOverrides;
  revision: Revision;
};
const MAX_VERSION = 2147483647;
const MAX_PROJECTED = 4096;
const MAX_OWNER_PROJECTED = 1000;
const selectFields =
  "id AS series_id,version AS series_version,title,details,show_on_calendar,rule";
const revisionFields =
  "r.revision,r.from_day::text,r.through_day::text,r.title,r.details,r.show_on_calendar,r.rule";
const stateFields =
  "s.original_day::text,s.display_day::text,s.version,s.completed_at,s.cancelled,s.added,s.overrides," +
  revisionFields;
const date = z.iso.date().refine((s) => s.length === 10 && s > "0000-12-31");
const revisionSchema = recurringTaskSeries
  .omit({ series_id: true, series_version: true })
  .extend({
    revision: z.int().positive(),
    from_day: date,
    through_day: date.nullable(),
  });

export const recurringTaskScope = (action: Operation["action"]) =>
  action.startsWith("list_") || action === "get_series" ? scopes[0] : scopes[1];

async function getSeries(
  tx: Sql,
  owner: string,
  id: string,
  lock: "update" | "share" | false = false,
) {
  const row = (
    await tx.query(
      "SELECT " +
        selectFields +
        " FROM task_series WHERE owner_id=$1 AND id=$2" +
        (lock === "update"
          ? " FOR UPDATE"
          : lock === "share"
            ? " FOR SHARE"
            : ""),
      [owner, id],
    )
  ).rows[0];
  return row ? recurringTaskSeries.parse(row) : undefined;
}
async function pageSeries(
  tx: Sql,
  owner: string,
  limit: number,
  offset: number,
  lock = false,
): Promise<RecurringTaskSeriesPage> {
  const rows = (
    await tx.query(
      "SELECT " +
        selectFields +
        " FROM task_series WHERE owner_id=$1 ORDER BY id LIMIT $2 OFFSET $3" +
        (lock ? " FOR SHARE" : ""),
      [owner, limit + 1, offset],
    )
  ).rows;
  return {
    series: rows.slice(0, limit).map((row) => recurringTaskSeries.parse(row)),
    more: rows.length > limit,
  };
}
function asRevision(row: Record<string, unknown>): Revision {
  return revisionSchema.parse({
    revision: row.revision,
    from_day: row.from_day,
    through_day: row.through_day,
    title: row.title,
    details: row.details,
    show_on_calendar: row.show_on_calendar,
    rule: row.rule,
  });
}
function asState(row: Record<string, unknown>): State {
  return {
    original_day: date.parse(row.original_day),
    display_day: date.parse(row.display_day),
    version: z.int().positive().parse(row.version),
    completed_at: row.completed_at as Date | string | null,
    cancelled: z.boolean().parse(row.cancelled),
    added: z.boolean().parse(row.added),
    overrides: recurringOccurrenceOverrides.parse(row.overrides),
    revision: asRevision(row),
  };
}
const matches = (revision: Revision, day: string) =>
  listOccurrenceDays(revision.rule, { from_day: day, through_day: day })
    .length === 1;
function allowedExtra(revision: Revision, day: string) {
  try {
    return (
      listOccurrenceDays(
        revision.rule,
        { from_day: day, through_day: day },
        { include_days: [day] },
      ).length === 1
    );
  } catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  }
}
async function activeRevision(
  tx: Sql,
  owner: string,
  id: string,
  day: string,
  explicit = false,
) {
  const rows = (
    await tx.query(
      "SELECT " +
        revisionFields +
        " FROM task_series_revisions r WHERE owner_id=$1 AND series_id=$2 AND active AND from_day<=$3 AND (through_day IS NULL OR through_day>=$3) LIMIT 2",
      [owner, id, day],
    )
  ).rows;
  if (rows.length > 1) throw Error("Overlapping recurrence revisions");
  const revision = rows[0] ? asRevision(rows[0]) : undefined;
  return revision &&
    (explicit ? allowedExtra(revision, day) : matches(revision, day))
    ? revision
    : undefined;
}
async function getState(tx: Sql, owner: string, id: string, day: string) {
  const row = (
    await tx.query(
      "SELECT " +
        stateFields +
        " FROM task_occurrence_states s JOIN task_series_revisions r USING(owner_id,series_id,revision) WHERE s.owner_id=$1 AND s.series_id=$2 AND s.original_day=$3",
      [owner, id, day],
    )
  ).rows[0];
  return row ? asState(row) : undefined;
}
function occurrence(
  series: RecurringTaskSeries,
  revision: Revision,
  day: string,
  state?: State,
): RecurringTaskOccurrence {
  if (
    state &&
    !(state.added ? allowedExtra(revision, day) : matches(revision, day))
  )
    throw Error("Unexpected occurrence snapshot");
  const overrides = state?.overrides ?? {};
  return recurringTaskOccurrence.parse({
    series_id: series.series_id,
    series_version: series.series_version,
    series_revision: revision.revision,
    original_day: day,
    display_day: state?.display_day ?? day,
    occurrence_version: state?.version ?? 0,
    title: overrides.title ?? revision.title,
    details: "details" in overrides ? overrides.details : revision.details,
    show_on_calendar: overrides.show_on_calendar ?? revision.show_on_calendar,
    cancelled: state?.cancelled ?? false,
    added: state?.added ?? false,
    completed_at:
      state?.completed_at == null
        ? null
        : new Date(state.completed_at).toISOString(),
  });
}
function sorted(items: RecurringTaskOccurrence[]) {
  return items.sort(
    (a, b) =>
      a.display_day.localeCompare(b.display_day) ||
      a.series_id.localeCompare(b.series_id) ||
      a.original_day.localeCompare(b.original_day),
  );
}
async function project(
  tx: Sql,
  owner: string,
  series: RecurringTaskSeries,
  window: Window,
  includeCancelled = false,
): Promise<RecurringTaskOccurrence[] | 400> {
  const { from_day, through_day } = window;
  const rows = (
    await tx.query(
      "SELECT " +
        revisionFields +
        " FROM task_series_revisions r WHERE owner_id=$1 AND series_id=$2 AND active AND from_day<=$4 AND (through_day IS NULL OR through_day>=$3) ORDER BY from_day,revision LIMIT 3661",
      [owner, series.series_id, from_day, through_day],
    )
  ).rows;
  if (rows.length > 3660) return 400;
  const revisions = rows.map(asRevision);
  const items = new Map<string, RecurringTaskOccurrence>();
  let previous: Revision | undefined;
  for (const rev of revisions) {
    if (
      previous &&
      (previous.through_day === null || previous.through_day >= rev.from_day)
    )
      throw Error("Overlapping recurrence revisions");
    previous = rev;
    const from = rev.from_day > from_day ? rev.from_day : from_day;
    const through =
      rev.through_day && rev.through_day < through_day
        ? rev.through_day
        : through_day;
    for (const day of listOccurrenceDays(rev.rule, {
      from_day: from,
      through_day: through,
    }))
      items.set(day, occurrence(series, rev, day));
  }
  // Existing concrete states are retained even when a new rule no longer
  // generates their original dates; saved revision metadata is immutable.
  // Read moved-in and moved-out states to project by display date.
  const states = (
    await tx.query(
      "SELECT " +
        stateFields +
        " FROM task_occurrence_states s JOIN task_series_revisions r USING(owner_id,series_id,revision) WHERE s.owner_id=$1 AND s.series_id=$2 AND (s.original_day BETWEEN $3 AND $4 OR s.display_day BETWEEN $3 AND $4) LIMIT $5",
      [owner, series.series_id, from_day, through_day, MAX_PROJECTED + 1],
    )
  ).rows;
  if (states.length > MAX_PROJECTED) return 400;
  for (const row of states) {
    const state = asState(row);
    items.delete(state.original_day);
    if (
      state.display_day >= from_day &&
      state.display_day <= through_day &&
      (includeCancelled || !state.cancelled)
    )
      items.set(
        state.original_day,
        occurrence(series, state.revision, state.original_day, state),
      );
  }
  if (items.size > MAX_PROJECTED) return 400;
  return sorted([...items.values()]);
}
async function pageOccurrences(
  tx: Sql,
  owner: string,
  op: Extract<Operation, { action: "list_occurrences" }>,
): Promise<RecurringTaskOccurrencePage | 404 | 400> {
  const series = await getSeries(tx, owner, op.series_id, "share");
  if (!series) return 404;
  const occurrences = await project(
    tx,
    owner,
    series,
    op,
    op.include_cancelled,
  );
  return occurrences === 400 ? 400 : { series, occurrences };
}
async function ownerOccurrences(
  tx: Sql,
  owner: string,
  op: Extract<Operation, { action: "list_owner_occurrences" }>,
): Promise<RecurringOwnerOccurrencePage | 400> {
  const page = await pageSeries(
    tx,
    owner,
    op.limit_series,
    op.offset_series,
    true,
  );
  const occurrences: RecurringTaskOccurrence[] = [];
  for (const series of page.series) {
    const items = await project(tx, owner, series, op);
    if (items === 400) return 400;
    for (const item of items) {
      if (!op.calendar_only || item.show_on_calendar) occurrences.push(item);
      if (occurrences.length > MAX_OWNER_PROJECTED) return 400;
    }
  }
  return { occurrences: sorted(occurrences), more_series: page.more };
}
type SeriesChange = Extract<
  Change,
  { action: "create_series" | "edit_series" }
>;
async function insertRevision(
  tx: Sql,
  owner: string,
  id: string,
  revision: number,
  from: string,
  command: SeriesChange,
) {
  await tx.query(
    "INSERT INTO task_series_revisions(owner_id,series_id,revision,from_day,title,details,show_on_calendar,rule) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)",
    [
      owner,
      id,
      revision,
      from,
      command.title,
      command.details,
      command.show_on_calendar,
      JSON.stringify(command.rule),
    ],
  );
}
async function writeSeries(
  tx: Sql,
  owner: string,
  command: SeriesChange,
): Promise<RecurringTaskCreated | 404 | 409> {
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
    await insertRevision(tx, owner, id, 1, command.rule.start_day, command);
    return { series_id: id, series_version: 1 };
  }
  const series = await getSeries(tx, owner, command.series_id, "update");
  if (!series) return 404;
  if (
    series.series_version !== command.series_version ||
    series.series_version === MAX_VERSION
  )
    return 409;
  const args = [owner, series.series_id, command.effective_from];
  // All current plans at/after the chosen date are replaced. Earlier
  // revisions and their content remain; state snapshots never retime.
  await tx.query(
    "UPDATE task_series_revisions SET active=false WHERE owner_id=$1 AND series_id=$2 AND active AND from_day>=$3",
    args,
  );
  await tx.query(
    "UPDATE task_series_revisions SET through_day=$3::date-1 WHERE owner_id=$1 AND series_id=$2 AND active AND from_day<$3 AND (through_day IS NULL OR through_day>=$3)",
    args,
  );
  const next = series.series_version + 1;
  await insertRevision(
    tx,
    owner,
    series.series_id,
    next,
    command.effective_from,
    command,
  );
  const updated = await tx.query(
    "UPDATE task_series SET title=$3,details=$4,show_on_calendar=$5,rule=$6::jsonb,version=version+1 WHERE owner_id=$1 AND id=$2 AND version=$7 RETURNING id",
    [
      owner,
      series.series_id,
      command.title,
      command.details,
      command.show_on_calendar,
      JSON.stringify(command.rule),
      series.series_version,
    ],
  );
  if (updated.rows.length !== 1) throw Error("Series write conflict");
  return { series_id: series.series_id, series_version: next };
}
type OccurrenceChange = Exclude<Change, SeriesChange>;
async function writeOccurrence(
  tx: Sql,
  owner: string,
  command: OccurrenceChange,
): Promise<RecurringTaskOccurrence | 404 | 409> {
  const series = await getSeries(tx, owner, command.series_id, "update");
  if (!series) return 404;
  if (series.series_version !== command.series_version) return 409;
  const day = command.original_day;
  const before = await getState(tx, owner, series.series_id, day);
  const revision =
    before?.revision ??
    (await activeRevision(
      tx,
      owner,
      series.series_id,
      day,
      command.action === "add_occurrence",
    ));
  if (!revision) return 404;
  if (command.action === "add_occurrence") {
    if (before || matches(revision, day)) return 409;
  } else if (
    !(before?.added ? allowedExtra(revision, day) : matches(revision, day))
  )
    throw Error("Unexpected occurrence snapshot");
  const current = before?.version ?? 0;
  if (current !== command.occurrence_version || current === MAX_VERSION)
    return 409;
  const done = before?.completed_at != null;
  let cancelled = before?.cancelled ?? false;
  let display = before?.display_day ?? day;
  let overrides = before?.overrides ?? {};
  const complete = command.action === "complete_occurrence";
  const reopen = command.action === "reopen_occurrence";
  switch (command.action) {
    case "complete_occurrence":
      if (done || cancelled) return 409;
      break;
    case "reopen_occurrence":
      if (!done || cancelled) return 409;
      break;
    case "add_occurrence":
    case "edit_occurrence":
      if (cancelled) return 409;
      display = command.display_day ?? display;
      overrides = recurringOccurrenceOverrides.parse({
        ...overrides,
        ...(command.title !== undefined ? { title: command.title } : {}),
        ...(command.details !== undefined ? { details: command.details } : {}),
        ...(command.show_on_calendar !== undefined
          ? { show_on_calendar: command.show_on_calendar }
          : {}),
      });
      break;
    case "cancel_occurrence":
      if (done || cancelled) return 409;
      cancelled = true;
      break;
    case "restore_occurrence":
      if (!cancelled) return 409;
      cancelled = false;
      break;
    case "reset_occurrence":
      if (!cancelled && display === day && Object.keys(overrides).length === 0)
        return 409;
      display = day;
      overrides = {};
      cancelled = false;
      break;
  }
  const ids = [owner, series.series_id, day];
  const changed = !before
    ? await tx.query(
        "INSERT INTO task_occurrence_states(owner_id,series_id,original_day,version,completed_at,revision,display_day,overrides,cancelled,added) VALUES($1,$2,$3,1,CASE WHEN $4::boolean THEN clock_timestamp() ELSE NULL END,$5,$6,$7::jsonb,$8,$9) RETURNING original_day",
        [
          ...ids,
          complete,
          revision.revision,
          display,
          JSON.stringify(overrides),
          cancelled,
          command.action === "add_occurrence",
        ],
      )
    : await tx.query(
        "UPDATE task_occurrence_states SET version=version+1,completed_at=CASE WHEN $5::boolean THEN clock_timestamp() WHEN $6::boolean THEN NULL ELSE completed_at END,display_day=$7,overrides=$8::jsonb,cancelled=$9 WHERE owner_id=$1 AND series_id=$2 AND original_day=$3 AND version=$4 RETURNING original_day",
        [
          ...ids,
          current,
          complete,
          reopen,
          display,
          JSON.stringify(overrides),
          cancelled,
        ],
      );
  if (changed.rows.length !== 1) throw Error("Occurrence write conflict");
  const after = await getState(tx, owner, series.series_id, day);
  if (!after) throw Error("Occurrence state missing");
  return occurrence(series, revision, day, after);
}
async function write(
  tx: Sql,
  owner: string,
  command: Change,
): Promise<Mutation | 404 | 409> {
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
  const seriesChange =
    command.action === "create_series" || command.action === "edit_series";
  if (saved) {
    if (saved.payload !== hash) return 409;
    if (seriesChange) return recurringTaskCreated.parse(saved.result);
    const current = recurringTaskOccurrence.safeParse(saved.result);
    if (current.success) return current.data;
    // A real 007 receipt is preserved byte-for-byte during 008. Enrich
    // its original response from the immutable 007 revision, never current
    // occurrence state or current series metadata.
    if (
      command.action !== "complete_occurrence" &&
      command.action !== "reopen_occurrence"
    )
      throw Error("Unexpected recurrence receipt");
    const legacy = recurringTaskOccurrence
      .pick({
        series_id: true,
        series_version: true,
        original_day: true,
        occurrence_version: true,
        completed_at: true,
      })
      .parse(saved.result);
    if (
      legacy.series_id !== command.series_id ||
      legacy.original_day !== command.original_day ||
      legacy.series_version !== command.series_version
    )
      throw Error("Unexpected historical receipt");
    const row = (
      await tx.query(
        "SELECT " +
          revisionFields +
          " FROM task_series_revisions r WHERE owner_id=$1 AND series_id=$2 AND revision=$3",
        [owner, legacy.series_id, legacy.series_version],
      )
    ).rows[0];
    if (!row) throw Error("Historical revision unavailable");
    const revision = asRevision(row);
    if (!matches(revision, legacy.original_day))
      throw Error("Unexpected historical date");
    return recurringTaskOccurrence.parse({
      ...legacy,
      series_revision: revision.revision,
      display_day: legacy.original_day,
      title: revision.title,
      details: revision.details,
      show_on_calendar: revision.show_on_calendar,
      cancelled: false,
      added: false,
    });
  }
  const result = seriesChange
    ? await writeSeries(tx, owner, command)
    : await writeOccurrence(tx, owner, command);
  if (typeof result === "number") return result;
  await tx.query(
    "INSERT INTO receipts(owner_id,key,payload,result) VALUES($1,$2,$3,$4)",
    [owner, command.key, JSON.stringify(hash), JSON.stringify(result)],
  );
  return result;
}
export class RecurringTaskService {
  constructor(private db: Database) {}
  async run(actor: Actor | string, input: unknown): Promise<Outcome> {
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
        const grant = await authorized(tx, actor),
          scope = recurringTaskScope(command.action);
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
          ? await pageSeries(tx, owner.data, command.limit, command.offset)
          : command.action === "get_series"
            ? ((await getSeries(tx, owner.data, command.series_id)) ?? 404)
            : command.action === "list_occurrences"
              ? await pageOccurrences(tx, owner.data, command)
              : command.action === "list_owner_occurrences"
                ? await ownerOccurrences(tx, owner.data, command)
                : await write(tx, owner.data, command);
      if (typeof actor !== "string") {
        const before =
          "occurrence_version" in command
            ? command.occurrence_version
            : command.action === "edit_series"
              ? command.series_version
              : undefined;
        const after =
          typeof result === "object" &&
          "occurrence_version" in result &&
          typeof result.occurrence_version === "number"
            ? result.occurrence_version
            : typeof result === "object" &&
                "series_version" in result &&
                typeof result.series_version === "number"
              ? result.series_version
              : undefined;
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
          before,
          after,
        );
      }
      return result;
    });
  }
}
