import { z } from "zod";

// A date-only engine: no clock times, Date instances, host timezone, or I/O.
// Gregorian day zero is 0001-01-01 (a Monday).
type CivilDay = { year: number; month: number; day: number };
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const monthLengths = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const leap = (year: number) =>
  year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
const daysInMonth = (year: number, month: number) =>
  month === 2 && leap(year) ? 29 : monthLengths[month - 1];
function civil(day: string): CivilDay {
  return {
    year: Number(day.slice(0, 4)),
    month: Number(day.slice(5, 7)),
    day: Number(day.slice(8, 10)),
  };
}
function isDay(value: string) {
  if (value.length !== 10 || !DAY_PATTERN.test(value)) return false;
  const { year, month, day } = civil(value);
  return (
    year >= 1 &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth(year, month)
  );
}
const calendarDay = z
  .string()
  .refine(isDay, "Expected a valid YYYY-MM-DD date");
function daysBeforeYear(year: number) {
  const years = year - 1;
  return (
    365 * years +
    Math.floor(years / 4) -
    Math.floor(years / 100) +
    Math.floor(years / 400)
  );
}
function ordinal({ year, month, day }: CivilDay) {
  let n = daysBeforeYear(year);
  for (let m = 1; m < month; m++) n += daysInMonth(year, m);
  return n + day - 1;
}
function dayAt(n: number): CivilDay {
  // At most 14 comparisons, even near year 9999.
  let low = 1;
  let high = 10000;
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (daysBeforeYear(mid) <= n) low = mid;
    else high = mid;
  }
  let remaining = n - daysBeforeYear(low);
  let month = 1;
  while (remaining >= daysInMonth(low, month)) {
    remaining -= daysInMonth(low, month);
    month++;
  }
  return { year: low, month, day: remaining + 1 };
}
function format({ year, month, day }: CivilDay) {
  return (
    String(year).padStart(4, "0") +
    "-" +
    String(month).padStart(2, "0") +
    "-" +
    String(day).padStart(2, "0")
  );
}

// These caps bound one computation, not the lifetime or count of a series.
// Callers may query adjacent windows and supply only relevant exceptions.
export const MAX_RECURRENCE_WINDOW_DAYS = 3660;
const end = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("never") }),
  z.strictObject({ type: z.literal("date"), day: calendarDay }),
  z.strictObject({ type: z.literal("count"), count: z.int().positive() }),
]);
const base = {
  start_day: calendarDay,
  end: end.default({ type: "never" }),
};
export const recurrenceRule = z
  .discriminatedUnion("frequency", [
    z.strictObject({ frequency: z.literal("daily"), ...base }),
    z.strictObject({
      frequency: z.literal("weekly"),
      ...base,
      weekdays: z.array(z.int().min(1).max(7)).min(1).max(7),
    }),
    z.strictObject({
      frequency: z.literal("monthly"),
      ...base,
      month_days: z.array(z.int().min(1).max(31)).min(1).max(31),
    }),
  ])
  .refine(
    (rule) => rule.end.type !== "date" || rule.end.day >= rule.start_day,
    "End date cannot precede start date",
  );
export const recurrenceWindow = z
  .strictObject({ from_day: calendarDay, through_day: calendarDay })
  .refine(
    ({ from_day, through_day }) =>
      isDay(from_day) &&
      isDay(through_day) &&
      from_day <= through_day &&
      ordinal(civil(through_day)) - ordinal(civil(from_day)) <
        MAX_RECURRENCE_WINDOW_DAYS,
    "Expected an ordered inclusive date window of at most 3660 days",
  );
export const recurrenceExceptions = z.strictObject({
  include_days: z
    .array(calendarDay)
    .max(MAX_RECURRENCE_WINDOW_DAYS)
    .default([]),
  exclude_days: z
    .array(calendarDay)
    .max(MAX_RECURRENCE_WINDOW_DAYS)
    .default([]),
});
export type RecurrenceRule = z.input<typeof recurrenceRule>;
export type RecurrenceWindow = z.input<typeof recurrenceWindow>;
export type RecurrenceExceptions = z.input<typeof recurrenceExceptions>;
type Rule = z.output<typeof recurrenceRule>;

const uniqueSorted = (values: number[]) =>
  [...new Set(values)].sort((a, b) => a - b);
