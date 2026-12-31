import type { Task, Command } from "@life/contracts";
export class StaleTask extends Error {}
export async function request(
  profile: string,
  change?: { body: Command; key: string },
): Promise<Task[]> {
  const r = await fetch("/api/tasks", {
    method: change ? "POST" : "GET",
    headers: {
      "x-session-id": profile,
      ...(change && {
        "x-csrf-token": await csrf(),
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
  return change ? request(profile) : r.json();
}
export async function csrf(signal?: AbortSignal) {
  const r = await fetch("/api/auth/csrf", { signal });
  if (!r.ok) throw Error();
  return (await r.json()).token as string;
}
