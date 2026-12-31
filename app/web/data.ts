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
  if (r.status === 401) window.dispatchEvent(new Event("life-expired"));
  if (change && [404, 409].includes(r.status))
    throw new StaleTask("Задача изменилась. Обновите список.");
  if (!r.ok)
    throw Error(
      r.status === 400 ? "Проверьте название и дату." : "Сервер недоступен",
    );
  return change ? request(profile, undefined, signal) : r.json();
}
export async function csrf(signal?: AbortSignal) {
  const r = await fetch("/api/auth/csrf", { signal });
  if (!r.ok) throw Error();
  return (await r.json()).token as string;
}
