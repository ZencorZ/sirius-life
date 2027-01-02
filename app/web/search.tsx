import React, { useState, useRef } from "react";
import {
  sections,
  searchOutput,
  type SearchPage,
  type SearchInput,
} from "@life/contracts";
import { Search } from "lucide-react";
import { csrf } from "./data";
import "./search.css";
type Kind = SearchInput["section"];
const names = { tasks: "Задачи", journal: "Дневник", inbox: "Входящие" };
export function GlobalSearch({
  sid,
  select,
  allowedSections = sections,
  mode = "legacy",
  preferencesVersion,
  onPreferencesChanged,
}: {
  sid: string;
  allowedSections?: readonly Kind[];
  mode?: "legacy" | "preferences";
  preferencesVersion?: number;
  onPreferencesChanged?: () => void;
  select: (section: Kind, id: string) => Promise<boolean>;
}) {
  const [q, type] = useState(""),
    [results, set] = useState<Partial<Record<Kind, SearchPage>>>({}),
    [message, say] = useState(""),
    [busy, wait] = useState(false);
  const sequence = useRef(0);
  const active = useRef(true),
    controller = useRef<AbortController | undefined>(undefined);
  React.useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      sequence.current++;
      controller.current?.abort();
    };
  }, []);
  function clear(value = "") {
    sequence.current++;
    controller.current?.abort();
    type(value);
    set({});
    say("");
    wait(false);
  }
  async function find(next?: Kind) {
    const n = ++sequence.current;
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    if (!q.trim() || q.length > 160) {
      say("Введите от 1 до 160 символов");
      return;
    }
    wait(true);
    say("");
    try {
      const token = await csrf(request.signal);
      if (!active.current || n !== sequence.current || request.signal.aborted)
        return;
      const pages = await Promise.all(
        (next
          ? allowedSections.includes(next)
            ? [next]
            : []
          : allowedSections
        ).map(async (section) => {
          const prev = next ? (results[section]?.items ?? []) : [];
          const r = await fetch(
            mode === "legacy"
              ? "/api/search"
              : "/api/account-preferences/search",
            {
              method: "POST",
              signal: request.signal,
              headers: {
                "content-type": "application/json",
                "x-session-id": sid,
                "x-csrf-token": token,
              },
              body: JSON.stringify({ section, query: q, offset: prev.length }),
            },
          );
          request.signal.throwIfAborted();
          if (!active.current || n !== sequence.current)
            throw new DOMException("Inactive search", "AbortError");
          if (r.status === 401) window.dispatchEvent(new Event("life-expired"));
          if (!r.ok) throw Error();
          const raw = await r.json();
          let page: SearchPage;
          if (mode === "preferences") {
            if (
              !raw ||
              typeof raw !== "object" ||
              Object.keys(raw).length !== 2 ||
              !Number.isInteger(raw.preferences_version) ||
              raw.preferences_version < 1 ||
              raw.preferences_version > 2147483647
            )
              throw Error();
            if (
              preferencesVersion !== undefined &&
              raw.preferences_version !== preferencesVersion
            ) {
              if (active.current && n === sequence.current) {
                clear(q);
                onPreferencesChanged?.();
                say("Настройки изменились. Повторите поиск.");
              }
              throw Error();
            }
            page = searchOutput.parse(raw.page);
          } else page = searchOutput.parse(raw);
          return [
            section,
            { ...page, items: [...prev, ...page.items] },
          ] as const;
        }),
      );
      if (n !== sequence.current) return;
      set({ ...results, ...Object.fromEntries(pages) });
      if (!next && pages.every(([, p]) => !p.items.length))
        say("Совпадений нет. Попробуйте другую фразу.");
    } catch {
      if (n === sequence.current) say("Поиск недоступен. Повторите попытку.");
    } finally {
      if (n === sequence.current) wait(false);
    }
  }
  return (
    <div className="globalSearch">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void find();
        }}
      >
        <input
          type="search"
          aria-label="Глобальный поиск"
          placeholder={allowedSections.map((k) => names[k]).join(", ")}
          value={q}
          onChange={(e) => clear(e.target.value)}
        />
        <button disabled={busy} aria-label="Найти" className="primary">
          <Search size={18} />
        </button>
      </form>
      <div role="status">{busy ? "Ищем…" : message}</div>
      {allowedSections.map((k) => {
        const page = results[k];
        if (!page?.items.length) return null;
        return (
          <section key={k}>
            <h3>{names[k]}</h3>
            {page.items.map((i) => (
              <button
                type="button"
                className="hit"
                key={i.id}
                disabled={busy}
                onClick={async () => {
                  try {
                    if (!active.current || !allowedSections.includes(k)) return;
                    if (await select(k, i.id)) clear();
                    else
                      say("Сначала завершите редактирование открытой записи.");
                  } catch {
                    say("Запись недоступна. Обновите поиск.");
                  }
                }}
              >
                {i.title && <strong>{i.title}</strong>}
                {i.excerpt && <span>{i.excerpt}</span>}
                {i.day && <small>{i.day.split("-").reverse().join(".")}</small>}
              </button>
            ))}
            {page.more && (
              <button type="button" disabled={busy} onClick={() => find(k)}>
                Показать ещё
              </button>
            )}
          </section>
        );
      })}
      {Object.keys(results).length > 0 && (
        <button onClick={() => clear()}>Закрыть поиск</button>
      )}
    </div>
  );
}
