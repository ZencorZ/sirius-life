import { z } from "zod";
import { recurrenceRule, recurrenceWindow } from "./recurrence";

function validText(text: string) {
  if (text.includes("\0")) return false;
  try {
    encodeURIComponent(text);
    return true;
  } catch {
    return false;
  }
}
const uuid = z.uuid().toLowerCase();
const day = z.iso.date().refine((s) => s.length === 10 && s > "0000-12-31");
const version = z.int().positive().max(2147483647);
const occurrenceVersion = z.int().min(0).max(2147483647);
const title = z.string().trim().min(1).max(160).refine(validText);
const details = z.string().trim().min(1).max(4000).refine(validText);
const seriesRef = { series_id: uuid };
const seriesVersion = { ...seriesRef, series_version: version };
const occurrenceRef = {
  ...seriesVersion,
  original_day: day,
  occurrence_version: occurrenceVersion,
};
const writeRef = { ...occurrenceRef, key: uuid };
const seriesFields = {
  title,
  details: details.nullable().default(null),
  show_on_calendar: z.boolean().default(false),
  rule: recurrenceRule,
};
export const recurringTaskSeries = z.strictObject({
  ...seriesVersion,
  ...seriesFields,
});
export const recurringTaskCreated = z.strictObject(seriesVersion);
export const recurringOccurrenceOverrides = z.strictObject({
  title: title.optional(),
  details: details.nullable().optional(),
  show_on_calendar: z.boolean().optional(),
});
export const recurringTaskOccurrence = z.strictObject({
  ...occurrenceRef,
  series_revision: version,
  display_day: day,
  title,
  details: details.nullable(),
  show_on_calendar: z.boolean(),
  cancelled: z.boolean(),
  added: z.boolean(),
  completed_at: z.iso.datetime().nullable(),
});
export const recurringTaskSeriesPage = z.strictObject({
  series: z.array(recurringTaskSeries),
  more: z.boolean(),
});
export const recurringTaskOccurrencePage = z.strictObject({
  series: recurringTaskSeries,
  occurrences: z.array(recurringTaskOccurrence),
});
export const recurringOwnerOccurrencePage = z.strictObject({
  occurrences: z.array(recurringTaskOccurrence),
  more_series: z.boolean(),
});
export const recurringTaskInputs = {
  list_series: z.strictObject({
    limit: z.int().min(1).max(50).default(20),
    offset: z.int().min(0).max(100000).default(0),
  }),
  get_series: z.strictObject(seriesRef),
  list_occurrences: recurrenceWindow.safeExtend({
    ...seriesRef,
    include_cancelled: z.boolean().default(false),
  }),
  list_owner_occurrences: recurrenceWindow
    .safeExtend({
      limit_series: z.int().min(1).max(20).default(10),
      offset_series: z.int().min(0).max(100000).default(0),
      calendar_only: z.boolean().default(false),
    })
    .refine(
      ({ from_day, through_day }) =>
        (Date.parse(through_day + "T00:00:00Z") -
          Date.parse(from_day + "T00:00:00Z")) /
          86400000 <
        31,
      "Owner projection requires at most 31 inclusive days",
    ),
  create_series: z.strictObject({ key: uuid, ...seriesFields }),
  edit_series: z.strictObject({
    key: uuid,
    ...seriesVersion,
    effective_from: day,
    title,
    details: details.nullable(),
    show_on_calendar: z.boolean(),
    rule: recurrenceRule,
  }),
  complete_occurrence: z.strictObject(writeRef),
  reopen_occurrence: z.strictObject(writeRef),
  edit_occurrence: z
    .strictObject({
      ...writeRef,
      display_day: day.optional(),
      ...recurringOccurrenceOverrides.shape,
    })
    .refine(
      (c) =>
        c.display_day !== undefined ||
        c.title !== undefined ||
        c.details !== undefined ||
        c.show_on_calendar !== undefined,
      "Expected an occurrence change",
    ),
  add_occurrence: z.strictObject({
    ...writeRef,
    occurrence_version: z.literal(0),
    display_day: day.optional(),
    ...recurringOccurrenceOverrides.shape,
  }),
  cancel_occurrence: z.strictObject(writeRef),
  restore_occurrence: z.strictObject(writeRef),
  reset_occurrence: z.strictObject(writeRef),
};
export const recurringTaskOperation = z.discriminatedUnion("action", [
  recurringTaskInputs.list_series.extend({ action: z.literal("list_series") }),
  recurringTaskInputs.get_series.extend({ action: z.literal("get_series") }),
  recurringTaskInputs.list_occurrences.safeExtend({
    action: z.literal("list_occurrences"),
  }),
  recurringTaskInputs.list_owner_occurrences.safeExtend({
    action: z.literal("list_owner_occurrences"),
  }),
  recurringTaskInputs.create_series.extend({
    action: z.literal("create_series"),
  }),
  recurringTaskInputs.edit_series.extend({ action: z.literal("edit_series") }),
  recurringTaskInputs.complete_occurrence.extend({
    action: z.literal("complete_occurrence"),
  }),
  recurringTaskInputs.reopen_occurrence.extend({
    action: z.literal("reopen_occurrence"),
  }),
  recurringTaskInputs.edit_occurrence.safeExtend({
    action: z.literal("edit_occurrence"),
  }),
  recurringTaskInputs.add_occurrence.extend({
    action: z.literal("add_occurrence"),
  }),
  recurringTaskInputs.cancel_occurrence.extend({
    action: z.literal("cancel_occurrence"),
  }),
  recurringTaskInputs.restore_occurrence.extend({
    action: z.literal("restore_occurrence"),
  }),
  recurringTaskInputs.reset_occurrence.extend({
    action: z.literal("reset_occurrence"),
  }),
]);
export type RecurringTaskOperation = z.input<typeof recurringTaskOperation>;
export type RecurringTaskSeries = z.output<typeof recurringTaskSeries>;
export type RecurringTaskCreated = z.output<typeof recurringTaskCreated>;
export type RecurringTaskOccurrence = z.output<typeof recurringTaskOccurrence>;
export type RecurringTaskSeriesPage = z.output<typeof recurringTaskSeriesPage>;
export type RecurringTaskOccurrencePage = z.output<
  typeof recurringTaskOccurrencePage
>;
export type RecurringOwnerOccurrencePage = z.output<
  typeof recurringOwnerOccurrencePage
>;
export type RecurringOccurrenceOverrides = z.output<
  typeof recurringOccurrenceOverrides
>;
