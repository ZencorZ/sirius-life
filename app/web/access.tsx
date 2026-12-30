import React, { useState } from "react";
import { csrf } from "./data";
type Access = {
  grants: { id: string; client: string; scopes: string[]; expires: string }[];
  journal: Access["proposals"];
  proposals: {
    target_type?: string;
    id: string;
    client: string;
    title: string;
    day: string;
    version: number;
  }[];
};
export function AccessPanel({
  sid,
  onChange,
}: {
  sid: string;
  onChange: () => void;
}) {
  const [data, set] = useState<Access>(),
    [busy, wait] = useState(false),
    [error, fail] = useState(false);
  async function load(action?: string, id?: string, target?: string) {
    wait(true);
    fail(false);
    try {
      const headers = { "x-session-id": sid };
      if (action) {
        const result = await fetch("/api/access", {
          method: "POST",
          headers: {
            ...headers,
            "x-csrf-token": await csrf(),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ action, id, target }),
        });
        if (!result.ok) throw Error();
        if (action === "approve") onChange();
      }
      const r = await fetch("/api/access", { headers });
      if (!r.ok) throw Error();
      set(await r.json());
    } catch {
      set(undefined);
      fail(true);
    } finally {
      wait(false);
    }
  }
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open) void load();
      }}
    >
      <summary>Доступ MCP</summary>
      <section style={{ overflowWrap: "anywhere" }}>
        <p>
          Разрешения выдаются при подключении клиента. Для изменения прав
          отзовите доступ и подключитесь заново.
        </p>
        {error && (
          <p role="alert">
            Данные устарели или недоступны. Обновите разрешения.
          </p>
        )}
        <button disabled={busy} onClick={() => load()}>
          Обновить разрешения
        </button>
        {data?.grants.length === 0 && <p>Нет активных разрешений</p>}
        {data?.grants.map((g) => (
          <div key={g.id}>
            {g.client} · до {new Date(g.expires).toLocaleTimeString()} ·{" "}
            {g.scopes.join(", ")}
            <button disabled={busy} onClick={() => load("revoke", g.id)}>
              Отозвать доступ
            </button>
          </div>
        ))}
        {data &&
          [...data.proposals, ...data.journal].map((p) => (
            <div key={p.id}>
              <h2>Запрос на удаление от {p.client}</h2>
              <p>
                {p.title} · {p.day} · версия {p.version}
              </p>
              <p>
                {p.target_type === "journal"
                  ? "Запись дневника будет удалена безвозвратно. Если это последняя запись за день, настроение снимется."
                  : "Задача и факт выполнения будут удалены безвозвратно."}
              </p>
              <button
                disabled={busy}
                onClick={() => {
                  if (
                    confirm(
                      p.target_type === "journal"
                        ? "Удалить запись дневника «" + p.title + "»?"
                        : "Удалить задачу «" + p.title + "» и факт выполнения?",
                    )
                  )
                    load("approve", p.id, p.target_type);
                }}
              >
                Подтвердить удаление
              </button>
              <button
                disabled={busy}
                onClick={() => load("reject", p.id, p.target_type)}
              >
                Отклонить
              </button>
            </div>
          ))}
      </section>
    </details>
  );
}
