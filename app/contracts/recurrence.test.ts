import assert from "node:assert/strict";
import { test } from "node:test";
import {
  listOccurrenceDays,
  MAX_RECURRENCE_WINDOW_DAYS,
  recurrenceExceptions,
  recurrenceRule,
  recurrenceWindow,
  type RecurrenceExceptions,
  type RecurrenceRule,
} from "./index";

const days = (
  rule: RecurrenceRule,
  from_day: string,
  through_day: string,
  exceptions?: RecurrenceExceptions,
) => listOccurrenceDays(rule, { from_day, through_day }, exceptions);

test("daily: no arbitrary 12-repeat limit, inclusive windows, no facts", () => {
  const rule = { frequency: "daily", start_day: "2026-01-01" } as const;
  const result = days(rule, "2026-01-01", "2026-04-15");
  assert.equal(result.length, 105);
  assert.equal(result[12], "2026-01-13");
  assert.equal(result[99], "2026-04-10");
  assert.equal(result.at(-1), "2026-04-15");
  assert.ok(result.every((day) => typeof day === "string"));
  assert.deepEqual(days(rule, "2025-12-01", "2025-12-31"), []);
  assert.deepEqual(days(rule, "2025-12-31", "2026-01-01"), ["2026-01-01"]);
  assert.deepEqual(days(rule, "2035-01-01", "2035-01-02"), [
    "2035-01-01",
    "2035-01-02",
  ]);
});

test("ends: date inclusive, count applies to base occurrences", () => {
  assert.deepEqual(
    days(
      {
        frequency: "daily",
        start_day: "2024-02-28",
        end: { type: "date", day: "2024-03-01" },
      },
      "2024-02-01",
      "2024-03-09",
    ),
    ["2024-02-28", "2024-02-29", "2024-03-01"],
  );
  for (const count of [1, 13, 100]) {
    const rule: RecurrenceRule = {
      frequency: "daily",
      start_day: "2026-01-01",
      end: { type: "count", count },
    };
    assert.equal(days(rule, "2026-01-01", "2026-12-31").length, count);
    assert.deepEqual(days(rule, "2027-01-01", "2027-12-31"), []);
  }
});

test("weekly: ISO Mon=1/Sun=7, partial first week, distinct selected days", () => {
  const rule: RecurrenceRule = {
    frequency: "weekly",
    start_day: "2026-01-08", // Thursday
    weekdays: [5, 1, 3, 5],
    end: { type: "count", count: 6 },
  };
  assert.deepEqual(days(rule, "2026-01-01", "2026-02-15"), [
    "2026-01-09",
    "2026-01-12",
    "2026-01-14",
    "2026-01-16",
    "2026-01-19",
    "2026-01-21",
  ]);
  assert.deepEqual(days(rule, "2026-01-18", "2026-02-01"), [
    "2026-01-19",
    "2026-01-21",
  ]);
  assert.deepEqual(
    days(
      { frequency: "weekly", start_day: "0001-01-01", weekdays: [7, 1] },
      "0001-01-01",
      "0001-01-14",
    ),
    ["0001-01-01", "0001-01-07", "0001-01-08", "0001-01-14"],
  );
});

test("monthly: 31st clamps to short month's final day, then resets", () => {
  const rule: RecurrenceRule = {
    frequency: "monthly",
    start_day: "2024-01-31",
    month_days: [31],
  };
  assert.deepEqual(days(rule, "2024-01-01", "2024-05-31"), [
    "2024-01-31",
    "2024-02-29",
    "2024-03-31",
    "2024-04-30",
    "2024-05-31",
  ]);
  assert.deepEqual(days(rule, "2025-01-01", "2025-03-31"), [
    "2025-01-31",
    "2025-02-28",
    "2025-03-31",
  ]);
});

test("monthly: leap 29, skipped earlier days in partial start month", () => {
  const rule: RecurrenceRule = {
    frequency: "monthly",
    start_day: "2024-02-29",
    month_days: [1, 29],
    end: { type: "count", count: 5 },
  };
  assert.deepEqual(days(rule, "2024-02-01", "2024-06-30"), [
    "2024-02-29",
    "2024-03-01",
    "2024-03-29",
    "2024-04-01",
    "2024-04-29",
  ]);
  const leapOnly: RecurrenceRule = {
    frequency: "monthly",
    start_day: "2024-02-29",
    month_days: [29],
  };
  assert.deepEqual(days(leapOnly, "2025-02-01", "2025-03-31"), [
    "2025-02-28",
    "2025-03-29",
  ]);
});

test("monthly: deduplicated clamped dates consume exactly one count", () => {
  const rule: RecurrenceRule = {
    frequency: "monthly",
    start_day: "2025-01-30",
    month_days: [31, 29, 30, 31],
    end: { type: "count", count: 5 },
  };
  assert.deepEqual(days(rule, "2025-01-01", "2025-06-30"), [
    "2025-01-30",
    "2025-01-31",
    "2025-02-28",
    "2025-03-29",
    "2025-03-30",
  ]);
  assert.deepEqual(days(rule, "2025-02-01", "2025-04-30"), [
    "2025-02-28",
    "2025-03-29",
    "2025-03-30",
  ]);
});

