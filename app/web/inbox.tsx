import React, { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  CalendarCheck,
  Inbox,
  ArrowRight,
  Archive,
  Undo2,
  Pencil,
} from "lucide-react";
import {
  inboxCommand,
  type InboxItem,
  type InboxResult,
} from "@life/contracts";
import { csrf } from "./data";
import "./inbox.css";

type Draft = {
  original: InboxItem;
  action: "edit" | "route_task" | "route_journal";
  title: string;
  text: string;
  day: string;
  time: string;
  calendar: boolean;
};
export function InboxView({
  target,
  sid,
  page,
  go,
  changed,
  allowTask = true,
  allowJournal = true,
}: {
  allowTask?: boolean;
  allowJournal?: boolean;
  target?: { id: string };
  sid: string;
  page: number;
  go: (p: number) => void;
  changed: () => void;
}) {
  const [items, set] = useState<InboxItem[]>(),
    [draft, edit] = useState<Draft>(),
    [capture, type] = useState(""),
    [archived, archive] = useState(false);
  const [error, fail] = useState(""),
    [busy, wait] = useState(false),
    [notice, say] = useState("");
  const seq = useRef(0),
    pending = useRef<{ signature: string; key: string } | undefined>(undefined);
  const here = page === 5;
  const allowed = useRef({ task: allowTask, journal: allowJournal });
  allowed.current = { task: allowTask, journal: allowJournal };
  const canRoute = (action: unknown) =>
    (action !== "route_task" && action !== "route_journal") ||
    (action === "route_task" && allowed.current.task) ||
    (action === "route_journal" && allowed.current.journal);
  useEffect(() => {
    if (draft && !canRoute(draft.action)) {
      edit(undefined);
      pending.current = undefined;
      say("");
      fail("Раздел скрыт. Запись осталась во входящих.");
    }
  }, [allowTask, allowJournal, draft]);
  async function request(path: string, body?: object) {
    const token = body ? await csrf() : undefined;
    if (body && !canRoute((body as { action?: unknown }).action))
      throw Error("Раздел скрыт. Запись осталась во входящих.");
    const r = await fetch(path, {
      method: body ? "POST" : "GET",
      headers: {
        "x-session-id": sid,
        ...(body && {
          "content-type": "application/json",
          "x-csrf-token": token!,
        }),
      },
      body: body && JSON.stringify(body),
    });
    if (r.status === 401) window.dispatchEvent(new Event("life-expired"));
    if (!r.ok)
      throw Error(
        [404, 409].includes(r.status)
          ? "Запись изменилась. Сверьте версии."
          : r.status === 422
            ? "Введите короткое название задачи."
            : "Не удалось выполнить запрос.",
      );
    return r.json();
  }
  const consumed = useRef<typeof target>(undefined);
  useEffect(() => {
    if (!target || consumed.current === target) return;
    consumed.current = target;
    if (draft || busy) {
      fail("Сначала завершите редактирование открытой записи.");
      return;
    }
    archive(false);
    let live = true;
    request("/api/inbox")
      .then((result) => {
        if (!live) return;
        const item = result.find((x: { id: string }) => x.id === target.id);
        if (!item) {
          fail("Запись больше недоступна.");
          return;
        }
        set(result);
        start(item, "edit");
      })
      .catch(() => {
        if (live) fail("Не удалось открыть запись.");
      });
    return () => {
      live = false;
    };
  }, [target, draft, busy]);
  async function refresh() {
    const n = ++seq.current;
    try {
      const data = await request("/api/inbox?archived=" + archived);
      if (seq.current === n) set(data);
    } catch {
      if (seq.current === n) fail("Не удалось обновить входящие.");
    }
  }
  useEffect(() => {
    if (!here) return;
    const sync = () => {
      if (!document.hidden) void refresh();
    };
    sync();
    const timer = setInterval(sync, 10000);
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      seq.current++;
      clearInterval(timer);
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [page, archived]);
  const latest = draft && items?.find((i) => i.id === draft.original.id);
  const stale = draft && latest?.version !== draft.original.version;
  function start(original: InboxItem, action: Draft["action"]) {
    if (!canRoute(action)) {
      fail("Раздел скрыт.");
      return;
    }
    fail("");
    say("");
    edit({
      original,
      action,
      title:
        action === "route_task" && original.text.length <= 160
          ? original.text
          : "",
      text: original.text,
      day: "",
      time: "",
      calendar: false,
    });
  }
  async function submit(body: object) {
    if (busy) return;
    if (!canRoute((body as { action?: unknown }).action)) {
      fail("Раздел скрыт. Запись осталась во входящих.");
      return;
    }
    const signature = JSON.stringify(body);
    if (pending.current?.signature !== signature)
      pending.current = { signature, key: crypto.randomUUID() };
    const parsed = inboxCommand.safeParse({
      ...body,
      key: pending.current.key,
    });
    if (!parsed.success) {
      fail("Проверьте текст, дату и длину названия.");
      return;
    }
    wait(true);
    fail("");
    say("");
    try {
      const result: InboxResult = await request("/api/inbox", parsed.data);
      pending.current = undefined;
      if (parsed.data.action === "create") {
        type("");
        if (!here && archived) view(false);
        say("Сохранено во входящих");
      } else {
        edit(undefined);
        say(
          result.target === "task"
            ? "Задача создана"
            : result.target === "journal"
              ? "Запись добавлена в дневник"
              : parsed.data.action === "archive"
                ? "В архиве"
                : parsed.data.action === "restore"
                  ? "Возвращено во входящие"
                  : "Изменения сохранены",
        );
        if (result.target) changed();
      }
      if (here) await refresh();
    } catch (e) {
      if (here) await refresh();
      fail(
        e instanceof Error && e.name === "Error"
          ? e.message
          : "Нет связи. Повторите попытку.",
      );
    } finally {
      wait(false);
    }
  }
  function save() {
    if (!draft || !latest || !canRoute(draft.action)) return;
    const { action, title, text, day, time, calendar } = draft;
    const base = { action, id: latest.id, version: latest.version };
    if (action === "edit") return submit({ ...base, text });
    return submit({
      ...base,
      day,
      title: title.trim() || undefined,
      ...(action === "route_task"
        ? { show_on_calendar: calendar }
        : { time: time || undefined }),
    });
  }
  function view(value: boolean) {
    archive(value);
    set(undefined);
    fail("");
    say("");
  }
  if (!here && page !== 0) return null;
  return (
    <div className="inbox">
      {(!here || !archived) && (
        <section className="capture">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submit({ action: "create", text: capture });
            }}
          >
            <label>
              <span>
                <Inbox size={18} /> Быстрая запись
              </span>
              <textarea
                disabled={busy}
                aria-label="Текст во входящие"
                rows={2}
                placeholder="Запишите мысль, разберите позже…"
                value={capture}
                onChange={(e) => type(e.target.value)}
              />
            </label>
            <div className="ibActions">
              <small>{capture.length} / 4000</small>
              <button
                className="primary"
                disabled={
                  busy ||
                  !capture.trim() ||
                  capture.length > 4000 ||
                  (here && !!draft)
                }
              >
                Во входящие <ArrowRight />
              </button>
            </div>
          </form>
        </section>
      )}
      {notice && (
        <p role="status">
          {notice}
          {!here && <button onClick={() => go(5)}>Открыть входящие</button>}
        </p>
      )}
      {error && (
        <p role="alert">
          {error}
          {here && (
            <button
              onClick={() => {
                fail("");
                refresh();
              }}
            >
              Обновить входящие
            </button>
          )}
        </p>
      )}
      {here && (
        <>
          <header>
            <h2>
              {archived ? "Архив" : "К разбору"} · {items?.length ?? "…"}
            </h2>
            <button disabled={busy || !!draft} onClick={() => view(!archived)}>
              {archived ? (
                <>
                  <Undo2 />К списку
                </>
              ) : (
                <>
                  <Archive />
                  Архив
                </>
              )}
            </button>
          </header>
          {draft && canRoute(draft.action) && (
            <section>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!stale) save();
                }}
              >
                <h2>
                  {draft.action === "edit"
                    ? "Редактирование"
                    : draft.action === "route_task"
                      ? "Новая задача"
                      : "Запись дневника"}
                </h2>
                {draft.action === "edit" ? (
                  <label>
                    Текст входящего
                    <textarea
                      rows={5}
                      required
                      autoFocus
                      disabled={busy}
                      value={draft.text}
                      onChange={(e) => edit({ ...draft, text: e.target.value })}
                    />
                  </label>
                ) : (
                  <>
                    <p className="ibText">{draft.original.text}</p>
                    <label>
                      {draft.action === "route_task"
                        ? "Название задачи"
                        : "Заголовок записи"}
                      <input
                        autoFocus
                        disabled={busy}
                        value={draft.title}
                        placeholder={
                          draft.action === "route_task"
                            ? "До 160 символов"
                            : "Необязательно"
                        }
                        required={draft.action === "route_task"}
                        onChange={(e) =>
                          edit({ ...draft, title: e.target.value })
                        }
                      />
                    </label>
                    {draft.action === "route_task" &&
                      draft.title.trim() !== draft.original.text && (
                        <small>
                          Укажите короткое название. Полный текст сохранится в
                          описании задачи.
                        </small>
                      )}
                    <label>
                      Дата распределения
                      <input
                        type="date"
                        required
                        disabled={busy}
                        value={draft.day}
                        onChange={(e) =>
                          edit({ ...draft, day: e.target.value })
                        }
                      />
                    </label>
                    {draft.action === "route_task" ? (
                      <label>
                        <span>
                          <input
                            type="checkbox"
                            disabled={busy}
                            checked={draft.calendar}
                            onChange={(e) =>
                              edit({ ...draft, calendar: e.target.checked })
                            }
                          />
                          Показать в календаре
                        </span>
                      </label>
                    ) : (
                      <label>
                        Время события (необязательно)
                        <input
                          type="time"
                          disabled={busy}
                          value={draft.time}
                          onChange={(e) =>
                            edit({ ...draft, time: e.target.value })
                          }
                        />
                      </label>
                    )}
                  </>
                )}
                {stale && (
                  <div role="alert">
                    {latest ? (
                      <>
                        <b>Сохранённая версия изменилась</b>
                        <p className="ibText">{latest.text}</p>
                        <button
                          type="button"
                          onClick={() => start(latest, draft.action)}
                        >
                          Загрузить сохранённую версию
                        </button>
                      </>
                    ) : (
                      "Запись уже распределена или перенесена в архив. Можно скопировать черновик."
                    )}
                  </div>
                )}
                <div className="ibActions">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      edit(undefined);
                      fail("");
                    }}
                  >
                    Отмена
                  </button>
                  {!stale ? (
                    <button
                      className="primary"
                      disabled={
                        busy ||
                        draft.title.trim().length > 160 ||
                        draft.text.trim().length > 4000 ||
                        (draft.action === "route_task" && !draft.title.trim())
                      }
                    >
                      {draft.action === "edit"
                        ? "Сохранить изменения"
                        : "Перенести"}
                    </button>
                  ) : (
                    latest &&
                    draft.action === "edit" && (
                      <button type="button" disabled={busy} onClick={save}>
                        Применить мой текст
                      </button>
                    )
                  )}
                </div>
              </form>
            </section>
          )}
          {items?.length === 0 && (
            <small>{archived ? "Архив пуст" : "Всё разобрано"}</small>
          )}
          {items?.map((i) => (
            <section
              key={i.id}
              className="ibCard"
              aria-current={i.id === draft?.original.id ? "true" : undefined}
            >
              <small>{new Date(i.created_at).toLocaleString("ru")}</small>
              <p className="ibText">{i.text}</p>
              <div className="ibChoices">
                {!archived && (
                  <>
                    {allowTask && (
                      <button
                        disabled={busy || !!draft}
                        onClick={() => start(i, "route_task")}
                      >
                        <CalendarCheck />В задачу
                      </button>
                    )}
                    {allowJournal && (
                      <button
                        disabled={busy || !!draft}
                        onClick={() => start(i, "route_journal")}
                      >
                        <BookOpen />В дневник
                      </button>
                    )}
                    <button
                      disabled={busy || !!draft}
                      onClick={() => start(i, "edit")}
                    >
                      <Pencil />
                      Изменить
                    </button>
                  </>
                )}
                <button
                  disabled={busy || !!draft}
                  onClick={() =>
                    submit({
                      action: archived ? "restore" : "archive",
                      id: i.id,
                      version: i.version,
                    })
                  }
                >
                  {archived ? (
                    <>
                      <Undo2 />
                      Вернуть
                    </>
                  ) : (
                    <>
                      <Archive />В архив
                    </>
                  )}
                </button>
              </div>
            </section>
          ))}
        </>
      )}
    </div>
  );
}
