import type { Task, Command } from "@life/contracts";
export async function request(
  profile: string,
  change?: { body: Command; key: string },
): Promise<Task[]> {
  const r = await fetch("/api/tasks", {
    method: change ? "POST" : "GET",
    headers: {
      "x-dev-user": profile,
      ...(change && {
        "content-type": "application/json",
        "idempotency-key": change.key,
      }),
    },
    body: change && JSON.stringify(change.body),
  });
  if (!r.ok)
    throw Error(
      [404, 409].includes(r.status)
        ? "Задача изменилась. Обновите список."
        : r.status === 400
          ? "Проверьте название и дату."
          : "Сервер недоступен",
    );
  return change ? request(profile) : r.json();
}