test("exceptions: base count does not shift; additional dates are explicit", () => {
  const rule: RecurrenceRule = {
    frequency: "daily",
    start_day: "2026-01-01",
    end: { type: "count", count: 3 },
  };
  const overrides: RecurrenceExceptions = {
    include_days: ["2026-01-02", "2026-01-05", "2026-01-05", "2026-01-06"],
    exclude_days: ["2026-01-01", "2026-01-06", "2026-01-06", "2025-12-31"],
  };
  const snapshot = JSON.stringify({ rule, overrides });
  assert.deepEqual(days(rule, "2026-01-01", "2026-01-10", overrides), [
    "2026-01-02",
    "2026-01-03",
    "2026-01-05",
  ]);
  assert.deepEqual(days(rule, "2026-01-04", "2026-01-06", overrides), [
    "2026-01-05",
  ]);
  assert.equal(JSON.stringify({ rule, overrides }), snapshot);
});

test("additional dates must respect start and explicit date end", () => {
  const rule: RecurrenceRule = {
    frequency: "weekly",
    start_day: "2026-01-01",
    weekdays: [1],
    end: { type: "date", day: "2026-01-31" },
  };
  assert.deepEqual(
    days(rule, "2026-01-30", "2026-02-01", {
      include_days: ["2026-01-31"],
    }),
    ["2026-01-31"],
  );
  for (const include of ["2025-12-31", "2026-02-01"])
    assert.throws(
      () => days(rule, "2026-01-01", "2026-01-31", { include_days: [include] }),
      RangeError,
    );
});

test("far future: jump count in constant-calendar arithmetic, not history walk", () => {
  const monthly: RecurrenceRule = {
    frequency: "monthly",
    start_day: "0001-01-01",
    month_days: [29, 30, 31],
    end: { type: "count", count: 299969 },
  };
  assert.deepEqual(days(monthly, "9999-12-01", "9999-12-31"), [
    "9999-12-29",
    "9999-12-30",
  ]);
  const cycle: RecurrenceRule = {
    frequency: "monthly",
    start_day: "0001-01-01",
    month_days: [28, 29, 30, 31],
    end: { type: "count", count: 16497 },
  };
  assert.deepEqual(days(cycle, "0400-12-30", "0401-01-31"), [
    "0400-12-30",
    "0400-12-31",
  ]);
  const daily: RecurrenceRule = {
    frequency: "daily",
    start_day: "0001-01-01",
    end: { type: "count", count: Number.MAX_SAFE_INTEGER },
  };
  assert.deepEqual(days(daily, "9999-12-30", "9999-12-31"), [
    "9999-12-30",
    "9999-12-31",
  ]);
});

test("Gregorian century rules and date enumeration across DST boundaries", () => {
  for (const [year, lastDay] of [
    ["0100", "28"],
    ["0400", "29"],
    ["1900", "28"],
    ["2000", "29"],
  ] as const) {
    assert.deepEqual(
      days(
        {
          frequency: "monthly",
          start_day: "0001-01-01",
          month_days: [31],
        },
        year + "-02-01",
        year + "-02-29".replace("29", lastDay),
      ),
      [year + "-02-" + lastDay],
    );
  }
  for (const [from, through, expected] of [
    [
      "2026-03-07",
      "2026-03-10",
      ["2026-03-07", "2026-03-08", "2026-03-09", "2026-03-10"],
    ],
    [
      "2026-10-31",
      "2026-11-03",
      ["2026-10-31", "2026-11-01", "2026-11-02", "2026-11-03"],
    ],
  ] as const)
    assert.deepEqual(
      days({ frequency: "daily", start_day: "2026-01-01" }, from, through),
      expected,
    );
});

test("reject invalid, malformed, impossible dates and unknown fields", () => {
  for (const date of [
    "0000-01-01",
    "10000-01-01",
    "2026-1-01",
    "2025-02-29",
    "1900-02-29",
    "2026-02-30",
    "2026-04-31",
    "2026-00-01",
    "2026-13-01",
    "2026-01-00",
    "2026-01-01T00:00:00Z",
    "2026-01-01\n",
  ]) {
    assert.equal(
      recurrenceRule.safeParse({ frequency: "daily", start_day: date }).success,
      false,
      date,
    );
    assert.equal(
      recurrenceWindow.safeParse({ from_day: date, through_day: "2026-12-31" })
        .success,
      false,
      date,
    );
    assert.equal(
      recurrenceExceptions.safeParse({ include_days: [date] }).success,
      false,
      date,
    );
  }
  for (const rule of [
    { frequency: "weekly", weekdays: [] },
    { frequency: "weekly", weekdays: [0] },
    { frequency: "weekly", weekdays: [8] },
    { frequency: "weekly", weekdays: [1.5] },
    { frequency: "monthly", month_days: [] },
    { frequency: "monthly", month_days: [32] },
    { frequency: "yearly" },
    { frequency: "daily", interval: 2 },
    { frequency: "daily", end: { type: "count", count: 0 } },
    { frequency: "daily", end: { type: "count", count: 1.5 } },
    {
      frequency: "daily",
      end: { type: "count", count: Number.MAX_SAFE_INTEGER + 1 },
    },
    {
      frequency: "daily",
      end: { type: "count", count: 13, day: "2026-01-01" },
    },
    { frequency: "daily", end: { type: "date", day: "2025-12-31" } },
  ])
    assert.equal(
      recurrenceRule.safeParse({ start_day: "2026-01-01", ...rule }).success,
      false,
    );
});

