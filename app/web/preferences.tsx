import React, { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Settings2 } from "lucide-react";
import {
  moduleGroup,
  type AccountPreferences,
  type PreferenceGroup,
  type PreferenceModule,
  type PreferencesPatch,
} from "../contracts/account-preferences";
import { csrf } from "./data";
import {
  applyPreferenceIntent,
  clientPreferenceSnapshot,
  decodePatchResponse,
  makeDraft,
  newPreferencePatch,
  parsePreferenceSnapshot,
  preferenceChanges,
  preferenceGroups,
  preferenceModules,
  type PreferenceDraft,
  type PreferenceSnapshot,
  type PatchReply,
} from "./preference-data";
import "./preferences.css";
export const groupNames: Record<PreferenceGroup, string> = {
  planning: "Планирование",
  finance: "Финансы",
  health: "Здоровье",
  development: "Развитие",
  personal: "Моя жизнь",
};
const moduleNames: Record<PreferenceModule, string> = {
  tasks: "Задачи",
  work: "Работа",
  personal_projects: "Личные проекты",
  goals: "Цели",
  habits: "Привычки",
  finance: "Финансы",
  sport: "Спорт",
  nutrition: "Питание",
  sleep: "Сон",
  meditation: "Медитация",
  wellbeing: "Самочувствие",
  health_metrics: "Показатели здоровья",
  learning: "Обучение",
  notes: "Заметки",
  knowledge: "База знаний",
  journal: "Дневник",
  contacts: "Контакты",
  life_review: "Итоги жизни",
  documents_assets: "Документы и имущество",
};
export type PreferencesState =
  | { kind: "loading" | "unsupported" | "error" }
  | { kind: "ready"; snapshot: PreferenceSnapshot };
