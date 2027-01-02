import React, { useEffect, useLayoutEffect, useState, useRef } from "react";
import {
  type RecurringTaskOperation as Op,
  type RecurringTaskOccurrence as Item,
  type RecurringTaskSeries as Series,
  recurringTaskOperation,
  recurringTaskSeriesPage,
  recurringTaskSeries,
  recurringTaskOccurrencePage,
  recurringOwnerOccurrencePage,
  recurringTaskCreated,
} from "@life/contracts";
import { Circle, CircleCheck, Repeat2 } from "lucide-react";
import { csrf } from "./data";
import { TaskSchedule, newSchedule, evaluateSchedule } from "./schedule";

export const localSeries = ["localhost", "127.0.0.1", "[::1]"].includes(
  location.hostname,
);
async function call(
  sid: string,
  op: Op,
  signal: AbortSignal,
  current: () => boolean,
) {
  function check() {
    signal.throwIfAborted();
    if (!current()) throw new DOMException("Inactive series", "AbortError");
  }
  check();
  const parsed = recurringTaskOperation.safeParse(op);
  if (!parsed.success) throw Error("Проверьте название, даты и расписание.");
  const token = await csrf(signal);
  check();
  const r = await fetch("/api/recurring-tasks", {
    signal,
    method: "POST",
    headers: {
      "x-session-id": sid,
      "x-csrf-token": token,
      "content-type": "application/json",
    },
    body: JSON.stringify(parsed.data),
  });
  check();
  if (r.status === 401) window.dispatchEvent(new Event("life-expired"));
  if (!r.ok)
    throw Error(
      [409, 404].includes(r.status)
        ? "Данные изменились или дата недоступна. Откройте серию заново."
        : r.status === 400
          ? "Проверьте даты и параметры серии."
          : "Сервис расписаний недоступен.",
    );
  const result: unknown = await r.json();
  check();
  return result;
}
const format = (d: string) => d.split("-").reverse().join(".");
function ref(o: Item) {
  const { series_id, series_version, original_day, occurrence_version } = o;
  return {
    series_id,
    series_version,
    original_day,
    occurrence_version,
    key: crypto.randomUUID(),
  };
}
function draftFor({ rule: r }: Series) {
  return {
    ...newSchedule(r.start_day),
    frequency: r.frequency,
    weekly: r.frequency === "weekly" ? r.weekdays : [],
    monthly: r.frequency === "monthly" ? r.month_days : [],
    end: r.end.type,
    until: r.end.type === "date" ? r.end.day : "",
    count: r.end.type === "count" ? String(r.end.count) : "",
  };
}
export function useSeries(
  sid: string,
  page: number,
  today: string,
  day: string,
  last: Date,
  enabled: boolean,
) {
  const [month, setMonth] = useState(today.slice(0, 7));
  const range = page === 0 ? today : page === 1 ? month : day.slice(0, 7);
  const from_day = page === 0 ? today : range + "-01";
  const end = new Date(from_day + "T12:00Z");
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  const through_day =
    page === 0
      ? today
      : range + "-" + String((page === 2 ? last : end).getUTCDate());
  const [data, setData] = useState<{
    range: string;
    items: Item[];
    series: Series[];
  }>();
  const [err, error] = useState(""),
    [loadErr, loadError] = useState(false),
    [busy, setBusy] = useState(false),
    [rev, refresh] = useState(0);
  const [selected, select] = useState<Item>(),
    [editor, edit] = useState<Series>(),
    [draft, setDraft] = useState(newSchedule()),
    [special, specialDay] = useState(""),
    [info, inspect] = useState<{
      series: Series;
      items: Item[];
      date: string;
    }>();
  const pending = useRef<Op | null>(null);
  const gate = useRef({ enabled, generation: 0 });
  if (gate.current.enabled !== enabled)
    gate.current = { enabled, generation: gate.current.generation + 1 };
  const lifetime = useRef(new AbortController());
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    if (!enabled) {
      setData(undefined);
      close();
      setBusy(false);
      loadError(false);
      setDraft(newSchedule());
      setTitle("");
      setShow(false);
      specialDay("");
      setMonth(today.slice(0, 7));
    }
    return () => controller.abort();
  }, [enabled, sid]);
  const visible = localSeries && enabled && page < 3;
  const calendar_only = page === 2;
  const view = page + ":" + range;
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController(),
      signal = AbortSignal.any([controller.signal, lifetime.current.signal]),
      generation = gate.current.generation;
    let stale = false,
      running = false;
    const current = () =>
      !stale &&
      gate.current.enabled &&
      gate.current.generation === generation &&
      !signal.aborted;
    async function load() {
      if (running || !current()) return;
      running = true;
      try {
        const items: Item[] = [],
          series: Series[] = [];
        for (let offset_series = 0; current(); offset_series += 20) {
          const x = recurringOwnerOccurrencePage.parse(
            await call(
              sid,
              {
                action: "list_owner_occurrences",
                from_day,
                through_day,
                calendar_only,
                limit_series: 20,
                offset_series,
              },
              signal,
              current,
            ),
          );
          items.push(...x.occurrences);
          if (!x.more_series) break;
        }
        if (page === 1)
          for (let offset = 0; current(); offset += 50) {
            const x = recurringTaskSeriesPage.parse(
              await call(
                sid,
                { action: "list_series", offset, limit: 50 },
                signal,
                current,
              ),
            );
            series.push(...x.series);
            if (!x.more) break;
          }
        if (current()) {
          setData({
            range: view,
            items: items.sort((a, b) =>
              a.display_day.localeCompare(b.display_day),
            ),
            series,
          });
          loadError(false);
        }
      } catch {
        if (current()) loadError(true);
      } finally {
        running = false;
      }
    }
    void load();
    const timer = setInterval(load, 30000);
    window.addEventListener("focus", load);
    return () => {
      stale = true;
      controller.abort();
      clearInterval(timer);
      window.removeEventListener("focus", load);
    };
  }, [sid, view, rev, visible]);
  const items = visible && data?.range === view ? data.items : [];
  const rows =
    page === 2
      ? items.filter((o) => o.display_day === day && o.show_on_calendar)
      : items;
  function close() {
    edit(undefined);
    select(undefined);
    inspect(undefined);
    error("");
    pending.current = null;
  }
  async function act(
    f: (signal: AbortSignal, current: () => boolean) => Promise<void>,
  ) {
    const generation = gate.current.generation,
      signal = lifetime.current.signal;
    const current = () =>
      gate.current.enabled &&
      gate.current.generation === generation &&
      !signal.aborted;
    if (busy || !localSeries || !current()) return;
    setBusy(true);
    error("");
    try {
      await f(signal, current);
    } catch (e) {
      if (!current()) return;
      error(
        e instanceof Error && e.name === "Error" && e.message
          ? e.message
          : "Нет связи. Повторите попытку без изменения полей.",
      );
    } finally {
      if (current()) setBusy(false);
    }
  }
  async function write(op: Extract<Op, { key: string }>, after?: () => void) {
    await act(async (signal, current) => {
      const fingerprint = (x: Op) => JSON.stringify({ ...x, key: null });
      const request =
        pending.current && fingerprint(pending.current) === fingerprint(op)
          ? pending.current
          : op;
      pending.current = request;
      const result = await call(sid, request, signal, current);
      if (!current()) return;
      if (op.action === "create_series" || op.action === "edit_series")
        recurringTaskCreated.parse(result);
      close();
      setData(undefined);
      refresh((i) => i + 1);
      after?.();
    });
  }
  const [title, setTitle] = useState(""),
    [show, setShow] = useState(false);
  const dirty =
    editor &&
    (editor.title !== title ||
      editor.show_on_calendar !== show ||
      JSON.stringify(draft) !== JSON.stringify(draftFor(editor)));
  function open(s: Series, date: string) {
    setTitle(s.title);
    setShow(s.show_on_calendar);
    close();
    edit(s);
    setDraft(draftFor(s));
    specialDay(date);
  }
  function check(s: Series) {
    void act(async (signal, current) => {
      const x = recurringTaskOccurrencePage.parse(
        await call(
          sid,
          {
            action: "list_occurrences",
            series_id: s.series_id,
            from_day: special,
            through_day: special,
            include_cancelled: true,
          },
          signal,
          current,
        ),
      );
      if (x.series.series_version !== s.series_version)
        throw Error("Серия изменилась. Откройте её заново.");
      if (!current()) return;
      inspect({ series: x.series, items: x.occurrences, date: special });
    });
  }
  const message = err && <p role="alert">{err}</p>;
  const cancel = (
    <button type="button" disabled={busy} onClick={close}>
      Закрыть
    </button>
  );
  const panel = visible && (
    <section className="series">
      <header>
        <h2>
          <Repeat2 size={18} /> Повторяющиеся задачи
        </h2>
        {page === 1 && (
          <label>
            Месяц
            <input
              type="month"
              value={month}
              min="0001-01"
              max="9999-12"
              onChange={(e) => {
                if (e.target.value && e.target.validity.valid)
                  setMonth(e.target.value);
              }}
            />
          </label>
        )}
      </header>
      {loadErr && (
        <p role="alert">
          Не удалось обновить расписание.{" "}
          <button onClick={() => refresh((i) => i + 1)}>
            Повторить загрузку
          </button>
        </p>
      )}
      {!editor && !selected && message}
      {editor && (
        <div className="seriesBox">
          <form
            key={editor.series_id}
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget),
                v = evaluateSchedule(draft).value;
              if (!v?.rule) return;
              void write({
                action: "edit_series",
                series_id: editor.series_id,
                series_version: editor.series_version,
                key: crypto.randomUUID(),
                effective_from: draft.start,
                rule: v.rule,
                title: String(f.get("seriesTitle")),
                details: editor.details,
                show_on_calendar: f.has("show"),
              });
            }}
          >
            <label>
              Название серии
              <input
                autoFocus
                required
                name="seriesTitle"
                maxLength={160}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </label>
            <p>
              Новое правило действует с даты начала. Счётчик начнётся заново.
              Выполненные и ранее изменённые экземпляры сохранятся.
            </p>
            <TaskSchedule
              draft={draft}
              onChange={setDraft}
              seriesOnly
              savedDates
            />
            <label>
              <input
                type="checkbox"
                name="show"
                checked={show}
                onChange={(e) => setShow(e.target.checked)}
              />
              В календаре
            </label>
            <button
              className="primary"
              disabled={busy || !evaluateSchedule(draft).value}
            >
              Изменить с этой даты
            </button>
            {cancel}
          </form>
          {message}
          {!dirty && (
            <details>
              <summary>Особые даты сохранённой серии</summary>
              <p>
                Укажите дату показа, в том числе после переноса. Дополнительный
                день не входит в счётчик повторений.
              </p>
              <label>
                Дата экземпляра
                <input
                  type="date"
                  value={special}
                  onChange={(e) => {
                    specialDay(e.target.value);
                    inspect(undefined);
                  }}
                />
              </label>
              <button disabled={busy || !special} onClick={() => check(editor)}>
                Проверить дату
              </button>
              {info && info.date === special && (
                <>
                  {info.items.map((o) => (
                    <div key={o.original_day}>
                      {o.title} · {format(o.original_day)}
                      <button
                        disabled={busy || !!o.completed_at}
                        onClick={() =>
                          write({
                            ...ref(o),
                            action: o.cancelled
                              ? "restore_occurrence"
                              : "cancel_occurrence",
                          })
                        }
                      >
                        {o.cancelled ? "Восстановить" : "Пропустить"}
                      </button>
                    </div>
                  ))}
                  {!info.items.length && (
                    <button
                      disabled={busy}
                      onClick={() =>
                        write({
                          action: "add_occurrence",
                          series_id: editor.series_id,
                          series_version: info.series.series_version,
                          original_day: special,
                          occurrence_version: 0,
                          key: crypto.randomUUID(),
                        })
                      }
                    >
                      Добавить дату
                    </button>
                  )}
                </>
              )}
            </details>
          )}
        </div>
      )}

      {selected && (
        <div className="seriesBox">
          <form
            key={selected.series_id + selected.original_day}
            onSubmit={(e) => {
              e.preventDefault();
              void write({
                ...ref(selected),
                action: "edit_occurrence",
                display_day: String(new FormData(e.currentTarget).get("move")),
              });
            }}
          >
            <strong>
              {selected.title} · {format(selected.original_day)}
            </strong>
            <label>
              Перенести на
              <input
                name="move"
                autoFocus
                type="date"
                required
                defaultValue={selected.display_day}
              />
            </label>
            <button className="primary" disabled={busy}>
              Перенести
            </button>
            {!selected.completed_at && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  write({ ...ref(selected), action: "cancel_occurrence" })
                }
              >
                Пропустить этот раз
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                act(async (signal, current) => {
                  const s = recurringTaskSeries.parse(
                    await call(
                      sid,
                      {
                        action: "get_series",
                        series_id: selected.series_id,
                      },
                      signal,
                      current,
                    ),
                  );
                  if (!current()) return;
                  open(s, selected.original_day);
                  setDraft({ ...draftFor(s), start: selected.original_day });
                })
              }
            >
              Изменить серию с этой даты
            </button>
            {cancel}
          </form>
          {message}
        </div>
      )}
      {page === 1 && data?.range === view && data.series.length > 0 && (
        <details>
          <summary>Все серии · {data.series.length}</summary>
          {data.series.map((s) => (
            <button
              key={s.series_id}
              disabled={busy || !!selected || !!editor}
              onClick={() => open(s, s.rule.start_day)}
            >
              {s.title} · с {format(s.rule.start_day)}
            </button>
          ))}
        </details>
      )}
      {!rows.length &&
        !loadErr &&
        (data?.range === view ? (
          <small>На выбранный период повторов нет</small>
        ) : (
          "Загрузка…"
        ))}
      {rows.map((o) => (
        <article key={o.series_id + o.original_day}>
          <button
            disabled={busy || !!selected || !!editor}
            aria-label={
              o.completed_at ? "Отменить выполнение" : "Выполнить повтор"
            }
            onClick={() =>
              write({
                ...ref(o),
                action: o.completed_at
                  ? "reopen_occurrence"
                  : "complete_occurrence",
              })
            }
          >
            {o.completed_at ? <CircleCheck /> : <Circle />}
          </button>
          <button
            className="task"
            disabled={busy || !!selected || !!editor}
            onClick={() => {
              close();
              select(o);
            }}
          >
            <span>
              {o.completed_at ? <s>{o.title}</s> : o.title}
              <small>
                {format(o.display_day)}
                {o.original_day !== o.display_day
                  ? " · с " + format(o.original_day)
                  : o.added
                    ? " · дополнительно"
                    : ""}
              </small>
            </span>
          </button>
        </article>
      ))}
    </section>
  );
  return {
    items,
    panel,
    busy: enabled && busy,
    write,
    message: enabled && message,
    close,
    editing: enabled && (!!editor || !!selected),
  };
}
