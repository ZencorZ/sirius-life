/// <reference types="vite/client" />
import { Habits } from "./habits";
import { localSeries, useSeries } from "./series";
import { TaskSchedule, newSchedule, evaluateSchedule } from "./schedule";
import { PreferencesView, usePreferences } from "./preferences";
import type {
  PreferenceGroup,
  PreferenceModule,
} from "../contracts/account-preferences";
import { GlobalSearch } from "./search";
import { InboxView } from "./inbox";
import { Inbox } from "lucide-react";
import { Journal } from "./journal";
import "./journal.css";
import { AccessPanel } from "./access";
import { Account } from "./auth";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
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
  Settings2,
  MoreHorizontal,
  Search,
  Leaf,
} from "lucide-react";
import { localDay, type Task, type Command } from "@life/contracts";
import { request, StaleTask } from "./data";
import "./style.css";
const habitsDev = import.meta.env.MODE === "habits";
const implementedPreferenceModules: readonly PreferenceModule[] = habitsDev
  ? ["tasks", "journal", "habits"]
  : ["tasks", "journal"];
const pages = [
  "Сегодня",
  "Планы",
  "Календарь",
  "Хронология",
  "Дневник",
  "Входящие",
  "Привычки",
  "Настройки",
];
const icons = [Sun, ListChecks, CalendarDays, History, BookOpen];
function Workspace({
  profile,
  showAccess,
  accountPreferences,
}: {
  profile: string;
  showAccess: boolean;
  accountPreferences: boolean;
}) {
  const preferences = usePreferences(
    profile,
    accountPreferences,
    implementedPreferenceModules,
  );
  const preferenceState = preferences.state;
  const legacy = preferenceState.kind === "unsupported";
  const navigation =
    preferenceState.kind === "ready"
      ? preferenceState.snapshot.navigation
      : undefined;
  const tasksEnabled = legacy || navigation?.modules.tasks === "visible";
  const journalEnabled = legacy || navigation?.modules.journal === "visible";
  const habitsEnabled = habitsDev && navigation?.modules.habits === "visible";
  const taskGate = useRef({ enabled: tasksEnabled, generation: 0 });
  if (taskGate.current.enabled !== tasksEnabled)
    taskGate.current = {
      enabled: tasksEnabled,
      generation: taskGate.current.generation + 1,
    };
  const taskAbort = useRef(new AbortController());
  const visibility = useRef({ tasks: tasksEnabled, journal: journalEnabled });
  if (
    visibility.current.tasks !== tasksEnabled ||
    visibility.current.journal !== journalEnabled
  )
    visibility.current = { tasks: tasksEnabled, journal: journalEnabled };
  const [more, setMore] = useState(false);
  const moreButton = useRef<HTMLButtonElement>(null);
  const [tasks, setTasks] = useState<Task[]>([]),
    [page, setPage] = useState(0),
    [editing, edit] = useState<Task | null | undefined>(),
    [error, fail] = useState(""),
    [busy, wait] = useState(true);
  const [target, seek] = useState<{ section: string; id: string }>();
  function go(p: number) {
    if (
      (p === 1 && !taskGate.current.enabled) ||
      (p === 4 && !visibility.current.journal) ||
      (p === 6 && !habitsEnabled) ||
      (p === 7 && legacy)
    )
      return;
    seek(undefined);
    setMore(false);
    if (page === 5 && p < 4 && !busy && tasksEnabled) void run();
    setPage(p);
  }
  useEffect(() => {
    if (
      (page === 1 && !tasksEnabled) ||
      (page === 4 && !journalEnabled) ||
      (page === 6 && !habitsEnabled) ||
      (page === 7 && legacy)
    ) {
      seek(undefined);
      setPage(0);
      setMore(false);
    }
  }, [page, tasksEnabled, journalEnabled, habitsEnabled, legacy]);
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
    if (!taskGate.current.enabled) return;
    const generation = taskGate.current.generation,
      signal = taskAbort.current.signal;
    const current = () =>
      taskGate.current.enabled &&
      taskGate.current.generation === generation &&
      !signal.aborted;
    wait(true);
    fail("");
    const change = body
      ? pending && JSON.stringify(pending.body) === JSON.stringify(body)
        ? pending
        : { body, key: crypto.randomUUID() }
      : undefined;
    if (change) remember(change);
    try {
      const result = await request(profile, change, signal);
      if (!current()) return;
      setTasks(result);
      if (change) closeEditor();
    } catch (e) {
      if (!current()) return;
      if (e instanceof StaleTask && editing) {
        try {
          const result = await request(profile, undefined, signal);
          if (current()) setTasks(result);
        } catch {
          if (current())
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
      if (current()) wait(false);
    }
  }

  function save(form: HTMLFormElement) {
    if (!taskGate.current.enabled || busy || !form.reportValidity()) return;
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
  useLayoutEffect(() => {
    taskAbort.current.abort();
    taskAbort.current = new AbortController();
    if (tasksEnabled) void run();
    else {
      setTasks([]);
      closeEditor();
      setSchedule(newSchedule(today));
      wait(false);
      seek((t) => (t?.section === "tasks" ? undefined : t));
    }
    return () => taskAbort.current.abort();
  }, [tasksEnabled]);
  useEffect(() => {
    if (!journalEnabled)
      seek((t) => (t?.section === "journal" ? undefined : t));
  }, [journalEnabled]);
  useEffect(() => {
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
  const series = useSeries(profile, page, today, day, last, tasksEnabled);
  const [schedule, setSchedule] = useState(newSchedule());
  const groupButton = (group: PreferenceGroup, desktop = false) => {
    const targetPage =
      group === "planning" && (tasksEnabled || habitsEnabled)
        ? tasksEnabled
          ? 1
          : 6
        : group === "personal" && journalEnabled
          ? 4
          : undefined;
    if (targetPage === undefined) return null;
    const Icon = targetPage === 6 ? Leaf : icons[targetPage];
    return (
      <React.Fragment key={group}>
        <button
          key={group}
          className={page === targetPage ? "on" : ""}
          aria-current={page === targetPage ? "page" : undefined}
          onClick={() => go(targetPage)}
        >
          <Icon />
          {pages[targetPage]}
        </button>
        {desktop &&
          group === "planning" &&
          tasksEnabled &&
          habitsEnabled &&
          globalButton(6, Leaf)}
      </React.Fragment>
    );
  };
  const globalButton = (p: number, Icon: typeof Sun, label = pages[p]) => (
    <button
      key={p}
      className={page === p ? "on" : ""}
      aria-current={page === p ? "page" : undefined}
      onClick={() => go(p)}
    >
      <Icon />
      {label}
    </button>
  );
  return (
    <>
      <aside>
        <strong>
          <Sparkle /> Sirius Life
        </strong>
        {legacy ? (
          <nav>
            {pages.slice(0, 5).map((p, i) => {
              const Icon = icons[i];
              return (
                <button
                  key={p}
                  className={i === page ? "on" : ""}
                  onClick={() => {
                    go(i);
                  }}
                >
                  <Icon />
                  {p}
                </button>
              );
            })}
          </nav>
        ) : (
          <>
            <nav className="prefsNav" aria-label="Разделы приложения">
              {globalButton(0, Sun)}
              <div className="prefsDesktop">
                {navigation?.visible_groups.map((g) => groupButton(g, true))}
                {globalButton(2, CalendarDays)}
                {globalButton(3, History)}
                {globalButton(7, Settings2)}
              </div>
              <div className="prefsMobile">
                {navigation?.mobile_quick_groups.map((g) => groupButton(g))}
                <button
                  type="button"
                  ref={moreButton}
                  className={more ? "on" : ""}
                  aria-expanded={more}
                  aria-controls="prefs-more"
                  onClick={() => setMore((v) => !v)}
                >
                  <MoreHorizontal />
                  Ещё
                </button>
              </div>
            </nav>
            {more && (
              <div
                className="prefsMore"
                id="prefs-more"
                role="navigation"
                aria-label="Ещё разделы"
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setMore(false);
                    moreButton.current?.focus();
                  }
                }}
              >
                {navigation?.more_groups.map((g) => groupButton(g))}
                {tasksEnabled && habitsEnabled && globalButton(6, Leaf)}
                {globalButton(2, CalendarDays)}
                {globalButton(3, History)}
                {globalButton(5, Inbox)}
                {globalButton(7, Settings2)}
                <button
                  type="button"
                  onClick={() => {
                    setMore(false);
                    document
                      .querySelector<HTMLInputElement>(
                        '[aria-label="Глобальный поиск"]',
                      )
                      ?.focus();
                  }}
                >
                  <Search />
                  Поиск
                </button>
              </div>
            )}
          </>
        )}
        <small>Остальные модули в разработке</small>
      </aside>
      <main>
        <GlobalSearch
          key={[
            legacy,
            tasksEnabled,
            journalEnabled,
            preferenceState.kind === "ready"
              ? preferenceState.snapshot.preferences.version
              : "?",
          ].join(":")}
          sid={profile}
          allowedSections={[
            ...(tasksEnabled ? ["tasks" as const] : []),
            ...(journalEnabled ? ["journal" as const] : []),
            "inbox",
          ]}
          mode={legacy ? "legacy" : "preferences"}
          preferencesVersion={
            preferenceState.kind === "ready"
              ? preferenceState.snapshot.preferences.version
              : undefined
          }
          onPreferencesChanged={() => void preferences.refresh(true)}
          select={async (section, id) => {
            if (section === "tasks") {
              if (
                !visibility.current.tasks ||
                busy ||
                series.busy ||
                series.editing ||
                editing !== undefined
              )
                return false;
              const seen = visibility.current;
              const fresh = await request(
                profile,
                undefined,
                taskAbort.current.signal,
              );
              if (seen !== visibility.current || !visibility.current.tasks)
                return false;
              const match = fresh.find((i) => i.id === id);
              if (!match) throw Error();
              setTasks(fresh);
              go(1);
              edit(match);
            } else {
              if (section === "journal" && !visibility.current.journal)
                return false;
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
          {tasksEnabled && page < 3 && (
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
        {habitsEnabled && (
          <Habits sid={profile} page={page} today={today} zone={zone} go={go} />
        )}
        <InboxView
          target={target?.section === "inbox" ? target : undefined}
          sid={profile}
          page={page}
          allowTask={tasksEnabled}
          allowJournal={journalEnabled}
          go={go}
          changed={() => {
            window.dispatchEvent(new Event("journal-refresh"));
            void run();
          }}
        />
        {journalEnabled && (
          <Journal
            target={target?.section === "journal" ? target : undefined}
            sid={profile}
            page={page}
            today={today}
          />
        )}
        {!legacy && (
          <div hidden={page !== 7}>
            <PreferencesView controller={preferences} />
          </div>
        )}
        {!legacy && preferenceState.kind === "error" && page !== 7 && (
          <section role="status">
            Настройки временно недоступны.{" "}
            <button onClick={() => go(7)}>Обновить настройки</button>
          </section>
        )}
        {!tasksEnabled && !journalEnabled && page === 3 && (
          <section>
            <p>Разделы скрыты или пока недоступны.</p>
            {!legacy && <button onClick={() => go(7)}>Настройки</button>}
          </section>
        )}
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
                          (tasksEnabled &&
                          (series.items.some(
                            (o) => o.show_on_calendar && o.display_day === date,
                          ) ||
                            tasks.some(
                              (t) => t.show_on_calendar && t.day === date,
                            ))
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
            {tasksEnabled && (error || conflict) && (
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
            {tasksEnabled && editing !== undefined && (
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
            {tasksEnabled && (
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
                            disabled={
                              editing !== undefined ||
                              series.busy ||
                              series.editing
                            }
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
                            disabled={
                              editing !== undefined ||
                              series.busy ||
                              series.editing
                            }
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
                                  ? new Date(t.completed_at!).toLocaleString(
                                      "ru",
                                    )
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
            )}
            {tasksEnabled && editing === undefined && series.panel}
          </>
        )}
      </main>
    </>
  );
}
createRoot(document.getElementById("root")!).render(
  <Account>
    {(sid, showAccess, accountPreferences) => (
      <Workspace
        showAccess={showAccess}
        accountPreferences={accountPreferences}
        key={sid + ":" + accountPreferences}
        profile={sid}
      />
    )}
  </Account>,
);
