import React, { useState, useEffect, useLayoutEffect, useRef } from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Flame,
  Plus,
  Leaf,
} from "lucide-react";
import {
  habitOperation,
  recurrenceRule,
  habitOwnerHistory,
  habitStreak,
  habitCreated,
  habitDay,
  localDay,
  type HabitView,
  type HabitOperation,
  type HabitHistoryDay,
  type HabitHistory,
} from "@life/contracts";
import { TaskSchedule, newSchedule, evaluateSchedule } from "./schedule";
import { csrf } from "./data";
import "./habits.css";

type Write = Extract<HabitOperation, { key: string }>;
type Row = HabitHistory & { streak: string };
class Conflict extends Error {}
class BadInput extends Error {}
async function api(sid: string, op: HabitOperation, cancel?: AbortSignal) {
  const timeout = AbortSignal.timeout(20000);
  const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
  const body = habitOperation.safeParse(op);
  if (!body.success) throw new BadInput();
  const token = await csrf(signal);
  signal.throwIfAborted();
  const r = await fetch("/api/habits", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-session-id": sid,
      "x-csrf-token": token,
    },
    body: JSON.stringify(body.data),
    signal,
  });
  signal.throwIfAborted();
  if (r.status === 401) window.dispatchEvent(new Event("life-expired"));
  if ([404, 409].includes(r.status)) throw new Conflict();
  if ([400, 403].includes(r.status)) throw new BadInput();
  if (!r.ok) throw Error();
  const result: unknown = await r.json();
  signal.throwIfAborted();
  return result;
}
const format = (d: string) => d.split("-").reverse().join(".");
const shift = (d: string, n: number) =>
  new Date(Date.parse(d + "T12:00Z") + n * 86400000).toISOString().slice(0, 10);
