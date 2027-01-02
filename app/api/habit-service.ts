import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  habit,
  habitCreated,
  habitDay,
  habitHistoryDay,
  habitOperation,
  habitView,
  listOccurrenceDays,
  localDay,
  type Habit,
  type HabitCreated,
  type HabitDay,
  type HabitHistory,
  type HabitHistoryDay,
  type HabitOperation,
  type HabitOwnerHistory,
  type HabitPage,
  type HabitStreak,
  type HabitStreakSnapshot,
  type HabitView,
} from "@life/contracts";
import type { Database, Sql } from "./database";
import { digest } from "./tokens";
import { authorized, record, type Actor } from "./task-service";
export const habitScopes = ["habits:read", "habits:write"] as const;
export const habitScope = (action: HabitOperation["action"]) =>
  action === "get_habit" ||
  action === "streak_chunk" ||
  action.startsWith("list_")
    ? habitScopes[0]
    : habitScopes[1];

type Window = { from_day: string; through_day: string };
type Change = Extract<HabitOperation, { key: string }>;
type HabitChange = Extract<Change, { action: "create_habit" | "edit_habit" }>;
type DayChange = Exclude<Change, HabitChange>;
type Mutation = HabitCreated | HabitDay;
type Outcome =
  | Mutation
  | HabitView
  | HabitPage
  | HabitHistory
  | HabitOwnerHistory
  | HabitStreak
  | 400
  | 403
  | 404
  | 409;
const MAX_VERSION = 2147483647;
const MIN_DAY = "0001-01-01";
const field =
  "id AS habit_id,version AS habit_version,title,details,time_zone,rule,mode,effective_from::text,state_epoch::text";
const revisionFields =
  "r.revision,r.from_day::text,r.through_day::text,r.title,r.details,r.rule,r.mode";
const stateFields =
  "s.day::text,s.version,s.completed_at,s.skipped,s.added," + revisionFields;
const daySchema = z.iso.date().refine((s) => s.length === 10 && s >= MIN_DAY);
const revisionSchema = habit
  .pick({ title: true, details: true, rule: true, mode: true })
  .extend({
    revision: z.int().positive(),
    from_day: daySchema,
    through_day: daySchema.nullable(),
  });
type Revision = z.output<typeof revisionSchema>;
type State = {
  day: string;
  version: number;
  completed_at: Date | string | null;
  skipped: boolean;
  added: boolean;
  revision: Revision;
};
const parseRevision = (r: Record<string, unknown>) =>
  revisionSchema.parse({
    revision: r.revision,
    from_day: r.from_day,
    through_day: r.through_day,
    title: r.title,
    details: r.details,
    rule: r.rule,
    mode: r.mode,
  });
const parseState = (r: Record<string, unknown>): State => ({
  day: daySchema.parse(r.day),
  version: z.int().positive().parse(r.version),
  completed_at: r.completed_at as Date | string | null,
  skipped: z.boolean().parse(r.skipped),
  added: z.boolean().parse(r.added),
  revision: parseRevision(r),
});
const matches = (r: Revision, day: string) =>
  r.mode === "active" &&
  listOccurrenceDays(r.rule, { from_day: day, through_day: day }).length === 1;
