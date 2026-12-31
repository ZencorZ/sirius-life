/// <reference types="vite/client" />
import { Habits } from "./habits";
import { localSeries, useSeries } from "./series";
import { TaskSchedule, newSchedule, evaluateSchedule } from "./schedule";
import { GlobalSearch } from "./search";
import { InboxView } from "./inbox";
import { Inbox } from "lucide-react";
import { Journal } from "./journal";
import "./journal.css";
import { AccessPanel } from "./access";
import { Account } from "./auth";
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  BookOpen,
  CalendarDays,
  Sun,
  ListChecks,
  History,
  Sparkle,
  Plus,
  Circle,
  CircleCheck,
  Trash2,
} from "lucide-react";
import { localDay, type Task, type Command } from "@life/contracts";
import { request, StaleTask } from "./data";
import "./style.css";
const habitsDev = import.meta.env.MODE === "habits";
const pages = [
  "Сегодня",
  "Планы",
  "Календарь",
  "Хронология",
  "Дневник",
  "Входящие",
  "Привычки",
];
const icons = [Sun, ListChecks, CalendarDays, History, BookOpen];
function Workspace({
  profile,
  showAccess,
}: {
  profile: string;
  showAccess: boolean;
}) {
  const [tasks, setTasks] = useState<Task[]>([]),
    [page, setPage] = useState(0),
    [editing, edit] = useState<Task | null | undefined>(),
    [error, fail] = useState(""),
    [busy, wait] = useState(true);
  const [target, seek] = useState<{ section: string; id: string }>();
  function go(p: number) {
    seek(undefined);
    setPage(p);
  }
  const [now, tick] = useState(new Date());
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today = localDay(now, zone);
  const [day, pick] = useState(today);
  const [pending, remember] = useState<{ body: Command; key: string }>();

  const latest = editing ? tasks.find((t) => t.id === editing.id) : undefined;
  const conflict = !!editing && latest?.version !== editing.version;
  function closeEditor() {
    edit(undefined);
    fail("");
    remember(undefined);
  }
  async function run(body?: Command) {
    wait(true);
    fail("");
    const change = body
      ? pending && JSON.stringify(pending.body) === JSON.stringify(body)
        ? pending
        : { body, key: crypto.randomUUID() }
      : undefined;
    if (change) remember(change);
    try {
      setTasks(await request(profile, change));
      if (change) closeEditor();
    } catch (e) {
      if (e instanceof StaleTask && editing) {
        try {
          setTasks(await request(profile));
        } catch {
          fail("Не удалось загрузить новую версию. Обновите список.");
        }
        return;
      }
      fail(
        e instanceof Error && e.name === "Error"
          ? e.message
          : "Нет связи. Повторите попытку.",
      );
    } finally {
      wait(false);
    }
  }

  function save(form: HTMLFormElement) {
    if (busy || !form.reportValidity()) return;
    const f = new FormData(form);
    const title = String(f.get("title")).trim(),
      day = String(f.get("day")),
      show_on_calendar = f.has("calendar");
    if (!editing && localSeries && schedule.frequency !== "once") {
      const v = evaluateSchedule(schedule).value;
      if (v?.rule)
        return series.write(
          {
            action: "create_series",
            title,
            show_on_calendar,
            rule: v.rule,
            key: crypto.randomUUID(),
          },
          closeEditor,
        );
      return;
    }
    if (!editing)
      return run({ action: "create", title, day, show_on_calendar });
    if (!latest) return;
    return run({
      action: "edit",
      id: editing.id,
      version: latest.version,
      title: title === editing.title ? latest.title : title,
      day: day === editing.day ? latest.day : day,
      show_on_calendar:
        show_on_calendar === editing.show_on_calendar
          ? latest.show_on_calendar
          : show_on_calendar,
    });
  }
  useEffect(() => {
    void run();
    const timer = setInterval(() => tick(new Date()), 15000);
    return () => clearInterval(timer);
  }, []);
  const rows = tasks.filter(
    (t) =>
      [
        t.day === today,
        true,
        t.show_on_calendar && t.day === day,
        !!t.completed_at,
      ][page],
  );
  if (page === 3)
    rows.sort((a, b) => b.completed_at!.localeCompare(a.completed_at!));
  const done = rows.filter((t) => t.completed_at).length;
  const first = new Date(day.slice(0, 7) + "-01T12:00:00Z");
  const last = new Date(first);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const series = useSeries(profile, page, today, day, last);
  const [schedule, setSchedule] = useState(newSchedule());
  return (
    <>
      <aside>
        <strong>
          <Sparkle /> Sirius Life
        </strong>
        <nav>
          {pages.slice(0, 5).map((p, i) => {
            const Icon = icons[i];
            return (
              <button
                key={p}
                className={i === page ? "on" : ""}
                onClick={() => {
                  if (page === 5 && i < 4 && !busy) void run();
                  go(i);
                }}
              >
                <Icon />
                {p}
              </button>
            );
          })}
        </nav>
        <small>Остальные модули в разработке</small>
      </aside>
      <main>
        <GlobalSearch
          sid={profile}
          select={async (section, id) => {
            if (section === "tasks") {
              if (busy || editing !== undefined) return false;
              const fresh = await request(profile);
              const match = fresh.find((i) => i.id === id);
              if (!match) throw Error();
              setTasks(fresh);
              go(1);
              edit(match);
            } else {
              seek({ section, id });
              setPage(section === "journal" ? 4 : 5);
            }
            return true;
          }}
        />
        <div className="ibNav">
          {showAccess && (
            <AccessPanel
              sid={profile}
              onChange={() => {
                window.dispatchEvent(new Event("journal-refresh"));
                run();
              }}
            />
          )}
          <button
            aria-current={page === 5 ? "page" : undefined}
            onClick={() => go(5)}
          >
            <Inbox />
            Входящие
          </button>
        </div>
        <small>
          {now.toLocaleDateString("ru", {
            weekday: "long",
            day: "numeric",
            month: "long",
          })}{" "}
          · {zone}
        </small>
        <header>
          <h1>{pages[page]}</h1>
          {page < 3 && (
            <button
              className="primary"
              disabled={
                busy || series.busy || series.editing || editing !== undefined
              }
              onClick={() => {
                series.close();
                setSchedule(newSchedule(page === 2 ? day : today));
                edit(null);
              }}
            >
              <Plus />
              Задача
            </button>
          )}
        </header>
        {habitsDev && (
          <Habits sid={profile} page={page} today={today} zone={zone} go={go} />
        )}
        <InboxView
          target={target?.section === "inbox" ? target : undefined}
          sid={profile}
          page={page}
          go={go}
          changed={() => {
            window.dispatchEvent(new Event("journal-refresh"));
            void run();
          }}
        />
        <Journal
          target={target?.section === "journal" ? target : undefined}
          sid={profile}
          page={page}
          today={today}
        />
        {page < 4 && (
          <>
            {page === 2 && (
              <section>
                <header>
                  <input
                    aria-label="Дата календаря"
                    type="date"
                    value={day}
                    onChange={(e) => {
                      if (e.target.value.length === 10) pick(e.target.value);
                    }}
                  />
                  <button onClick={() => pick(today)}>К сегодня</button>
                </header>
                <div className="grid">
                  {"Пн Вт Ср Чт Пт Сб Вс".split(" ").map((d) => (
                    <small key={d}>{d}</small>
                  ))}
                  {Array.from({ length: last.getUTCDate() }, (_, i) => {
                    const date =
                      day.slice(0, 8) + String(i + 1).padStart(2, "0");
                    return (
                      <button
                        style={{
                          gridColumnStart: i
                            ? undefined
                            : ((first.getUTCDay() + 6) % 7) + 1,
                        }}
                        key={date}
                        aria-label={date}
                        className={
                          (date === day ? "primary " : "") +
                          (series.items.some(
                            (o) => o.show_on_calendar && o.display_day === date,
                          ) ||
                          tasks.some(
                            (t) => t.show_on_calendar && t.day === date,
                          )
                            ? "dot"
                            : "")
                        }
                        onClick={() => pick(date)}
                      >
                        {i + 1}
                      </button>
                    );
                  })}
                </div>
              </section>
            )}
            {(error || conflict) && (
              <section role="alert">
                {error}
                {conflict &&
                  editing &&
                  (latest ? (
                    <div style={{ overflowWrap: "anywhere" }}>
                      <b>Задача изменена в другом окне</b>
                      <p>
                        Сохранена версия {latest.version}. В форме остался ваш
                        черновик. При повторной записи применятся только поля,
                        которые вы изменили.
                      </p>
                      {editing.title !== latest.title && (
                        <p>
                          Название: {editing.title} → {latest.title}
                        </p>
                      )}
                      {editing.day !== latest.day && (
                        <p>
                          Дата: {editing.day} → {latest.day}
                        </p>
                      )}
                      {editing.show_on_calendar !== latest.show_on_calendar && (
                        <p>
                          В календаре:{" "}
                          {latest.show_on_calendar ? "нет → да" : "да → нет"}
                        </p>
                      )}
                      {editing.completed_at !== latest.completed_at && (
                        <p>
                          Статус:{" "}
                          {latest.completed_at ? "выполнена" : "открыта"}
                        </p>
                      )}
                    </div>
                  ) : (
                    <p>
                      Задача удалена в другом окне. Черновик остался в форме.
                      Скопируйте нужный текст перед закрытием.
                    </p>
                  ))}
                <button disabled={busy} onClick={() => run()}>
                  Обновить список
                </button>
              </section>
            )}
            {editing !== undefined && (
              <section>
                <form
                  key={editing?.id ?? "new"}
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!conflict) save(e.currentTarget);
                  }}
                >
                  <label>
                    Название
                    <input
                      required
                      autoFocus
                      name="title"
                      maxLength={160}
                      defaultValue={editing?.title}
                    />
                  </label>
                  {editing?.details && (
                    <p className="taskDetails">{editing.details}</p>
                  )}
                  {!editing && localSeries ? (
                    <>
                      <TaskSchedule
                        draft={schedule}
                        onChange={setSchedule}
                        savedDates
                      />
                      {series.message}
                    </>
                  ) : (
                    <label>
                      Дата
                      <input
                        required
                        name="day"
                        type="date"
                        defaultValue={
                          editing?.day ?? (page === 2 ? day : today)
                        }
                      />
                    </label>
                  )}
                  <label>
                    <input
                      type="checkbox"
                      name="calendar"
                      defaultChecked={editing?.show_on_calendar ?? true}
                    />{" "}
                    В календаре
                  </label>
                  {conflict ? (
                    latest && (
                      <button
                        type="button"
                        className="primary"
                        disabled={busy || !!error}
                        onClick={(e) => save(e.currentTarget.form!)}
                      >
                        Применить мои изменения
                      </button>
                    )
                  ) : (
                    <button
                      disabled={
                        busy ||
                        series.busy ||
                        (!editing &&
                          localSeries &&
                          !evaluateSchedule(schedule).value)
                      }
                      className="primary"
                    >
                      Сохранить
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy || series.busy}
                    onClick={() => {
                      series.close();
                      closeEditor();
                    }}
                  >
                    {conflict
                      ? latest
                        ? "Принять сохранённую версию"
                        : "Закрыть черновик"
                      : "Отмена"}
                  </button>
                  {editing && !conflict && (
                    <button
                      type="button"
                      disabled={busy}
                      aria-label="Удалить"
                      onClick={() => {
                        if (confirm("Удалить задачу и факт выполнения?"))
                          run({
                            action: "delete",
                            id: editing.id,
                            version: editing.version,
                          });
                      }}
                    >
                      <Trash2 />
                    </button>
                  )}
                </form>
              </section>
            )}
            <section>
              <header>
                <h2>{page === 3 ? "Выполненные задачи" : "Личные задачи"}</h2>
                <small>
                  {done} из {rows.length}
                </small>
              </header>
              {busy
                ? "Загрузка…"
                : !rows.length && !error
                  ? "Нет данных"
                  : rows.map((t) => (
                      <article key={t.id}>
                        <button
                          disabled={editing !== undefined}
                          aria-label={
                            t.completed_at ? "Вернуть в планы" : "Выполнить"
                          }
                          onClick={() =>
                            run({
                              id: t.id,
                              version: t.version,
                              action: t.completed_at ? "reopen" : "complete",
                            })
                          }
                        >
                          {t.completed_at ? <CircleCheck /> : <Circle />}
                        </button>
                        <button
                          disabled={editing !== undefined}
                          className="task"
                          onClick={() => edit(t)}
                        >
                          <span>
                            {t.completed_at && page !== 3 ? (
                              <s>{t.title}</s>
                            ) : (
                              t.title
                            )}
                            <small>
                              {page === 3
                                ? new Date(t.completed_at!).toLocaleString("ru")
                                : new Date(
                                    t.day + "T12:00:00Z",
                                  ).toLocaleDateString("ru", {
                                    timeZone: "UTC",
                                  })}
                            </small>
                          </span>
                          {t.show_on_calendar && <CalendarDays />}
                        </button>
                      </article>
                    ))}
            </section>
            {editing === undefined && series.panel}
          </>
        )}
      </main>
    </>
  );
}
createRoot(document.getElementById("root")!).render(
  <Account>
    {(sid, showAccess) => (
      <Workspace showAccess={showAccess} key={sid} profile={sid} />
    )}
  </Account>,
);
