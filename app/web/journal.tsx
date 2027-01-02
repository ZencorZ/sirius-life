import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BookOpen, Plus } from "lucide-react";
import {
  tones,
  type Entry,
  type JournalCommand,
  type Snapshot,
  type Mark,
} from "@life/contracts";
import { csrf } from "./data";
import "./journal.css";
type Draft = {
  entry?: Entry;
  day: string;
  time: string;
  title: string;
  text: string;
  base: Mark;
  mood: number | null;
};
const empty = { mood: null, moodVersion: 0 };
function label(m: number | null) {
  return m === null ? "Нет данных" : tones[m];
}
function date(d: string) {
  return d.split("-").reverse().join(".");
}
function options() {
  return tones.map((tone, i) => (
    <option key={tone} value={i}>
      {tone}
    </option>
  ));
}
export function Journal({
  target,
  sid,
  page,
  today,
}: {
  target?: { id: string };
  sid: string;
  page: number;
  today: string;
}) {
  const [data, set] = useState<Snapshot>(),
    [draft, edit] = useState<Draft>(),
    [error, fail] = useState(""),
    [busy, wait] = useState(false);
  const [q, search] = useState(""),
    [filter, filterByDay] = useState(""),
    [tone, filterByTone] = useState("");
  const sequence = useRef(0),
    pending = useRef<
      { signature: string; command: JournalCommand } | undefined
    >(undefined);
  const lifetime = useRef(new AbortController());
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, [sid]);
  const visible = [0, 3, 4].includes(page);
  async function send(path: string, body?: object) {
    const signal = lifetime.current.signal;
    signal.throwIfAborted();
    const token = body ? await csrf(signal) : undefined;
    signal.throwIfAborted();
    const response = await fetch(path, {
      method: body ? "POST" : "GET",
      signal,
      headers: {
        "x-session-id": sid,
        ...(body && {
          "content-type": "application/json",
          "x-csrf-token": token!,
        }),
      },
      body: body && JSON.stringify(body),
    });
    signal.throwIfAborted();
    if (response.status === 401)
      window.dispatchEvent(new Event("life-expired"));
    if (!response.ok && body && [400, 404, 409].includes(response.status))
      pending.current = undefined;
    if (!response.ok)
      throw Error(
        [409, 404].includes(response.status)
          ? "Данные изменились. Сверьте черновик с сохранённой версией."
          : "Не удалось выполнить запрос.",
      );
    const result = await response.json();
    signal.throwIfAborted();
    return result;
  }
  const consumed = useRef<typeof target>(undefined);
  useEffect(() => {
    if (!target || consumed.current === target) return;
    consumed.current = target;
    if (draft || busy) {
      fail("Сначала завершите редактирование открытой записи.");
      return;
    }
    search("");
    filterByDay("");
    filterByTone("");
    let live = true;
    send("/api/journal")
      .then((result) => {
        if (!live) return;
        const item = result.entries.find(
          (x: { id: string }) => x.id === target.id,
        );
        if (!item) {
          fail("Запись больше недоступна.");
          return;
        }
        set(result);
        open(item, item);
      })
      .catch(() => {
        if (live) fail("Не удалось открыть запись.");
      });
    return () => {
      live = false;
    };
  }, [target, draft, busy]);
  async function refresh() {
    const n = ++sequence.current;
    try {
      const result = await send("/api/journal");
      if (n === sequence.current) {
        set(result);
        fail("");
      }
    } catch {
      if (n === sequence.current) fail("Не удалось обновить дневник.");
    }
  }
  useEffect(() => {
    if (!visible) return;
    const sync = () => {
      if (!document.hidden) void refresh();
    };
    sync();
    const timer = setInterval(sync, 10000);
    window.addEventListener("focus", sync);
    window.addEventListener("journal-refresh", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      sequence.current++;
      clearInterval(timer);
      window.removeEventListener("focus", sync);
      window.removeEventListener("journal-refresh", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [page]);
  const mark = (day: string) => data?.marks.find((m) => m.day === day) ?? empty;
  function open(entry?: Entry, current?: Mark) {
    const day = entry?.day ?? (page === 0 ? today : filter);
    const base = current ?? mark(day);
    edit({
      entry,
      day,
      time: entry?.time ?? "",
      title: entry?.title ?? "",
      text: entry?.text ?? "",
      base,
      mood: base.mood,
    });
  }
  const latest =
    draft?.entry && data?.entries.find((e) => e.id === draft.entry?.id);
  const lost = draft?.entry && !latest;
  const moodChanged = draft && draft.mood !== draft.base.mood;
  const conflict =
    !!draft &&
    ((draft.entry && draft.entry.version !== latest?.version) ||
      (moodChanged && mark(draft.day).moodVersion !== draft.base.moodVersion));
  function close() {
    pending.current = undefined;
    edit(undefined);
    fail("");
  }
  async function save(remove = false) {
    if (!draft || busy || lost) return;
    const d = draft,
      original = d.entry;
    const day = original && d.day === original.day ? latest!.day : d.day;
    if (!remove && (!day || !d.text.trim())) {
      fail("Укажите дату и текст записи.");
      return;
    }
    if (moodChanged && day !== d.day && !remove) {
      fail("Дата изменилась. Выберите нужную дату заново.");
      return;
    }
    const fields = {
      day,
      time: d.time || null,
      title: d.title.trim() || null,
      text: d.text.trim(),
    };
    const patch = original
      ? Object.fromEntries(
          Object.entries(fields).filter(
            ([k, v]) => original[k as keyof Entry] !== v,
          ),
        )
      : {};
    const mood = moodChanged
      ? { mark: { mood: d.mood, moodVersion: mark(day).moodVersion } }
      : {};
    if (!remove && original && !Object.keys(patch).length && !moodChanged) {
      close();
      return;
    }
    const body = remove
      ? {
          action: "propose_delete",
          id: original!.id,
          version: original!.version,
        }
      : original
        ? {
            action: "edit",
            id: original.id,
            version: latest!.version,
            ...patch,
            ...mood,
          }
        : { action: "create", ...fields, ...mood };
    // A lost response can be followed by a refresh with a newer mood version. Replay the exact command.
    const signature = JSON.stringify([remove, d]);
    if (pending.current?.signature !== signature)
      pending.current = {
        signature,
        command: { ...body, key: crypto.randomUUID() } as JournalCommand,
      };
    wait(true);
    fail("");
    try {
      const result = await send("/api/journal", pending.current.command);
      if (remove) {
        const yes = confirm(
          "Безвозвратно удалить запись дневника за " +
            date(original!.day) +
            "? Если это последняя запись за день, настроение снимется.",
        );
        await send("/api/journal/decision", {
          target: "journal",
          action: yes ? "approve" : "reject",
          id: result.proposal,
        });
        pending.current = undefined;
        if (!yes) return;
      }
      close();
      search("");
      filterByDay("");
      filterByTone("");
      await refresh();
    } catch (e) {
      await refresh();
      fail(
        e instanceof Error && e.name === "Error"
          ? e.message
          : "Нет связи. Повторите попытку.",
      );
    } finally {
      wait(false);
    }
  }

  const moodDay = page === 0 ? today : filter;
  async function setMood(value: string) {
    wait(true);
    try {
      await send("/api/journal", {
        action: "mood",
        key: crypto.randomUUID(),
        day: moodDay,
        moodVersion: mark(moodDay).moodVersion,
        mood: value === "" ? null : Number(value),
      });
      await refresh();
    } catch {
      await refresh();
      fail("Не удалось изменить настроение. Проверьте актуальную отметку дня.");
    } finally {
      wait(false);
    }
  }
  if (!visible) return null;
  const rows = data?.entries.filter((e) =>
    page === 0
      ? e.day === today
      : page === 3 ||
        ((!filter || e.day === filter) &&
          (!tone || String(e.mood) === tone) &&
          (e.text + " " + (e.title ?? ""))
            .toLowerCase()
            .includes(q.toLowerCase())),
  );
  return (
    <div className="diary">
      <header>
        <h2>
          <BookOpen size={18} />{" "}
          {page === 3
            ? "События дневника"
            : page === 0
              ? "Дневник сегодня"
              : "Мои записи"}
        </h2>
        {page !== 3 && !draft && (
          <button className="primary" disabled={!data} onClick={() => open()}>
            <Plus />
            {page === 0 ? "Запись" : "Новая запись"}
          </button>
        )}
      </header>
      {error && (
        <p role="alert">
          {error} <button onClick={() => refresh()}>Обновить дневник</button>
        </p>
      )}
      {draft && (
        <section>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!conflict) void save();
            }}
          >
            <h2>{draft.entry ? "Запись дневника" : "Новая запись"}</h2>
            <div className="diaryFields">
              <label>
                Дата записи
                <input
                  type="date"
                  required
                  value={draft.day}
                  onChange={(e) => {
                    const day = e.target.value,
                      base = mark(day);
                    edit({ ...draft, day, base, mood: base.mood });
                  }}
                />
              </label>
              <label>
                Время записи
                <input
                  type="time"
                  value={draft.time}
                  onChange={(e) => edit({ ...draft, time: e.target.value })}
                />
              </label>
              <label>
                Настроение дня
                <select
                  disabled={!draft.day}
                  value={
                    (moodChanged ? draft.mood : mark(draft.day).mood) ?? ""
                  }
                  onChange={(e) =>
                    edit({
                      ...draft,
                      base: moodChanged ? draft.base : mark(draft.day),
                      mood:
                        e.target.value === "" ? null : Number(e.target.value),
                    })
                  }
                >
                  <option value="">Без отметки</option>
                  {options()}
                </select>
              </label>
            </div>
            <small>
              Отметка общая для всех записей этой даты. При переносе или
              удалении последней записи настроение этого дня снимется.
            </small>
            <label>
              Заголовок
              <input
                placeholder="Необязательно"
                maxLength={160}
                value={draft.title}
                onChange={(e) => edit({ ...draft, title: e.target.value })}
              />
            </label>
            <label>
              Текст записи
              <textarea
                required
                autoFocus
                maxLength={4000}
                rows={5}
                value={draft.text}
                onChange={(e) => edit({ ...draft, text: e.target.value })}
              />
            </label>
            {conflict && (
              <div role="alert">
                {lost ? (
                  "Запись удалена. Скопируйте текст перед закрытием."
                ) : (
                  <>
                    Данные изменились. Сейчас сохранено{" "}
                    <p>
                      {latest?.title} {latest?.text} {latest?.day}{" "}
                      {latest?.time} · {label(mark(draft.day).mood)}
                    </p>
                  </>
                )}
              </div>
            )}
            <div className="diaryActions">
              {!lost &&
                (conflict ? (
                  <button
                    type="button"
                    disabled={busy}
                    className="primary"
                    onClick={() => save()}
                  >
                    Применить мой черновик
                  </button>
                ) : (
                  <button disabled={busy} className="primary">
                    Сохранить запись
                  </button>
                ))}
              <button type="button" disabled={busy} onClick={close}>
                Закрыть
              </button>
              {draft.entry && !conflict && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => save(true)}
                >
                  Удалить запись
                </button>
              )}
            </div>
          </form>
        </section>
      )}
      {page === 4 && (
        <div className="diaryFields">
          <input
            aria-label="Поиск по дневнику"
            placeholder="Найти в дневнике"
            type="search"
            value={q}
            onChange={(e) => search(e.target.value)}
          />
          <input
            aria-label="Фильтр по дате"
            type="date"
            value={filter}
            onChange={(e) => filterByDay(e.target.value)}
          />
          <select
            aria-label="Фильтр настроения"
            value={tone}
            onChange={(e) => filterByTone(e.target.value)}
          >
            <option value="">Все настроения</option>
            <option value="null">Нет данных</option>
            {options()}
          </select>
        </div>
      )}
      {!draft && page !== 3 && moodDay && data && (
        <details className="dayMark">
          <summary>
            Настроение за {date(moodDay)} · {label(mark(moodDay).mood)}
          </summary>
          <label>
            Общая отметка дня
            <select
              disabled={busy}
              value={mark(moodDay).mood ?? ""}
              onChange={(e) => setMood(e.target.value)}
            >
              <option value="">Без отметки</option>
              {options()}
            </select>
          </label>
        </details>
      )}
      {rows?.length === 0 && <small>Записей нет</small>}
      {rows?.map((e) => (
        <button
          key={e.id}
          disabled={busy}
          aria-current={draft?.entry?.id === e.id ? "true" : undefined}
          className="note"
          data-tone={e.mood ?? "none"}
          onClick={() => {
            if (draft?.entry?.id !== e.id) {
              if (
                draft &&
                (draft.title !== (draft.entry?.title ?? "") ||
                  draft.text !== (draft.entry?.text ?? "") ||
                  draft.time !== (draft.entry?.time ?? "") ||
                  draft.day !== draft.entry?.day ||
                  moodChanged) &&
                !confirm(
                  "Открыть другую запись и отменить несохранённые изменения?",
                )
              )
                return;
              pending.current = undefined;
              fail("");
              open(e);
            }
            requestAnimationFrame(() =>
              document
                .querySelector<HTMLTextAreaElement>(".diary textarea")
                ?.focus(),
            );
          }}
        >
          <span className="stamp">
            {date(e.day)}
            {e.time ? " · " + e.time : ""}
            <span>{label(e.mood)}</span>
          </span>
          {e.title && <b>{e.title}</b>}
          <span className="excerpt">{e.text}</span>
        </button>
      ))}
    </div>
  );
}