const isoWeekday = (n: number) => (n % 7) + 1;
function monthlyDays(year: number, month: number, selected: number[]) {
  // Clamp independently from the original selection, then deduplicate:
  // 29,30,31 in a short February may all refer to one date.
  return uniqueSorted(
    selected.map((d) => Math.min(d, daysInMonth(year, month))),
  );
}
function monthlyPrefix(year: number, month: number, selected: number[]) {
  // Count full months before this month without scanning earlier years.
  // Seven 31-day months, four 30-day months and one February per year.
  const count = (length: number) =>
    new Set(selected.map((d) => Math.min(d, length))).size;
  const c28 = count(28);
  const c29 = count(29);
  const years = year - 1;
  const leapYears =
    Math.floor(years / 4) - Math.floor(years / 100) + Math.floor(years / 400);
  let total =
    years * (7 * count(31) + 4 * count(30) + c28) + leapYears * (c29 - c28);
  for (let m = 1; m < month; m++)
    total += monthlyDays(year, m, selected).length;
  return total;
}
function occurrenceRank(
  rule: Rule,
  start: CivilDay,
  startOrdinal: number,
  date: CivilDay,
  n: number,
  selected: number[],
): number | null {
  // One-based rank among distinct base occurrences, before exceptions.
  if (rule.frequency === "daily") return n - startOrdinal + 1;
  if (rule.frequency === "weekly") {
    const weekday = isoWeekday(n);
    if (!selected.includes(weekday)) return null;
    const startWeekday = isoWeekday(startOrdinal);
    const weeks = Math.floor((n - startOrdinal + startWeekday - 1) / 7);
    if (weeks === 0)
      return selected.filter((d) => d >= startWeekday && d <= weekday).length;
    return (
      selected.filter((d) => d >= startWeekday).length +
      (weeks - 1) * selected.length +
      selected.filter((d) => d <= weekday).length
    );
  }
  const current = monthlyDays(date.year, date.month, selected);
  if (!current.includes(date.day)) return null;
  if (date.year === start.year && date.month === start.month)
    return current.filter((d) => d >= start.day && d <= date.day).length;

  const first = monthlyDays(start.year, start.month, selected);
  return (
    first.filter((d) => d >= start.day).length +
    monthlyPrefix(date.year, date.month, selected) -
    monthlyPrefix(start.year, start.month, selected) -
    first.length +
    current.filter((d) => d <= date.day).length
  );
}

/**
 * Enumerate sorted distinct local dates, inclusive, for one immutable rule.
 * Count applies to base occurrences; exclusions never create replacement
 * occurrences. Explicit additional dates are outside that count. Exclusions
 * take precedence over both. See RECURRENCE.md for the full contract.
 */
export function listOccurrenceDays(
  input: RecurrenceRule,
  window: RecurrenceWindow,
  overrides: RecurrenceExceptions = {},
): string[] {
  const rule = recurrenceRule.parse(input);
  const { from_day, through_day } = recurrenceWindow.parse(window);
  const { include_days, exclude_days } = recurrenceExceptions.parse(overrides);
  const until = rule.end.type === "date" ? rule.end.day : "9999-12-31";
  if (include_days.some((day) => day < rule.start_day || day > until))
    throw new RangeError("Additional date lies outside the rule's date bounds");
  const excluded = new Set(exclude_days);
  const result = new Set<string>();
  const from = from_day < rule.start_day ? rule.start_day : from_day;
  const through = through_day > until ? until : through_day;
  if (from <= through) {
    const start = civil(rule.start_day);
    const startOrdinal = ordinal(start);
    const selected = uniqueSorted(
      rule.frequency === "weekly"
        ? rule.weekdays
        : rule.frequency === "monthly"
          ? rule.month_days
          : [],
    );
    for (
      let n = ordinal(civil(from)), last = ordinal(civil(through));
      n <= last;
      n++
    ) {
      const date = dayAt(n);
      const rank = occurrenceRank(rule, start, startOrdinal, date, n, selected);
      if (rank === null) continue;
      if (rule.end.type === "count" && rank > rule.end.count) break;
      result.add(format(date));
    }
  }
  for (const day of include_days)
    if (day >= from_day && day <= through_day) result.add(day);
  for (const day of excluded) result.delete(day);
  return [...result].sort();
}
