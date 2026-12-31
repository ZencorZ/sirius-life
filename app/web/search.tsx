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
}: {
  sid: string;
  select: (section: Kind, id: string) => Promise<boolean>;
}) {
  const [q, type] = useState(""),
    [results, set] = useState<Partial<Record<Kind, SearchPage>>>({}),
    [message, say] = useState(""),
    [busy, wait] = useState(false);
  const sequence = useRef(0);
  function clear(value = "") {
    sequence.current++;
    type(value);
    set({});
    say("");
    wait(false);
  }
  async function find(next?: Kind) {
    const n = ++sequence.current;
    if (!q.trim() || q.length > 160) {
      say("Введите от 1 до 160 символов");
      return;
    }
    wait(true);
    say("");
    try {
      const token = await csrf();
      const pages = await Promise.all(
        (next ? [next] : sections).map(async (section) => {
          const prev = next ? (results[section]?.items ?? []) : [];
          const r = await fetch("/api/search", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-session-id": sid,
              "x-csrf-token": token,
            },
            body: JSON.stringify({ section, query: q, offset: prev.length }),
          });
          if (r.status === 401) window.dispatchEvent(new Event("life-expired"));
          if (!r.ok) throw Error();
          const page = searchOutput.parse(await r.json());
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
          placeholder="Задачи, дневник, входящие"
          value={q}
          onChange={(e) => clear(e.target.value)}
        />
        <button disabled={busy} aria-label="Найти" className="primary">
          <Search size={18} />
        </button>
      </form>
      <div role="status">{busy ? "Ищем…" : message}</div>
      {sections.map((k) => {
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
