import React from "react";
import { CalendarDays, Repeat2 } from "lucide-react";
import {
  recurrenceRule,
  recurrenceWindow,
  recurrenceExceptions,
  listOccurrenceDays,
  type RecurrenceRule,
  type RecurrenceExceptions,
} from "@life/contracts";
import "./schedule.css";

const modes = {
  once: "Один раз",
  daily: "Каждый день",
  weekly: "По неделям",
  monthly: "По месяцам",
};
const endings = {
  never: "Без окончания",
  date: "До даты",
  count: "После N повторений",
};
const week = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const month = Array.from({ length: 31 }, (_, i) => String(i + 1));
export type ScheduleDraft = {
  start: string;
  frequency: keyof typeof modes;
  end: keyof typeof endings;
  until: string;
  count: string;
  weekly: number[];
  monthly: number[];
  skip: string;
  extra: string;
};
export const newSchedule = (start = ""): ScheduleDraft => ({
  start,
  frequency: "once",
  end: "never",
  until: "",
  count: "",
  weekly: [],
  monthly: [],
  skip: "",
  extra: "",
});
export type Schedule =
  | { rule: null; day: string }
  | { rule: RecurrenceRule; exceptions: RecurrenceExceptions };
type Result =
  { value: Schedule; days: string[] } | { value: null; error: string };
const single = (day: string) => ({ from_day: day, through_day: day });
export function evaluateSchedule(d: ScheduleDraft): Result {
  const invalid = (error: string) => ({ value: null, error });
  if (!recurrenceWindow.safeParse(single(d.start)).success)
    return invalid("Укажите дату начала.");
  if (d.frequency === "once")
    return { value: { rule: null, day: d.start }, days: [d.start] };
  const selection =
    d.frequency === "weekly"
      ? { weekdays: d.weekly }
      : d.frequency === "monthly"
        ? { month_days: d.monthly }
        : {};
  if (d.frequency !== "daily" && !d[d.frequency].length)
    return invalid(
      d.frequency === "weekly"
        ? "Выберите хотя бы один день недели."
        : "Выберите хотя бы одно число месяца.",
    );
  const end =
    d.end === "count"
      ? { type: d.end, count: /^[0-9]+$/.test(d.count) ? Number(d.count) : 0 }
      : d.end === "date"
        ? { type: d.end, day: d.until }
        : { type: d.end };
  const parsed = recurrenceRule.safeParse({
    frequency: d.frequency,
    start_day: d.start,
    end,
    ...selection,
  });
  if (!parsed.success)
    return invalid(
      d.end === "count"
        ? "Укажите целое число от 1 до 9 007 199 254 740 991."
        : "Укажите дату окончания не раньше начала.",
    );
  const rule = parsed.data;
  const overrides = recurrenceExceptions.safeParse({
    include_days: d.extra ? [d.extra] : [],
    exclude_days: d.skip ? [d.skip] : [],
  });
  if (
    !overrides.success ||
    [d.skip, d.extra].some(
      (day) =>
        day &&
        (day < d.start || (rule.end.type === "date" && day > rule.end.day)),
    )
  )
    return invalid("Выберите особые даты в пределах расписания.");
  // One exclusion at most. Through next December covers the first three
  // base matches at every supported frequency, even with that exclusion.
  const year = Math.min(9999, Number(d.start.slice(0, 4)) + 1);
  const through_day = String(year).padStart(4, "0") + "-12-31";
  const days = listOccurrenceDays(
    rule,
    { from_day: d.start, through_day },
    overrides.data,
  );
  if (days.length < 3 && d.extra > through_day)
    days.push(...listOccurrenceDays(rule, single(d.extra), overrides.data));
  return days.length
    ? { value: { rule, exceptions: overrides.data }, days: days.slice(0, 3) }
    : invalid(
        "Нет дат для выполнения. Измените дни, окончание или исключение.",
      );
}

