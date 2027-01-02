import React, { useEffect, useRef, useState } from "react";
import { csrf, resetCsrf } from "./data";
type Me = {
  login: string;
  sid: string;
  showAccess: boolean;
  accountPreferences?: unknown;
};
const channel = new BroadcastChannel("life-auth");
export function Account({
  children,
}: {
  children: (
    sid: string,
    showAccess: boolean,
    accountPreferences: boolean,
  ) => React.ReactNode;
}) {
  const [me, set] = useState<Me | null>(),
    [mode, choose] = useState("login"),
    [error, warn] = useState(""),
    [busy, lock] = useState(false);
  const [devices, list] = useState<{ id: string; last_seen: string }[]>([]);
  const latest = useRef<{ generation: number; controller?: AbortController }>({
    generation: 0,
  });
  const csrfSid = useRef<string | undefined>(undefined);
  function observeSession(sid: string | undefined) {
    if (csrfSid.current === sid) return;
    csrfSid.current = sid;
    resetCsrf();
  }
  function invalidate() {
    latest.current.generation++;
    latest.current.controller?.abort();
  }
  function clear() {
    invalidate();
    csrfSid.current = undefined;
    resetCsrf();
    set(null);
    list([]);
  }
  async function refresh() {
    invalidate();
    const generation = latest.current.generation,
      controller = new AbortController();
    latest.current.controller = controller;
    const current = () =>
      generation === latest.current.generation && !controller.signal.aborted;
    try {
      const r = await fetch("/api/auth/me", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!current()) return;
      if (r.status === 401) {
        observeSession(undefined);
        set(null);
        list([]);
        return;
      }
      if (!r.ok) throw Error();
      const next = await r.json();
      if (current()) {
        observeSession(next.sid);
        set(next);
      }
    } catch {
      if (!current()) return;
      observeSession(undefined);
      set(null);
      warn("Не удалось проверить сеанс. Обновите страницу.");
    }
  }
  useEffect(() => {
    const sync = () => {
      clear();
      void refresh();
    };
    channel.onmessage = sync;
    window.addEventListener("life-expired", clear);
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    void refresh();
    return () => {
      channel.onmessage = null;
      invalidate();
      resetCsrf();
      csrfSid.current = undefined;
      window.removeEventListener("life-expired", clear);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
    };
  }, []);
  async function submit(action: string, body?: object) {
    lock(true);
    warn("");
    try {
      const method = action.startsWith("sessions/")
        ? "DELETE"
        : action === "sessions"
          ? "GET"
          : "POST";
      const r = await fetch("/api/auth/" + action, {
        method,
        headers: {
          "x-session-id": me?.sid ?? "",
          ...(method === "GET" ? {} : { "x-csrf-token": await csrf() }),
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!r.ok) {
        if (me && r.status === 401) await refresh();
        warn(
          r.status === 429
            ? "Слишком много попыток. Повторите позже."
            : "Не удалось выполнить действие. Проверьте данные и повторите.",
        );
        return;
      }
      if (method === "GET") {
        list(await r.json());
        return;
      }
      clear();
      choose("login");
      channel.postMessage("changed");
      await refresh();
      if (action === "reset-password") warn("Пароль обновлён. Войдите снова.");
    } catch {
      warn("Нет связи с сервером. Повторите попытку.");
    } finally {
      lock(false);
    }
  }
  if (me === undefined) return <p>Проверяем сеанс…</p>;
  if (me)
    return (
      <>
        <div className="account">
          <button
            disabled={busy}
            onClick={() => (devices.length ? list([]) : submit("sessions"))}
          >
            {me.login} · Сеансы
          </button>
          <button disabled={busy} onClick={() => submit("logout")}>
            Выйти
          </button>
          {devices.length > 0 && (
            <div className="sessions">
              {devices.map((d) => (
                <div key={d.id}>
                  {new Date(d.last_seen).toLocaleString("ru")}
                  {d.id === me.sid ? (
                    " · этот сеанс"
                  ) : (
                    <button
                      disabled={busy}
                      onClick={() => submit("sessions/" + d.id)}
                    >
                      Завершить
                    </button>
                  )}
                </div>
              ))}
              <button disabled={busy} onClick={() => submit("logout-all")}>
                Выйти везде
              </button>
            </div>
          )}
          {error && <small role="alert">{error}</small>}
        </div>
        {children(me.sid, me.showAccess, me.accountPreferences === true)}
      </>
    );
  const title =
    mode === "login"
      ? "Войти"
      : mode === "register"
        ? "Создать аккаунт"
        : "Сменить пароль";
  return (
    <div className="access">
      <strong>Sirius Life</strong>
      <h1>{title}</h1>
      <form
        key={mode}
        onSubmit={(e) => {
          e.preventDefault();
          void submit(mode, Object.fromEntries(new FormData(e.currentTarget)));
        }}
      >
        <label>
          Логин
          <input
            name="login"
            required
            autoComplete="username"
            pattern="[a-zA-Z0-9_\\-]{3,48}"
          />
        </label>
        <label>
          {mode === "reset-password" ? "Новый пароль" : "Пароль"}
          <input
            required
            type="password"
            name="password"
            autoComplete={
              mode === "login" ? "current-password" : "new-password"
            }
            minLength={15}
            maxLength={128}
          />
        </label>
        {mode !== "login" && (
          <>
            <small>
              Логин — 3–48 латинских букв, цифр, дефисов или подчёркиваний.
              Пароль — 15–128 символов.
            </small>
            <label>
              {mode === "register" ? "Код приглашения" : "Код восстановления"}
              <input type="password" name="token" required autoComplete="off" />
            </label>
          </>
        )}
        <button className="on" disabled={busy}>
          {title}
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {["login", "register", "reset-password"]
        .filter((m) => m !== mode)
        .map((m) => (
          <button
            key={m}
            disabled={busy}
            onClick={() => {
              choose(m);
              warn("");
            }}
          >
            {m === "login"
              ? "Ко входу"
              : m === "register"
                ? "По приглашению"
                : "Восстановить доступ"}
          </button>
        ))}
    </div>
  );
}