function monday(d: string) {
  return shift(d, -((new Date(d + "T12:00Z").getUTCDay() + 6) % 7));
}
const labels = {
  done: "Выполнено",
  missed: "Пропуск",
  skipped: "Выходной",
  pending: "Сегодня",
  upcoming: "В плане",
};
const modes = { active: "Активна", paused: "На паузе", archived: "В архиве" };
const init = (today: string) => ({
  ...newSchedule(today),
  frequency: "daily" as const,
});
const key = () => crypto.randomUUID();
function id(h: HabitView) {
  return { habit_id: h.habit_id, habit_version: h.habit_version, key: key() };
}
function scheduled({ habit: h, days }: HabitHistory) {
  return (
    h.today_mode === "active" &&
    days.some((d) => d.day === h.today && !d.skipped)
  );
}
const size = 20;
export function Habits({
  sid,
  page,
  today,
  zone,
  go,
}: {
  sid: string;
  page: number;
  today: string;
  zone: string;
  go: (p: number) => void;
}) {
  const history = page === 6,
    visible = history || page === 0;
  const [anchor, jump] = useState(""),
    [form, create] = useState(false),
    [title, name] = useState(""),
    [draft, change] = useState<ReturnType<typeof newSchedule>>(init(today));
  const [editor, edit] = useState<HabitView>(),
    [offset, turn] = useState(0),
    reads = useRef<AbortController | null>(null);
  const [data, setData] = useState<{
      view: string;
      rows: Row[];
      more: boolean;
    }>(),
    [error, fail] = useState(""),
    [offline, setOffline] = useState(false),
    [busy, wait] = useState(false),
    [retry, remember] = useState<Write>(),
    [rev, refresh] = useState(0);
  const lock = useRef(false);
  // Unmount on preference hide/account switch; cancel requests waiting for
  // CSRF and ignore any result from a previously active component.
  const lifetime = useRef(new AbortController());
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => {
      controller.abort();
      reads.current?.abort();
    };
  }, [sid]);
  const view = history ? anchor || today : today;
  const reload = () => refresh((i) => i + 1);
  const viewKey = [history, view, offset].join(":");
  const rows = data?.view === viewKey ? data.rows : undefined;
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    reads.current = controller;
    const signal = AbortSignal.any([
      controller.signal,
      lifetime.current.signal,
    ]);
    let stop = false,
      loading = false,
      retried = false;
    async function load() {
      if (loading || lock.current || signal.aborted) return;
      loading = true;
      const result: Row[] = [];
      try {
        // A margin on either side includes each habit's local week across date boundaries.

        const part = habitOwnerHistory.parse(
          await api(
            sid,
            {
              action: "list_owner_history",
              from_day: shift(view, -10),
              through_day: shift(view, 10),
              limit_habits: size,
              offset_habits: offset,
            },
            signal,
          ),
        );
        for (let i = 0; i < part.habits.length; i += 4) {
          if (signal.aborted) return;
          const chunk = await Promise.allSettled(
            part.habits.slice(i, i + 4).map(async (entry) => {
              const h = entry.habit;
              if (!history && !scheduled(entry))
                return { ...entry, streak: "" };
              const s = habitStreak.parse(
                await api(
                  sid,
                  { action: "streak_chunk", habit_id: h.habit_id },
                  signal,
                ),
              );
              if (
                s.snapshot.state_epoch !== h.state_epoch ||
                s.snapshot.habit_version !== h.habit_version ||
                s.today !== h.today
              )
                throw new Conflict();
              return { ...entry, streak: (s.complete ? "" : "≥") + s.count };
            }),
          );
          for (const part of chunk) {
            if (part.status === "rejected") throw part.reason;
            result.push(part.value);
          }
        }
        if (!stop && !lock.current && !signal.aborted) {
          setData({ view: viewKey, rows: result, more: part.more_habits });
          setOffline(false);
          retried = false;
        }
      } catch (e) {
        if (!stop && !signal.aborted) {
          if (e instanceof Conflict && !retried) {
            retried = true;
            setTimeout(() => {
              if (!stop) void load();
            }, 200);
            return;
          }
          setOffline(true);
          if (e instanceof Conflict)
            fail("Данные изменились. Обновите историю.");
        }
      } finally {
        loading = false;
      }
    }
    void load();
    const timer = setInterval(load, 45000);
    window.addEventListener("online", load);
    window.addEventListener("focus", load);
    return () => {
      stop = true;
      controller.abort();
      clearInterval(timer);
      window.removeEventListener("online", load);
      window.removeEventListener("focus", load);
    };
  }, [viewKey, visible, rev, sid, today]);
  async function send(op: Write) {
    const signal = lifetime.current.signal;
    if (lock.current || signal.aborted) return;
    lock.current = true;
    reads.current?.abort();
    wait(true);
    fail("");
    try {
      const response = await api(sid, op, signal);
      signal.throwIfAborted();
      if (op.action === "create_habit" || op.action === "edit_habit")
        habitCreated.parse(response);
      else habitDay.parse(response);
      if (op.action === "edit_habit" && editor) {
        edit(undefined);
        create(false);
        name("");
      }
      if (op.action === "create_habit") {
        create(false);
        name("");
        jump("");
      }
      remember(undefined);
      setData(undefined);
    } catch (e) {
      if (signal.aborted) return;
      if (e instanceof Conflict) {
        remember(undefined);
        setData(undefined);
        fail(
          "Данные изменились или дата вне расписания. Сверьте обновлённый список.",
        );
      } else if (e instanceof BadInput) {
        remember(undefined);
        fail("Проверьте параметры и доступ к привычке.");
      } else {
        remember(op);
        fail(
          "Нет подтверждения от сервера. Проверьте связь и повторите запрос.",
        );
      }
    } finally {
      lock.current = false;
      if (!signal.aborted) {
        wait(false);
        reload();
      }
    }
  }
  if (!visible) return null;
  const blocked = busy || offline || !!retry || !rows;
  const value = evaluateSchedule(draft).value;
  const list = history ? rows : rows?.filter(scheduled);
  const others = rows?.filter(
    (r) => !scheduled(r) && r.habit.today_mode !== "archived",
  );
  const fresh = rows?.find((r) => r.habit.habit_id === editor?.habit_id)?.habit;
  const stale =
    !!editor && fresh && fresh.habit_version !== editor.habit_version;
  const past = !!editor && draft.start < (fresh?.today ?? editor.today);
  function begin(h: HabitView) {
    const r = h.rule;
    edit(h);
    create(true);
    name(h.title);
    fail("");
    change({
      ...newSchedule(h.effective_from > h.today ? h.effective_from : h.today),
      frequency: r.frequency,
      weekly: r.frequency === "weekly" ? r.weekdays : [],
      monthly: r.frequency === "monthly" ? r.month_days : [],
      end: r.end.type,
      count: r.end.type === "count" ? String(r.end.count) : "",
      until: r.end.type === "date" ? r.end.day : "",
    });
  }

  function toggle(d: HabitHistoryDay) {
    const done = d.status === "done";
    return (
      <button
        type="button"
        role="checkbox"
        aria-checked={done}
        className="hbCheck"
        aria-label={d.title + " · " + format(d.day)}
        disabled={blocked}
        onClick={() =>
          send({
            action: done ? "reopen_day" : "mark_day",
            habit_id: d.habit_id,
            habit_version: d.habit_version,
            day: d.day,
            day_version: d.day_version,
            key: key(),
          })
        }
      >
        {done && <Check />}
      </button>
    );
  }
  return (
    <section className="hb" aria-label="Привычки">
      <header>
        <h2>
          <Leaf /> {history ? "История привычек" : "Привычки"}
        </h2>
        <button
          onClick={() => {
            jump("");
            go(history ? 0 : 6);
          }}
        >
          {history ? "К сегодня" : "История привычек"}
        </button>
        {!form && (
          <button
            className="primary"
            disabled={blocked}
            onClick={() => {
              edit(undefined);
              create(true);
              change(init(localDay(new Date(), zone)));
              name("");
              fail("");
            }}
          >
            <Plus />
            Привычка
          </button>
        )}
      </header>
      {offline && (
        <p role="alert">
          Не удалось обновить список.{" "}
          <button onClick={reload}>Обновить привычки</button>
        </p>
      )}
      {error && (
        <p role="alert">
          {error}
          {retry ? (
            <button disabled={busy} onClick={() => send(retry)}>
              Повторить запрос
            </button>
          ) : (
            <button onClick={() => fail("")}>Скрыть</button>
          )}
        </p>
      )}
      {form && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (editor) {
              if (blocked || past || stale || !value?.rule) return;
              if (
                editor.effective_from > editor.today &&
                draft.start <= editor.effective_from &&
                !confirm(
                  "Заменить запланированное правило от " +
                    format(editor.effective_from) +
                    "?",
                )
              )
                return;
              void send({
                ...id(editor),
                action: "edit_habit",
                title,
                details: editor.details,
                mode: editor.mode,
                rule: recurrenceRule.parse(value.rule),
                effective_from: draft.start,
              });
              return;
            }
            if (!blocked && value?.rule)
              void send({
                action: "create_habit",
                key: key(),
                title,
                details: null,
                rule: recurrenceRule.parse(value.rule),
                time_zone: zone,
              });
          }}
        >
          <fieldset disabled={busy || !!retry}>
            <label>
              Название привычки
              <input
                required
                autoFocus
                value={title}
                onChange={(e) => name(e.target.value)}
                maxLength={160}
              />
            </label>
            <small>Часовой пояс · {editor?.time_zone ?? zone}</small>
            {editor && (
              <small>
                С выбранной даты изменятся название и расписание. Счётчик
                повторов начнётся заново. Прошлые дни и сохранённые отметки
                останутся без изменений. Режим сохраняется.
              </small>
            )}
            {past && <p role="alert">Выберите сегодняшний или будущий день.</p>}
            {stale && fresh && (
              <p role="alert">
                Привычка изменилась. Черновик сохранён в форме.{" "}
                <button type="button" onClick={() => begin(fresh)}>
                  Загрузить сохранённую версию
                </button>
              </p>
            )}
            <TaskSchedule
              draft={draft}
              onChange={change}
              seriesOnly
              savedDates
              habit
              effectiveMin={fresh?.today ?? editor?.today}
            />
            <div className="hbActions">
              <button
                className="primary"
                disabled={
                  blocked || past || !!stale || !title.trim() || !value?.rule
                }
              >
                {editor ? "Сохранить изменения" : "Создать привычку"}
              </button>
              <button
                type="button"
                onClick={() => {
                  create(false);
                  edit(undefined);
                }}
              >
                Отмена
              </button>
            </div>
          </fieldset>
        </form>
      )}
      {history && (
        <div className="hbActions">
          <button
            aria-label="Предыдущая неделя"
            disabled={view < "0002-01-01"}
            onClick={() => {
              jump(shift(view, -7));
            }}
          >
            <ChevronLeft />
          </button>
          <input
            type="date"
            aria-label="День истории"
            min="0001-02-01"
            max="9999-11-30"
            value={view}
            onChange={(e) => {
              if (e.target.value && e.target.validity.valid) {
                jump(e.target.value);
              }
            }}
          />
          <button
            aria-label="Следующая неделя"
            disabled={view > "9998-12-31"}
            onClick={() => {
              jump(shift(view, 7));
            }}
          >
            <ChevronRight />
          </button>
          <button
            onClick={() => {
              jump("");
            }}
          >
            Текущая неделя
          </button>
        </div>
      )}
      {!rows && !offline && <small role="status">Загрузка привычек…</small>}
      {list?.length === 0 && !form && (
        <small>
          {history
            ? "История пока пуста"
            : rows?.length
              ? "На этой странице нет действий на сегодня"
              : "Нет активных привычек"}
        </small>
      )}
      {list?.map(({ habit: h, days, streak }) => {
        const current = days.find((d) => d.day === h.today);
        const target = history ? anchor || h.today : h.today;
        const start = monday(target);
        const date = target;
        const item = days.find((d) => d.day === date);
        const mode = h.today_mode;
        function status(next: HabitView["mode"]) {
          if (
            h.effective_from > h.today &&
            !confirm(
              "Заменить запланированное изменение от " +
                format(h.effective_from) +
                "?",
            )
          )
            return;
          void send({
            ...id(h),
            action: "edit_habit",
            mode: next,
            title: h.title,
            details: h.details,
            rule: h.rule,
            effective_from: h.today,
          });
        }
        return (
          <div className="hbCard" key={h.habit_id}>
            <div className="hbHead">
              {!history && current && !current.skipped && toggle(current)}
              <div>
                <b>{history ? h.title : (current?.title ?? h.title)}</b>
                <small>
                  {mode ? modes[mode] : "Ещё не началась"} · {format(h.today)} ·{" "}
                  {h.time_zone}
                </small>
                {h.effective_from > h.today && (
                  <small>
                    С {format(h.effective_from)} · {modes[h.mode]}
                  </small>
                )}
              </div>
              <span className="hbFire">
                <Flame />
                Серия {streak}
              </span>
            </div>
            <div className="hbWeek">
              {["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map((label, i) => {
                const day = shift(start, i),
                  d = days.find((x) => x.day === day);
                return (
                  <button
                    key={day}
                    className={d?.status ?? "off"}
                    aria-label={
                      format(day) + " · " + (d ? labels[d.status] : "Без плана")
                    }
                    aria-pressed={date === day}
                    onClick={() => {
                      jump(day);
                      if (!history) go(6);
                    }}
                  >
                    <span>{label}</span>
                    {day.slice(-2)}
                    <span>
                      {d?.status === "done"
                        ? "✓"
                        : d?.skipped
                          ? "○"
                          : d?.status === "missed"
                            ? "×"
                            : d
                              ? "•"
                              : "–"}
                    </span>
                  </button>
                );
              })}
            </div>
            {!history ? (
              <small>
                {current ? labels[current.status] : "Сегодня без плана"}
              </small>
            ) : (
              <>
                <div className="hbActions">
                  {item && !item.skipped && date <= h.today && toggle(item)}
                  <b>
                    {format(date)} · {item ? labels[item.status] : "Без плана"}
                    {item?.added ? " · дополнительно" : ""}
                  </b>
                  {item && item.title !== h.title && <span>{item.title}</span>}
                  {item && !item.completed_at && (
                    <button
                      disabled={blocked}
                      onClick={() =>
                        send({
                          ...id(h),
                          action: item.skipped ? "restore_day" : "skip_day",
                          day: date,
                          day_version: item.day_version,
                        })
                      }
                    >
                      {item.skipped ? "Вернуть в план" : "Сделать выходным"}
                    </button>
                  )}
                  {!item &&
                    (date < h.effective_from || h.mode === "active") &&
                    date >= h.rule.start_day &&
                    (h.rule.end.type !== "date" || date <= h.rule.end.day) && (
                      <button
                        disabled={blocked}
                        onClick={() =>
                          send({
                            ...id(h),
                            action: "add_day",
                            day: date,
                            day_version: 0,
                          })
                        }
                      >
                        Добавить день
                      </button>
                    )}
                </div>
                <div className="hbActions">
                  <button disabled={blocked || form} onClick={() => begin(h)}>
                    Изменить привычку
                  </button>
                  {mode === "active" && (
                    <button
                      disabled={blocked || form}
                      onClick={() => status("paused")}
                    >
                      Пауза
                    </button>
                  )}
                  {(mode === "paused" || mode === "archived") && (
                    <button
                      disabled={blocked || form}
                      onClick={() => status("active")}
                    >
                      Возобновить
                    </button>
                  )}
                  {mode !== "archived" && (
                    <button
                      disabled={blocked || form}
                      onClick={() => status("archived")}
                    >
                      В архив
                    </button>
                  )}
                  <small>Изменения режима действуют с сегодняшнего дня.</small>
                </div>
              </>
            )}
          </div>
        );
      })}
      {!history && !!others?.length && (
        <details className="hbOther">
          <summary>Без действий сегодня · {others.length}</summary>
          {others.map(({ habit: h, days }) => (
            <div key={h.habit_id}>
              <b>{h.title}</b>
              <small>
                {h.today_mode === "paused"
                  ? "На паузе"
                  : !h.today_mode
                    ? "Ещё не началась · " + format(h.effective_from)
                    : days.some((d) => d.day === h.today && d.skipped)
                      ? "Выходной"
                      : "Сегодня без плана"}
              </small>
            </div>
          ))}
        </details>
      )}
      {rows && (offset > 0 || data?.more) && (
        <div className="hbActions">
          <button
            disabled={!offset || busy || form}
            onClick={() => turn(offset - size)}
          >
            Назад
          </button>
          <span>Страница {offset / size + 1}</span>
          <button
            disabled={!data?.more || busy || form}
            onClick={() => turn(offset + size)}
          >
            Далее
          </button>
        </div>
      )}
      {history && (
        <small>
          ✓ Выполнено · × Пропуск · ○ Выходной · • В плане · – Без плана. Серия
          считается на сегодня. Выходной и незавершённый сегодняшний день её не
          прерывают.
        </small>
      )}
    </section>
  );
}
