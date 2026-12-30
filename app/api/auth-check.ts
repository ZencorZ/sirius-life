import { test } from "node:test";
import assert from "node:assert/strict";
import { embedded } from "./database";
import { server } from "./server";
import { client } from "./accounts";
import { fixture } from "./fixture";
import { migrate } from "./migrations";
import { issue, secret, digest } from "./tokens";
import { randomUUID } from "node:crypto";
export function authChecks(pg: boolean) {
  test("Invites, scoped sessions, CSRF, isolation, revocation, reset and throttling", async (t) => {
    const f = pg ? await fixture() : undefined;
    const db = f?.open() ?? embedded();
    await migrate(db);
    const app = await server(db);
    t.after(async () => {
      await app.close();
      await f?.drop();
    });
    const a = client(app),
      b = client(app),
      peer = client(app);
    const input = { login: "synthetic_a", password: secret() },
      signup = { ...input, token: await issue(db, input.login) };
    const status = async (r: ReturnType<typeof a.call>, n: number) =>
      assert.equal((await r).statusCode, n);
    for (const c of [a, b, peer]) await c.call("auth/csrf");
    await status(a.call("tasks", undefined, { "x-dev-user": "A" }), 401);
    await status(a.call("auth/register", input), 400);
    await status(
      a.call("auth/register", signup, { origin: "https://example.invalid" }),
      403,
    );
    await status(a.call("auth/register", signup, { origin: "" }), 403);
    await status(
      a.call("auth/register", signup, { "x-csrf-token": "wrong" }),
      403,
    );
    const reg = await a.call("auth/register", signup);
    assert.equal(reg.statusCode, 204);
    assert.equal(reg.headers["cache-control"], "no-store");
    const cookie = reg.cookies.find((c) => c.name === "life_local");
    assert.ok(cookie?.httpOnly && cookie.sameSite === "Strict");
    const me = (await a.call("auth/me")).json();
    await a.call("auth/csrf");
    await status(b.call("auth/register", { ...signup, login: "another" }), 400);
    const expired = await issue(db, "another");
    await db.query(
      "UPDATE auth_tokens SET expires_at=now()-interval '1 minute' WHERE token_hash=$1",
      [digest(expired)],
    );
    await status(
      b.call("auth/register", { ...signup, login: "another", token: expired }),
      400,
    );
    await status(
      b.call("auth/register", {
        login: "synthetic_b",
        password: secret(),
        token: await issue(db, "synthetic_b"),
      }),
      204,
    );
    await b.call("auth/csrf");
    const other = (await b.call("auth/me")).json();
    await status(
      b.call("auth/sessions/" + me.sid, undefined, {}, "DELETE"),
      404,
    );
    await status(b.call("tasks", undefined, { "x-session-id": me.sid }), 401);
    const create = {
      action: "create",
      title: "alpha",
      day: "2026-01-01",
      show_on_calendar: true,
    };
    const task = async (c: typeof a, body: object) =>
      c.call("tasks", body, { "idempotency-key": randomUUID() });
    await status(task(a, { ...create, owner_id: other.id }), 400);
    await status(a.call("tasks", create, { "x-csrf-token": "" }), 403);
    const id = (await task(a, create)).json().id;
    assert.ok(id);
    for (const action of ["edit", "delete", "complete", "reopen"])
      assert.equal(
        (
          await task(b, {
            ...(action === "edit" ? create : {}),
            action,
            id,
            version: 1,
          })
        ).statusCode,
        404,
      );
    assert.deepEqual(
      (await b.call("tasks", undefined, { "x-dev-user": "A" })).json(),
      [],
    );
    await status(peer.call("auth/login", input), 204);
    const second = (await peer.call("auth/me")).json();
    await status(
      a.call("auth/sessions/" + second.sid, undefined, {}, "DELETE"),
      204,
    );
    await status(peer.call("tasks"), 401);
    const old = a.cookies.get("life_local")!;
    await status(a.call("auth/logout", {}), 204);
    a.cookies.set("life_local", old);
    await status(a.call("auth/me"), 401);
    await a.call("auth/csrf");
    await status(a.call("auth/login", input), 204);
    assert.ok(a.cookies.get("life_local") !== old);
    await a.call("auth/me");
    const reset = {
      ...input,
      token: await issue(db, input.login, "reset"),
      password: secret(),
    };
    await peer.call("auth/csrf");
    await status(peer.call("auth/reset-password", reset), 204);
    await status(a.call("auth/me"), 401);
    await peer.call("auth/csrf");
    await status(peer.call("auth/reset-password", reset), 400);
    await status(peer.call("auth/login", input), 401);
    await status(
      peer.call("auth/login", { ...input, password: reset.password }),
      204,
    );
    await peer.call("auth/csrf");
    await peer.call("auth/me");
    await status(peer.call("auth/logout-all", {}), 204);
    await status(peer.call("auth/me"), 401);
    await db.query(
      "UPDATE sessions SET expires_at=now()-interval '1 hour' WHERE id=$1",
      [other.sid],
    );
    await status(b.call("tasks"), 401);
    const stored = await db.query<{ token_hash: string }>(
      "SELECT token_hash FROM sessions",
    );
    assert.ok(stored.rows.some((r) => r.token_hash === digest(old)));
    assert.ok(stored.rows.every((r) => /^[0-9a-f]{64}$/.test(r.token_hash)));
    await b.call("auth/csrf");
    for (let i = 0; i < 6; i++)
      await status(
        b.call("auth/login", { login: "missing", password: secret() }),
        i === 5 ? 429 : 401,
      );
  });
}
