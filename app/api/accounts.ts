import { randomUUID } from "node:crypto";
import { issue, secret } from "./tokens";
import { migrate } from "./migrations";
import type { Database } from "./database";
import type { FastifyInstance } from "fastify";
import assert from "node:assert/strict";
export async function invites(db: Database, logins = ["test_a", "test_b"]) {
  try {
    await migrate(db);
    const result: string[] = [];
    for (const login of logins) result.push(await issue(db, login));
    return result;
  } finally {
    await db.close();
  }
}
export const origin = "http://127.0.0.1";
export function client(api: FastifyInstance) {
  const cookies = new Map<string, string>();
  let csrf = "",
    sid = "";
  async function call(
    route: string,
    payload?: object,
    extra: Record<string, string> = {},
    method: "GET" | "POST" | "DELETE" = payload ? "POST" : "GET",
  ) {
    const r = await api.inject({
      method,
      url: "/api/" + route,
      payload,
      headers: {
        host: "127.0.0.1",
        origin,
        "x-csrf-token": csrf,
        "x-session-id": sid,
        cookie: Array.from(cookies, ([k, v]) => k + "=" + v).join("; "),
        ...extra,
      },
    });
    for (const c of r.cookies) cookies.set(c.name, c.value);
    if (route === "auth/csrf") csrf = r.json().token;
    if (route === "auth/me" && r.statusCode === 200) sid = r.json().sid;
    return r;
  }
  return { call, cookies };
}
export async function accounts(app: FastifyInstance, tokens: string[]) {
  const profiles: Record<string, ReturnType<typeof client>> = {};
  for (const [i, user] of ["A", "B", "C"].entries()) {
    const c = (profiles[user] = client(app));
    await c.call("auth/csrf");
    if (user !== "C") {
      assert.equal(
        (
          await c.call("auth/register", {
            login: "test_" + user,
            password: secret(),
            token: tokens[i],
          })
        ).statusCode,
        204,
      );
      await c.call("auth/csrf");
      assert.equal((await c.call("auth/me")).statusCode, 200);
    }
  }
  return async (
    api: FastifyInstance,
    payload?: object,
    key: string = randomUUID(),
    user = "A",
  ) => {
    const c = client(api);
    c.cookies.set("life_local", profiles[user].cookies.get("life_local") ?? "");
    await c.call("auth/csrf");
    await c.call("auth/me");
    return c.call("tasks", payload, {
      "idempotency-key": key,
      "x-dev-user": user === "A" ? "B" : "A",
    });
  };
}