export function TaskSchedule({
  draft: d,
  seriesOnly = false,
  savedDates = false,
  habit = false,
  effectiveMin,
  onChange,
}: {
  draft: ScheduleDraft;
  seriesOnly?: boolean;
  savedDates?: boolean;
  habit?: boolean;
  effectiveMin?: string;
  onChange: (draft: ScheduleDraft, value: Schedule | null) => void;
}) {
  const result = evaluateSchedule(d);
  function update(patch: Partial<ScheduleDraft>) {
    const next = { ...d, ...patch };
    onChange(next, evaluateSchedule(next).value);
  }
  function date(label: string, key: "start" | "until" | "skip" | "extra") {
    return (
      <label>
        {label}
        <input
          name={key === "start" ? "day" : undefined}
          type="date"
          min={
            key === "start"
              ? effectiveMin || "0001-01-01"
              : d.start || "0001-01-01"
          }
          max="9999-12-31"
          required={key === "start" || key === "until"}
          value={d[key]}
          onChange={(e) => update({ [key]: e.target.value })}
        />
      </label>
    );
  }
  function choices<K extends "frequency" | "end">(
    key: K,
    items: Record<ScheduleDraft[K], string>,
  ) {
    return (
      <div className="scChoice">
        {(Object.keys(items) as ScheduleDraft[K][])
          .filter((k) => !seriesOnly || k !== "once")
          .map((k) => (
            <button
              type="button"
              key={k}
              aria-pressed={d[key] === k}
              onClick={() => update({ [key]: k })}
            >
              {items[k]}
            </button>
          ))}
      </div>
    );
  }
  const group =
    d.frequency === "weekly" || d.frequency === "monthly" ? d.frequency : null;
  return (
    <div className="schedule">
      <h2>
        <Repeat2 aria-hidden />
        Расписание
      </h2>
      <fieldset>
        <legend>Повторение</legend>
        {choices("frequency", modes)}
      </fieldset>
      {date(
        d.frequency === "once"
          ? "Дата"
          : effectiveMin
            ? "Действует с"
            : "Дата начала",
        "start",
      )}
      {group && (
        <fieldset>
          <legend>{group === "weekly" ? "Дни недели" : "Числа месяца"}</legend>
          <div className="scDays">
            {(group === "weekly" ? week : month).map((name, i) => {
              const n = i + 1,
                selected = d[group].includes(n);
              return (
                <button
                  type="button"
                  key={name}
                  aria-pressed={selected}
                  onClick={() =>
                    update({
                      [group]: selected
                        ? d[group].filter((v) => v !== n)
                        : [...d[group], n].sort((a, b) => a - b),
                    })
                  }
                >
                  {name}
                </button>
              );
            })}
          </div>
          {group === "monthly" && (
            <p>
              Если числа нет в месяце, берём последний день. Совпавшие даты
              считаются один раз.
            </p>
          )}
        </fieldset>
      )}
      {d.frequency !== "once" && (
        <>
          <fieldset>
            <legend>Окончание</legend>
            {choices("end", endings)}
            {d.end === "date" && date("Последняя дата включительно", "until")}
            {d.end === "count" && (
              <>
                <label>
                  Количество повторений
                  <input
                    inputMode="numeric"
                    required
                    value={d.count}
                    onChange={(e) => update({ count: e.target.value })}
                  />
                </label>
                <p>
                  Первое выполнение входит в число повторений. Пропуск не
                  продлевает серию.
                </p>
              </>
            )}
          </fieldset>
          {habit ? (
            <p>
              Добавить день или отметить выходной можно в истории привычек после
              сохранения.
            </p>
          ) : savedDates ? (
            <p>
              Пропуск и добавление дат доступны в «Планы → Все серии» после
              сохранения.
            </p>
          ) : (
            <details>
              <summary>
                Особые даты
                {(d.extra || d.skip) &&
                  " · " + [d.extra, d.skip].filter(Boolean).length}
              </summary>
              {date("Пропустить", "skip")}
              {date("Добавить", "extra")}
              <p>
                Дополнительная дата не входит в счётчик. При совпадении
                приоритет у пропуска.
              </p>
            </details>
          )}
        </>
      )}
      <div className="scPreview" aria-live="polite" aria-atomic="true">
        {result.value ? (
          <>
            <b>
              <CalendarDays aria-hidden />
              {d.frequency === "once" ? "Дата выполнения" : "Первые даты"}
            </b>
            <div>
              {result.days.map((day) => (
                <time key={day} dateTime={day}>
                  {day.split("-").reverse().join(".")}
                </time>
              ))}
            </div>
          </>
        ) : (
          <span role="alert">{result.error}</span>
        )}
      </div>
    </div>
  );
}