const endpoint = "/api/account-preferences";
export function usePreferences(
  sid: string,
  enabled: boolean,
  implemented: readonly PreferenceModule[],
) {
  const [state, set] = useState<PreferencesState>({
    kind: enabled ? "loading" : "unsupported",
  });
  const read = useRef<{ generation: number; controller?: AbortController }>({
    generation: 0,
  });
  const alive = useRef(true),
    write = useRef<AbortController | undefined>(undefined),
    channel = useRef<BroadcastChannel | undefined>(undefined);
  function invalidate() {
    read.current.generation++;
    read.current.controller?.abort();
  }
  async function refresh(
    hideCurrent = false,
  ): Promise<PreferenceSnapshot | undefined> {
    if (!enabled) return;
    if (hideCurrent) set({ kind: "loading" });
    invalidate();
    const generation = read.current.generation,
      controller = new AbortController();
    read.current.controller = controller;
    const current = () =>
      alive.current &&
      generation === read.current.generation &&
      !controller.signal.aborted;
    try {
      const response = await fetch(endpoint, {
        cache: "no-store",
        headers: { "x-session-id": sid },
        signal: controller.signal,
      });
      if (!current()) return;
      if (response.status === 401) {
        window.dispatchEvent(new Event("life-expired"));
        return;
      }
      // An authenticated true capability and an absent route contradict one
      // another. Never reveal hidden modules or fall back to legacy on 404.
      // Only a new authenticated /me without the capability can select legacy.
      if (!response.ok) throw Error();
      const snapshot = clientPreferenceSnapshot(
        parsePreferenceSnapshot(await response.json()),
        implemented,
      );
      if (current()) {
        set({ kind: "ready", snapshot });
        return snapshot;
      }
    } catch {
      if (current()) set({ kind: "error" });
    }
  }
  useEffect(() => {
    if (!enabled) return;
    alive.current = true;
    const sync = () => {
      if (!document.hidden) void refresh();
    };
    const bc = new BroadcastChannel("life-account-preferences");
    channel.current = bc;
    bc.onmessage = (e) => {
      if (e.data === "changed") void refresh(true);
    };
    void refresh();
    window.addEventListener("focus", sync);
    window.addEventListener("pageshow", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      alive.current = false;
      invalidate();
      write.current?.abort();
      bc.close();
      channel.current = undefined;
      window.removeEventListener("focus", sync);
      window.removeEventListener("pageshow", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [sid, enabled]);
  async function patch(input: PreferencesPatch): Promise<PatchReply> {
    if (!enabled || !alive.current || write.current)
      return { kind: "ambiguous" };
    const controller = new AbortController();
    write.current = controller;
    try {
      const token = await csrf(controller.signal);
      if (!alive.current || controller.signal.aborted)
        return { kind: "ambiguous" };
      const response = await fetch(endpoint, {
        method: "POST",
        cache: "no-store",
        signal: controller.signal,
        headers: {
          "x-session-id": sid,
          "x-csrf-token": token,
          "content-type": "application/json",
        },
        body: JSON.stringify(input),
      });
      const reply = await decodePatchResponse(response);
      if (reply.kind === "expired" && alive.current)
        window.dispatchEvent(new Event("life-expired"));
      if (reply.kind === "saved" && alive.current)
        channel.current?.postMessage("changed");
      return reply;
    } catch {
      return { kind: "ambiguous" };
    } finally {
      if (write.current === controller) write.current = undefined;
    }
  }
  return { state, refresh, patch };
}
const conflictMessage = {
  stale: "Настройки изменились в другом окне.",
  key: "Конфликт повторной отправки.",
  unavailable_module: "Один из разделов больше недоступен.",
  version_exhausted: "Достигнут предел версий настроек.",
} as const;
export function PreferencesView({
  controller,
}: {
  controller: ReturnType<typeof usePreferences>;
}) {
  const { state, refresh, patch } = controller;
  const snapshot = state.kind === "ready" ? state.snapshot : undefined;
  const [base, setBase] = useState<AccountPreferences>(),
    [draft, setDraft] = useState<PreferenceDraft>(),
    [notice, say] = useState(""),
    [conflict, setConflict] = useState<keyof typeof conflictMessage>(),
    [pending, setPending] = useState<PreferencesPatch>(),
    [busy, wait] = useState(false);
  const active = useRef(true),
    busyRef = useRef(false),
    saved = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  function adopt(current: PreferenceSnapshot) {
    setBase(current.preferences);
    setDraft(makeDraft(current.preferences));
    setConflict(undefined);
    setPending(undefined);
    saved.current = false;
  }
  const changes = base && draft ? preferenceChanges(base, draft) : {};
  const dirty = Object.keys(changes).length > 0;
  useEffect(() => {
    if (!snapshot || busyRef.current) return;
    if (!base || saved.current || (!dirty && !pending && !conflict)) {
      adopt(snapshot);
      return;
    }
    if (snapshot.preferences.version !== base.version && !pending && !conflict)
      setConflict("stale");
  }, [snapshot?.preferences.version, snapshot?.available_modules.join(), busy]);
  async function send(input: PreferencesPatch) {
    setPending(input);
    const result = await patch(input);
    if (!active.current) return;
    if (result.kind === "saved") {
      setPending(undefined);
      setConflict(undefined);
      saved.current = true;
      say("Настройки сохранены. Обновляем данные…");
      const latest = await refresh(true);
      if (active.current && latest) {
        adopt(latest);
        say("Настройки сохранены.");
      }
      return;
    }
    if (result.kind === "ambiguous") {
      say("Ответ не получен. Повторите отправку без изменения черновика.");
      await refresh(true);
      return;
    }
    setPending(undefined);
    if (result.kind === "invalid") {
      say("Сервер отклонил параметры. Проверьте черновик.");
      return;
    }
    if (result.kind === "expired") return;
    setConflict(result.reason);
    say(conflictMessage[result.reason]);
    await refresh(true);
  }
  async function perform(rebase = false) {
    if (busyRef.current || !base || !draft) return;
    busyRef.current = true;
    wait(true);
    say("");
    try {
      if (pending && !rebase) {
        await send(pending);
        return;
      }
      if (rebase) {
        const latest = await refresh(true);
        if (!active.current || !latest) return;
        let next: PreferenceDraft;
        try {
          next = applyPreferenceIntent(latest, changes);
        } catch {
          say(
            "Раздел больше недоступен. Примите текущие настройки, затем измените их.",
          );
          return;
        }
        setBase(latest.preferences);
        setDraft(next);
        setConflict(undefined);
        const input = newPreferencePatch(
          latest.preferences,
          next,
          crypto.randomUUID(),
        );
        if (input) await send(input);
        else {
          adopt(latest);
          say("Текущие настройки уже совпадают с вашими.");
        }
        return;
      }
      if (!snapshot || snapshot.preferences.version !== base.version) {
        setConflict("stale");
        say(conflictMessage.stale);
        return;
      }
      const input = newPreferencePatch(base, draft, crypto.randomUUID());
      if (input) await send(input);
    } finally {
      busyRef.current = false;
      if (active.current) wait(false);
    }
  }
  function updateModule(m: PreferenceModule, visible: boolean) {
    if (
      !draft ||
      !snapshot?.available_modules.includes(m) ||
      busy ||
      pending ||
      conflict
    )
      return;
    const hidden = new Set(draft.hidden_modules);
    if (visible) hidden.delete(m);
    else hidden.add(m);
    setDraft({
      ...draft,
      hidden_modules: preferenceModules.filter((k) => hidden.has(k)),
    });
  }
  function move(g: PreferenceGroup, delta: number) {
    if (!draft || busy || pending || conflict) return;
    const order = [...draft.group_order],
      i = order.indexOf(g),
      j = i + delta;
    if (j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    setDraft({ ...draft, group_order: order });
  }
  if (state.kind === "unsupported") return null;
  const locked = busy || !!pending || !!conflict || !snapshot;
  return (
    <div className="preferences">
      <section className="prefIntro">
        <header>
          <Settings2 />
          <h2>Настройте приложение под себя</h2>
        </header>
        <p>
          Скрытые разделы остаются в вашем аккаунте. Записи, задачи и история не
          удаляются, их можно вернуть в любой момент.
        </p>
      </section>
      {state.kind === "loading" && (
        <section role="status">Загрузка настроек…</section>
      )}
      {state.kind === "error" && (
        <section role="alert">
          <p>
            Не удалось загрузить настройки. Дополнительные разделы временно
            скрыты.
          </p>
          <button
            className="primary"
            disabled={busy}
            onClick={() => void refresh()}
          >
            Повторить загрузку
          </button>
        </section>
      )}
      {snapshot && draft && base && (
        <>
          <section>
            <header>
              <h2>Какие разделы показывать</h2>
              <small>Параметры аккаунта</small>
            </header>
            {preferenceGroups.map((group) => {
              const members = preferenceModules.filter(
                (m) => moduleGroup[m] === group,
              );
              return (
                <div className="prefGroup" key={group}>
                  <h3>{groupNames[group]}</h3>
                  {members
                    .filter((m) => snapshot.available_modules.includes(m))
                    .map((m) => (
                      <label className="prefSwitch" key={m}>
                        <span>
                          {moduleNames[m]}
                          <small>
                            {draft.hidden_modules.includes(m)
                              ? "Скрыт"
                              : "Показывается"}
                          </small>
                        </span>
                        <input
                          type="checkbox"
                          role="switch"
                          aria-label={
                            "Показывать раздел «" + moduleNames[m] + "»"
                          }
                          checked={!draft.hidden_modules.includes(m)}
                          disabled={locked}
                          onChange={(e) => updateModule(m, e.target.checked)}
                        />
                      </label>
                    ))}
                  {members.some(
                    (m) => !snapshot.available_modules.includes(m),
                  ) && (
                    <p className="prefUnavailable">
                      В разработке:{" "}
                      {members
                        .filter((m) => !snapshot.available_modules.includes(m))
                        .map((m) => moduleNames[m])
                        .join(", ")}
                    </p>
                  )}
                </div>
              );
            })}
          </section>
          <section>
            <header>
              <h2>Порядок разделов</h2>
            </header>
            <p>
              Первым будет ваш главный раздел. На телефоне первые три доступных
              раздела будут в нижнем меню.
            </p>
            <ol className="prefOrder">
              {draft.group_order.map((g, i) => (
                <li key={g}>
                  <span>
                    <small>{i + 1}</small>
                    {groupNames[g]}
                    {!snapshot.available_modules.some(
                      (m) => moduleGroup[m] === g,
                    ) && <small>Пока недоступен</small>}
                  </span>
                  <div>
                    <button
                      type="button"
                      className="prefArrow"
                      disabled={locked || i === 0}
                      aria-label={"Выше: " + groupNames[g]}
                      onClick={() => move(g, -1)}
                    >
                      <ArrowUp />
                    </button>
                    <button
                      type="button"
                      className="prefArrow"
                      disabled={locked || i === draft.group_order.length - 1}
                      aria-label={"Ниже: " + groupNames[g]}
                      onClick={() => move(g, 1)}
                    >
                      <ArrowDown />
                    </button>
                  </div>
                </li>
              ))}
            </ol>
          </section>
        </>
      )}
      {(notice || conflict || pending || dirty) && (
        <section className="prefActions" aria-label="Сохранение настроек">
          {notice && <p role="status">{notice}</p>}
          {conflict && (
            <div role="alert">
              <p>{conflictMessage[conflict]} Ваш черновик сохранён.</p>
              {conflict !== "version_exhausted" && (
                <button
                  className="primary"
                  disabled={busy || !snapshot}
                  onClick={() => void perform(true)}
                >
                  Применить к новой версии
                </button>
              )}
              <button
                disabled={busy || !snapshot}
                onClick={() => snapshot && adopt(snapshot)}
              >
                Принять текущие настройки
              </button>
            </div>
          )}
          {!conflict && pending && (
            <button
              className="primary"
              disabled={busy}
              onClick={() => void perform()}
            >
              Повторить отправку
            </button>
          )}
          {!conflict && !pending && dirty && (
            <div>
              <button
                className="primary"
                disabled={busy || !snapshot}
                onClick={() => void perform()}
              >
                {busy ? "Сохраняем…" : "Сохранить настройки"}
              </button>
              <button
                disabled={busy || !snapshot}
                onClick={() => snapshot && adopt(snapshot)}
              >
                Отменить изменения
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
