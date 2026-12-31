import { z } from "zod";
import { recurrenceRule, recurrenceWindow } from "./recurrence";

const uuid = z.uuid().toLowerCase();
const day = z.iso.date().refine((s) => s.length === 10 && s > "0000-12-31");
const version = z.int().positive().max(2147483647);
const dayVersion = z.int().min(0).max(2147483647);
const stateEpoch = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,18})$/)
  .refine((s) => {
    try {
      return BigInt(s) <= 9223372036854775807n;
    } catch {
      return false;
    }
  });
const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((s) => {
      if (s.includes("\0")) return false;
      try {
        encodeURIComponent(s);
        return true;
      } catch {
        return false;
      }
    });
// A user-selected IANA zone, not an arbitrary offset or machine-local timezone.
export const habitTimeZoneInput = z
  .string()
  .min(1)
  .max(128)
  .refine((s) => {
    if (s !== "UTC" && !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+)+$/.test(s))
      return false;
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: s });
      return true;
    } catch {
      return false;
    }
  });
// Canonicalization belongs in the command parser so REST and MCP receipt hashes agree.
export const habitTimeZone = habitTimeZoneInput.transform(
  (s) =>
    new Intl.DateTimeFormat("en-US", { timeZone: s }).resolvedOptions()
      .timeZone,
);
export const habitMode = z.enum(["active", "paused", "archived"]);
const fields = {
  title: text(160),
  details: text(4000).nullable().default(null),
  rule: recurrenceRule,
};
const ref = { habit_id: uuid },
  ver = { ...ref, habit_version: version };
const dayRef = { ...ver, day, day_version: dayVersion };
const writeRef = { ...dayRef, key: uuid };
export const habitCreated = z.strictObject(ver);
export const habit = z.strictObject({
  ...ver,
  ...fields,
  time_zone: habitTimeZoneInput,
  mode: habitMode,
  effective_from: day,
  state_epoch: stateEpoch,
});
export const habitView = habit.extend({
  today: day,
  today_mode: habitMode.nullable(),
});
export const habitDay = z.strictObject({
  ...dayRef,
  revision: version,
  title: text(160),
  details: text(4000).nullable(),
  skipped: z.boolean(),
  added: z.boolean(),
  completed_at: z.iso.datetime().nullable(),
});
export const habitHistoryDay = habitDay.extend({
  status: z.enum(["done", "skipped", "missed", "pending", "upcoming"]),
});
export const habitPage = z.strictObject({
  habits: z.array(habitView),
  more: z.boolean(),
});
export const habitHistory = z.strictObject({
  habit: habitView,
  days: z.array(habitHistoryDay),
});
export const habitOwnerHistory = z.strictObject({
  habits: z.array(habitHistory),
  more_habits: z.boolean(),
});
export const habitStreakSnapshot = z.strictObject({
  ...ver,
  state_epoch: stateEpoch,
  today: day,
});
export const habitStreak = z.strictObject({
  habit_id: uuid,
  today: day,
  from_day: day,
  through_day: day,
  count: z.int().nonnegative(),
  complete: z.boolean(),
  next_through_day: day.nullable(),
  snapshot: habitStreakSnapshot,
});
export const habitOperation = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("list_habits"),
    limit: z.int().min(1).max(50).default(20),
    offset: z.int().min(0).max(100000).default(0),
  }),
  z.strictObject({ action: z.literal("get_habit"), ...ref }),
  recurrenceWindow.safeExtend({ action: z.literal("list_history"), ...ref }),
  recurrenceWindow
    .safeExtend({
      action: z.literal("list_owner_history"),
      limit_habits: z.int().min(1).max(20).default(10),
      offset_habits: z.int().min(0).max(100000).default(0),
    })
    .refine(
      (c) =>
        (Date.parse(c.through_day + "T00:00:00Z") -
          Date.parse(c.from_day + "T00:00:00Z")) /
          86400000 <
        31,
    ),
  z
    .strictObject({
      action: z.literal("streak_chunk"),
      ...ref,
      through_day: day.optional(),
      snapshot: habitStreakSnapshot.optional(),
    })
    .refine(
      (c) => (c.through_day === undefined) === (c.snapshot === undefined),
      "Continuation requires snapshot and through_day",
    ),
  z.strictObject({
    action: z.literal("create_habit"),
    key: uuid,
    ...fields,
    time_zone: habitTimeZone,
  }),
  z.strictObject({
    action: z.literal("edit_habit"),
    key: uuid,
    ...ver,
    effective_from: day,
    ...fields,
    mode: habitMode,
  }),
  z.strictObject({ action: z.literal("mark_day"), ...writeRef }),
  z.strictObject({ action: z.literal("reopen_day"), ...writeRef }),
  z.strictObject({ action: z.literal("skip_day"), ...writeRef }),
  z.strictObject({ action: z.literal("restore_day"), ...writeRef }),
  z.strictObject({
    action: z.literal("add_day"),
    ...writeRef,
    day_version: z.literal(0),
  }),
]);
export type Habit = z.output<typeof habit>;
export type HabitView = z.output<typeof habitView>;
export type HabitDay = z.output<typeof habitDay>;
export type HabitHistoryDay = z.output<typeof habitHistoryDay>;
export type HabitOperation = z.output<typeof habitOperation>;
export type HabitCreated = z.output<typeof habitCreated>;
export type HabitPage = z.output<typeof habitPage>;
export type HabitHistory = z.output<typeof habitHistory>;
export type HabitOwnerHistory = z.output<typeof habitOwnerHistory>;
export type HabitStreak = z.output<typeof habitStreak>;
export type HabitStreakSnapshot = z.output<typeof habitStreakSnapshot>;