const iso = (date: Date) => date.toISOString().slice(0, 10);
const add = (day: string, n: number) => {
  const date = new Date(day + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + n);
  return iso(date);
};

test("query window bound is inclusive and independent of series lifetime", () => {
  const rule: RecurrenceRule = { frequency: "daily", start_day: "0001-01-01" };
  const from = "9000-01-01";
  assert.equal(
    days(rule, from, add(from, MAX_RECURRENCE_WINDOW_DAYS - 1)).length,
    MAX_RECURRENCE_WINDOW_DAYS,
  );
  assert.throws(() => days(rule, from, add(from, MAX_RECURRENCE_WINDOW_DAYS)));
  assert.throws(() => days(rule, "2026-12-31", "2026-01-01"));
  assert.equal(
    recurrenceExceptions.safeParse({
      include_days: Array(MAX_RECURRENCE_WINDOW_DAYS + 1).fill("2026-01-01"),
    }).success,
    false,
  );
});

// Independent, deliberately simple oracle: walk UTC days over a short
// fixture, count matching date-only rules after the start, then filter.
// Unlike production, this is not used for unbounded history.
function oracle(rule: RecurrenceRule, through: string) {
  const result: string[] = [];
  for (let day = rule.start_day; day <= through; day = add(day, 1)) {
    const dt = new Date(day + "T00:00:00Z");
    const last = new Date(dt);
    last.setUTCMonth(dt.getUTCMonth() + 1, 0);
    const match =
      rule.frequency === "daily" ||
      (rule.frequency === "weekly" &&
        rule.weekdays.includes(dt.getUTCDay() || 7)) ||
      (rule.frequency === "monthly" &&
        rule.month_days.some(
          (d) => Math.min(d, last.getUTCDate()) === dt.getUTCDate(),
        ));
    if (rule.end?.type === "date" && day > rule.end.day) break;
    if (match) result.push(day);
    if (rule.end?.type === "count" && result.length === rule.end.count) break;
  }
  return result;
}

test("optimized ranks agree with independent oracle across partial windows", () => {
  let seed = 0xcafe;
  const random = (bound: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % bound;
  };
  for (let i = 0; i < 80; i++) {
    // Includes non-leap 1900, leap 2000, and a long interval beyond the start.
    const start_day = add(i % 2 ? "1898-01-01" : "1998-01-01", random(365));
    const from = add(start_day, random(2400));
    const through = add(from, random(360));
    const end = { type: "count", count: random(500) + 1 } as const;
    const rule: RecurrenceRule =
      i % 2
        ? {
            frequency: "weekly",
            start_day,
            weekdays: [random(7) + 1, random(7) + 1],
            end,
          }
        : {
            frequency: "monthly",
            start_day,
            month_days: [random(31) + 1, 28, 29, 30, 31],
            end,
          };
    assert.deepEqual(
      days(rule, from, through),
      oracle(rule, through).filter((d) => d >= from),
    );
  }
});

test("weekly far-future count and adjacent-window stability", () => {
  const utc = (day: string) => new Date(day + "T00:00:00Z").getTime();
  const lastMonday = "9999-12-27";
  const count = (utc(lastMonday) - utc("0001-01-01")) / (7 * 86400000) + 1;
  assert.ok(Number.isInteger(count));
  const weekly: RecurrenceRule = {
    frequency: "weekly",
    start_day: "0001-01-01",
    weekdays: [1],
    end: { type: "count", count: count - 1 },
  };
  assert.deepEqual(days(weekly, "9999-12-20", "9999-12-31"), ["9999-12-20"]);
  assert.deepEqual(
    days(
      { ...weekly, end: { type: "count", count } },
      "9999-12-20",
      "9999-12-31",
    ),
    ["9999-12-20", lastMonday],
  );
  const monthly: RecurrenceRule = {
    frequency: "monthly",
    start_day: "2025-01-30",
    month_days: [29, 30, 31],
    end: { type: "count", count: 5 },
  };
  const exceptions: RecurrenceExceptions = {
    include_days: ["2025-02-28", "2025-04-04"],
    exclude_days: ["2025-02-28", "2025-03-29"],
  };
  const full = days(monthly, "2025-01-01", "2025-06-30", exceptions);
  assert.deepEqual(full, [
    "2025-01-30",
    "2025-01-31",
    "2025-03-30",
    "2025-04-04",
  ]);
  assert.deepEqual(full, [
    ...days(monthly, "2025-01-01", "2025-02-28", exceptions),
    ...days(monthly, "2025-03-01", "2025-06-30", exceptions),
  ]);
});