function allowedExtra(r: Revision, day: string) {
  if (r.mode !== "active") return false;
  try {
    return (
      listOccurrenceDays(
        r.rule,
        { from_day: day, through_day: day },
        { include_days: [day] },
      ).length === 1
    );
  } catch (e) {
    if (e instanceof RangeError) return false;
    throw e;
  }
}
function previous(day: string, count = 1) {
  const ms = Math.max(
    Date.parse(MIN_DAY + "T00:00:00Z"),
    Date.parse(day + "T00:00:00Z") - count * 86400000,
  );
  return new Date(ms).toISOString().slice(0, 10);
}
async function get(
  tx: Sql,
  owner: string,
  id: string,
  lock: "update" | "share" | false = false,
) {
  const row = (
    await tx.query(
      "SELECT " +
        field +
        " FROM habits WHERE owner_id=$1 AND id=$2" +
        (lock === "update"
          ? " FOR UPDATE"
          : lock === "share"
            ? " FOR SHARE"
            : ""),
      [owner, id],
    )
  ).rows[0];
  return row ? habit.parse(row) : undefined;
}
async function page(tx: Sql, owner: string, limit: number, offset: number) {
  const rows = (
    await tx.query(
      "SELECT " +
        field +
        " FROM habits WHERE owner_id=$1 ORDER BY id LIMIT $2 OFFSET $3 FOR SHARE",
      [owner, limit + 1, offset],
    )
  ).rows;
  return {
    habits: rows.slice(0, limit).map((r) => habit.parse(r)),
    more: rows.length > limit,
  };
}
async function covering(tx: Sql, owner: string, id: string, day: string) {
  const rows = (
    await tx.query(
      "SELECT " +
        revisionFields +
        " FROM habit_revisions r WHERE owner_id=$1 AND habit_id=$2 AND active AND from_day<=$3 AND (through_day IS NULL OR through_day>=$3) LIMIT 2",
      [owner, id, day],
    )
  ).rows;
  if (rows.length > 1) throw Error("Overlapping habit revisions");
  return rows[0] ? parseRevision(rows[0]) : undefined;
}
async function view(
  tx: Sql,
  owner: string,
  h: Habit,
  now: Date,
): Promise<HabitView> {
  const today = localDay(now, h.time_zone);
  const r = await covering(tx, owner, h.habit_id, today);
  return habitView.parse({ ...h, today, today_mode: r?.mode ?? null });
}
async function getState(tx: Sql, owner: string, id: string, day: string) {
  const row = (
    await tx.query(
      "SELECT " +
        stateFields +
        " FROM habit_day_states s JOIN habit_revisions r USING(owner_id,habit_id,revision) WHERE s.owner_id=$1 AND s.habit_id=$2 AND s.day=$3",
      [owner, id, day],
    )
  ).rows[0];
  return row ? parseState(row) : undefined;
}
function plan(h: Habit, r: Revision, day: string, s?: State): HabitDay {
  if (s && !(s.added ? allowedExtra(r, day) : matches(r, day)))
    throw Error("Invalid saved habit day");
  return habitDay.parse({
    habit_id: h.habit_id,
    habit_version: h.habit_version,
    day,
    day_version: s?.version ?? 0,
    revision: r.revision,
    title: r.title,
    details: r.details,
    skipped: s?.skipped ?? false,
    added: s?.added ?? false,
    completed_at:
      s?.completed_at == null ? null : new Date(s.completed_at).toISOString(),
  });
}
function status(p: HabitDay, today: string): HabitHistoryDay {
  return habitHistoryDay.parse({
    ...p,
    status: p.skipped
      ? "skipped"
      : p.completed_at
        ? "done"
        : p.day < today
          ? "missed"
          : p.day === today
            ? "pending"
            : "upcoming",
  });
}
async function project(
  tx: Sql,
  owner: string,
  h: HabitView,
  w: Window,
): Promise<HabitHistoryDay[] | 400> {
  const rows = (
    await tx.query(
      "SELECT " +
        revisionFields +
        " FROM habit_revisions r WHERE owner_id=$1 AND habit_id=$2 AND active AND from_day<=$4 AND (through_day IS NULL OR through_day>=$3) ORDER BY from_day,revision LIMIT 3661",
      [owner, h.habit_id, w.from_day, w.through_day],
    )
  ).rows;
  if (rows.length > 3660) return 400;
  const items = new Map<string, HabitDay>();
  let prior: Revision | undefined;
  for (const row of rows) {
    const r = parseRevision(row);
    if (
      prior &&
      (prior.through_day === null || prior.through_day >= r.from_day)
    )
      throw Error("Overlapping habit revisions");
    prior = r;
    if (r.mode !== "active") continue;
    const from = r.from_day > w.from_day ? r.from_day : w.from_day,
      through =
        r.through_day && r.through_day < w.through_day
          ? r.through_day
          : w.through_day;
    for (const day of listOccurrenceDays(r.rule, {
      from_day: from,
      through_day: through,
    }))
      items.set(day, plan(h, r, day));
  }
  const states = (
    await tx.query(
      "SELECT " +
        stateFields +
        " FROM habit_day_states s JOIN habit_revisions r USING(owner_id,habit_id,revision) WHERE s.owner_id=$1 AND s.habit_id=$2 AND s.day BETWEEN $3 AND $4 LIMIT 3661",
      [owner, h.habit_id, w.from_day, w.through_day],
    )
  ).rows;
  if (states.length > 3660) return 400;
  for (const row of states) {
    const s = parseState(row);
    items.set(s.day, plan(h, s.revision, s.day, s));
  }
  if (items.size > 3660) return 400;
  return [...items.values()]
    .sort((a, b) => a.day.localeCompare(b.day))
    .map((i) => status(i, h.today));
}
async function streak(
  tx: Sql,
  owner: string,
  h: HabitView,
  through: string,
  expected?: HabitStreakSnapshot,
): Promise<HabitStreak | 400 | 409> {
  const snapshot = {
    habit_id: h.habit_id,
    habit_version: h.habit_version,
    state_epoch: h.state_epoch,
    today: h.today,
  };
  if (
    expected &&
    (expected.habit_id !== snapshot.habit_id ||
      expected.habit_version !== snapshot.habit_version ||
      expected.state_epoch !== snapshot.state_epoch ||
      expected.today !== snapshot.today)
  )
    return 409;
  if (through > h.today) return 400;
  const from = previous(through, 3659),
    days = await project(tx, owner, h, {
      from_day: from,
      through_day: through,
    });
  if (days === 400) return 400;
  let count = 0,
    broken = false;
  for (let i = days.length - 1; i >= 0; i--) {
    const d = days[i];
    if (d.status === "missed") {
      broken = true;
      break;
    }
    if (d.status === "done") count++;
  }
  const earliest = (
    await tx.query<{ first: string | null }>(
      "SELECT min(from_day)::text AS first FROM habit_revisions WHERE owner_id=$1 AND habit_id=$2",
      [owner, h.habit_id],
    )
  ).rows[0]?.first;
  const complete = broken || from === MIN_DAY || !earliest || earliest >= from;
  return {
    habit_id: h.habit_id,
    today: h.today,
    from_day: from,
    through_day: through,
    count,
    complete,
    next_through_day: complete ? null : previous(from),
    snapshot,
  };
}
async function insertRevision(
  tx: Sql,
  owner: string,
  id: string,
  revision: number,
  from: string,
  mode: string,
  c: HabitChange,
) {
  await tx.query(
    "INSERT INTO habit_revisions(owner_id,habit_id,revision,from_day,title,details,rule,mode) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8)",
    [
      owner,
      id,
      revision,
      from,
      c.title,
      c.details,
      JSON.stringify(c.rule),
      mode,
    ],
  );
}
async function writeHabit(
  tx: Sql,
  owner: string,
  c: HabitChange,
  now: Date,
): Promise<HabitCreated | 404 | 409> {
  if (c.action === "create_habit") {
    const id = randomUUID();
    await tx.query(
      "INSERT INTO habits(owner_id,id,title,details,time_zone,rule,mode,effective_from,version) VALUES($1,$2,$3,$4,$5,$6::jsonb,'active',$7,1)",
      [
        owner,
        id,
        c.title,
        c.details,
        c.time_zone,
        JSON.stringify(c.rule),
        c.rule.start_day,
      ],
    );
    await insertRevision(tx, owner, id, 1, c.rule.start_day, "active", c);
    return { habit_id: id, habit_version: 1 };
  }
  const h = await get(tx, owner, c.habit_id, "update");
  if (!h) return 404;
  // Existing days before today keep original schedule, even when never marked.
  if (
    h.habit_version !== c.habit_version ||
    h.habit_version === MAX_VERSION ||
    c.effective_from < localDay(now, h.time_zone)
  )
    return 409;
  const args = [owner, h.habit_id, c.effective_from];
  await tx.query(
    "UPDATE habit_revisions SET active=false WHERE owner_id=$1 AND habit_id=$2 AND active AND from_day>=$3",
    args,
  );
  await tx.query(
    "UPDATE habit_revisions SET through_day=$3::date-1 WHERE owner_id=$1 AND habit_id=$2 AND active AND from_day<$3 AND (through_day IS NULL OR through_day>=$3)",
    args,
  );
  const next = h.habit_version + 1;
  await insertRevision(
    tx,
    owner,
    h.habit_id,
    next,
    c.effective_from,
    c.mode,
    c,
  );
  const updated = await tx.query(
    "UPDATE habits SET title=$3,details=$4,rule=$5::jsonb,mode=$6,effective_from=$7,version=version+1 WHERE owner_id=$1 AND id=$2 AND version=$8 RETURNING id",
    [
      owner,
      h.habit_id,
      c.title,
      c.details,
      JSON.stringify(c.rule),
      c.mode,
      c.effective_from,
      h.habit_version,
    ],
  );
  if (updated.rows.length !== 1) throw Error("Habit write conflict");
  return { habit_id: h.habit_id, habit_version: next };
}
async function writeDay(
  tx: Sql,
  owner: string,
  c: DayChange,
  now: Date,
): Promise<HabitDay | 404 | 409> {
  const h = await get(tx, owner, c.habit_id, "update");
  if (!h) return 404;
  if (
    h.habit_version !== c.habit_version ||
    h.state_epoch === "9223372036854775807"
  )
    return 409;
  const today = localDay(now, h.time_zone),
    before = await getState(tx, owner, h.habit_id, c.day);
  const r = before?.revision ?? (await covering(tx, owner, h.habit_id, c.day));
  if (!r) return 404;
  if (c.action === "add_day") {
    if (before || matches(r, c.day)) return 409;
    if (!allowedExtra(r, c.day)) return 404;
  } else if (!(before?.added ? allowedExtra(r, c.day) : matches(r, c.day)))
    return 404;
  const version = before?.version ?? 0;
  if (version !== c.day_version || version === MAX_VERSION) return 409;
  let skipped = before?.skipped ?? false;
  const done = before?.completed_at != null,
    mark = c.action === "mark_day",
    reopen = c.action === "reopen_day";
  if (mark && (c.day > today || skipped || done)) return 409;
  if (reopen && (!done || skipped)) return 409;
  if (c.action === "skip_day") {
    if (done || skipped) return 409;
    skipped = true;
  }
  if (c.action === "restore_day") {
    if (!skipped) return 409;
    skipped = false;
  }
  const id = [owner, h.habit_id, c.day];
  const changed = before
    ? await tx.query(
        "UPDATE habit_day_states SET version=version+1,completed_at=CASE WHEN $5::boolean THEN $6::timestamptz WHEN $7::boolean THEN NULL ELSE completed_at END,skipped=$8 WHERE owner_id=$1 AND habit_id=$2 AND day=$3 AND version=$4 RETURNING day",
        [...id, version, mark, now.toISOString(), reopen, skipped],
      )
    : await tx.query(
        "INSERT INTO habit_day_states(owner_id,habit_id,day,revision,version,completed_at,skipped,added) VALUES($1,$2,$3,$4,1,CASE WHEN $5::boolean THEN $6::timestamptz ELSE NULL END,$7,$8) RETURNING day",
        [
          ...id,
          r.revision,
          mark,
          now.toISOString(),
          skipped,
          c.action === "add_day",
        ],
      );
  if (changed.rows.length !== 1) throw Error("Habit day write conflict");
  const epoch = await tx.query(
    "UPDATE habits SET state_epoch=state_epoch+1 WHERE owner_id=$1 AND id=$2 AND state_epoch=$3::bigint RETURNING id",
    [owner, h.habit_id, h.state_epoch],
  );
  if (epoch.rows.length !== 1) throw Error("Habit epoch write conflict");
  const saved = await getState(tx, owner, h.habit_id, c.day);
  if (!saved) throw Error("Missing habit day");
  return plan(h, saved.revision, c.day, saved);
}
async function write(
  tx: Sql,
  owner: string,
  c: Change,
  now: Date,
): Promise<Mutation | 404 | 409> {
  await tx.query(
    "SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text || $2::uuid::text,0))",
    [owner, c.key],
  );
  const hash = digest(JSON.stringify(["habit", c]));
  const old = (
    await tx.query<{ payload: string; result: unknown }>(
      "SELECT payload,result FROM receipts WHERE owner_id=$1 AND key=$2",
      [owner, c.key],
    )
  ).rows[0];
  const master = c.action === "create_habit" || c.action === "edit_habit";
  if (old) {
    if (old.payload !== hash) return 409;
    return master ? habitCreated.parse(old.result) : habitDay.parse(old.result);
  }
  const result = master
    ? await writeHabit(tx, owner, c, now)
    : await writeDay(tx, owner, c, now);
  if (typeof result === "number") return result;
  await tx.query(
    "INSERT INTO receipts(owner_id,key,payload,result) VALUES($1,$2,$3,$4)",
    [owner, c.key, JSON.stringify(hash), JSON.stringify(result)],
  );
  return result;
}
async function execute(
  tx: Sql,
  owner: string,
  c: HabitOperation,
  now: Date,
): Promise<Outcome> {
  if ("key" in c) return write(tx, owner, c, now);
  if (c.action === "list_habits" || c.action === "list_owner_history") {
    const p = await page(
      tx,
      owner,
      c.action === "list_habits" ? c.limit : c.limit_habits,
      c.action === "list_habits" ? c.offset : c.offset_habits,
    );
    const views: HabitView[] = [];
    for (const h of p.habits) views.push(await view(tx, owner, h, now));
    if (c.action === "list_habits") return { habits: views, more: p.more };
    const histories: HabitHistory[] = [];
    for (const h of views) {
      const days = await project(tx, owner, h, c);
      if (days === 400) return 400;
      histories.push({ habit: h, days });
    }
    return { habits: histories, more_habits: p.more };
  }
  const h = await get(tx, owner, c.habit_id, "share");
  if (!h) return 404;
  const v = await view(tx, owner, h, now);
  if (c.action === "get_habit") return v;
  if (c.action === "streak_chunk")
    return streak(tx, owner, v, c.through_day ?? v.today, c.snapshot);
  const days = await project(tx, owner, v, c);
  return days === 400 ? 400 : { habit: v, days };
}
export class HabitService {
  // Clock injection is local test-only; no caller-provided clock/date controls marks.
  constructor(
    private db: Database,
    private clock: () => Date = () => new Date(),
  ) {}
  async run(actor: Actor | string, input: unknown): Promise<Outcome> {
    if (process.env.NODE_ENV === "production") return 403;
    const op = habitOperation.safeParse(input),
      owner = z
        .uuid()
        .toLowerCase()
        .safeParse(typeof actor === "string" ? actor : actor.owner);
    if (!op.success) return 400;
    if (!owner.success) return 403;
    const c = op.data,
      now = this.clock();
    if (!Number.isFinite(now.getTime())) throw Error("Invalid server clock");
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
          scope = habitScope(c.action);
        if (
          !grant?.scopes.includes(scope) ||
          !actor.permissions.includes(scope)
        ) {
          await record(tx, actor, "habit_" + c.action, "forbidden");
          return 403;
        }
      }
      const result = await execute(tx, owner.data, c, now);
      if (typeof actor !== "string") {
        const before =
          "day_version" in c
            ? c.day_version
            : c.action === "edit_habit"
              ? c.habit_version
              : undefined;
        const after =
          typeof result === "object" && "day_version" in result
            ? result.day_version
            : typeof result === "object" && "habit_version" in result
              ? result.habit_version
              : undefined;
        await record(
          tx,
          actor,
          "habit_" + c.action,
          typeof result === "number" ? String(result) : "ok",
          typeof result === "object" && "habit_id" in result
            ? result.habit_id
            : "habit_id" in c
              ? c.habit_id
              : undefined,
          "key" in c ? c.key : undefined,
          before,
          after,
        );
      }
      return result;
    });
  }
}
