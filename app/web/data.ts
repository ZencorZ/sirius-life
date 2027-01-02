import { createCsrfCoordinator } from "./csrf-client";
import type { Task, Command } from "@life/contracts";
export class StaleTask extends Error {}
export async function request(
  profile: string,
  change?: { body: Command; key: string },
  signal?: AbortSignal,
): Promise<Task[]> {
  signal?.throwIfAborted();
  const token = change ? await csrf(signal) : undefined;
  signal?.throwIfAborted();
  const r = await fetch("/api/tasks", {
    method: change ? "POST" : "GET",
    signal,
    headers: {
      "x-session-id": profile,
      ...(change && {
        "x-csrf-token": token!,
        "content-type": "application/json",
        "idempotency-key": change.key,
      }),
    },
    body: change && JSON.stringify(change.body),
  });
  signal?.throwIfAborted();
  if (r.status === 401) window.dispatchEvent(new Event("life-expired"));
  if (change && [404, 409].includes(r.status))
    throw new StaleTask("Задача изменилась. Обновите список.");
  if (!r.ok)
    throw Error(
      r.status === 400 ? "Проверьте название и дату." : "Сервер недоступен",
    );
  if (change) return request(profile, undefined, signal);
  const data = await r.json();
  signal?.throwIfAborted();
  return data;
}
const csrfAccess = createCsrfCoordinator(async (cancel) => {
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(20000)]);
  const obtain = async () => {
    signal.throwIfAborted();
    const r = await fetch("/api/auth/csrf", { signal, cache: "no-store" });
    signal.throwIfAborted();
    if (!r.ok) throw Error();
    const token = (await r.json()).token;
    signal.throwIfAborted();
    if (typeof token !== "string" || !token) throw Error();
    return token;
  };
  // Browser-wide same-origin lock only serializes GETs, never transmits or
  // shares a token across tabs. If unavailable, tab-local coalescing remains
  // and the server still rejects any unmatched token.
  if (typeof navigator !== "undefined" && navigator.locks)
    return navigator.locks.request(
      "life-csrf-acquire",
      { mode: "exclusive", signal },
      obtain,
    );
  return obtain();
});
export const csrf = csrfAccess.get;
export const resetCsrf = csrfAccess.reset;
