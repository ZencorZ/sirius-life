import { dropFinanceFixture } from "./finance-test-fixture";
import { hash } from "argon2";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { embedded } from "./database";
import { fixture } from "./fixture";
import { server } from "./server";
import { migrate } from "./migrations";
import { digest, issue, revokeInvite, secret } from "./tokens";
import { sessionIdentity } from "./auth";
import { reserve } from "./throttle";
import { deliver } from "./delivery";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

for (const kind of ["embedded", "pg", "private-peer"] as const) {
  const pg = kind === "pg";
  if (pg && !process.env.LIFE_PG_PASSWORD) continue;
  test(
    "Secure staging " +
      (pg ? "PG" : kind === "private-peer" ? "PGlite private proxy peer" : "PGlite") +
      " proxy, scoped sessions, invite race, restart and lockout",
    async (t) => {
      const f = pg ? await fixture() : undefined;
      const path = ".tools/test-" + randomUUID();
      const open = () => f?.open() ?? embedded(path);
      let db = open();
      await migrate(db);
      await dropFinanceFixture(db);
      await db.exec(
        "DROP TABLE account_preferences,habit_day_states,habit_revisions,habits,task_occurrence_states,task_series_revisions,task_series,auth_limits; ALTER TABLE auth_tokens DROP COLUMN invite_login, DROP COLUMN revoked_at; ALTER TABLE sessions DROP COLUMN secure_web; DELETE FROM schema_migrations WHERE name>='006.sql'",
      );
      const oldPassword = secret();
      const history = async () =>
        (
          await db.query<{ name: string }>(
            "SELECT name FROM schema_migrations ORDER BY name",
          )
        ).rows.map((r) => r.name);
      const previous = ["001.sql", "002.sql", "003.sql", "004.sql", "005.sql"];
      assert.deepEqual(await history(), previous);
      assert.equal((await db.query("SELECT 1 FROM users")).rows.length, 0);
      // Exercise migration from pre-binding data without replacing account IDs.
      const legacy = secret(),
        legacySession = secret();
      await db.query(
        "INSERT INTO auth_tokens(token_hash,purpose,expires_at) VALUES($1,'invite',now()+interval '1 hour')",
        [digest(legacy)],
      );
      const owner = (
        await db.query<{ id: string }>(
          "INSERT INTO users(login,password_hash) VALUES('old_account',$1) RETURNING id",
          [await hash(oldPassword)],
        )
      ).rows[0].id;
      await db.query("INSERT INTO sessions(user_id,token_hash) VALUES($1,$2)", [
        owner,
        digest(legacySession),
      ]);
      await db.query(
        "INSERT INTO tasks(owner_id,id,title,day,show_on_calendar,details) VALUES($1,$2,'legacy task','2026-03-07',true,'details')",
        [owner, randomUUID()],
      );
      await db.query(
        "INSERT INTO journal_entries(owner_id,day,body,version) VALUES($1,'2026-03-07','legacy journal',2)",
        [owner],
      );
      await db.query("INSERT INTO journal_moods VALUES($1,'2026-03-07',3,2)", [
        owner,
      ]);
      const item = randomUUID();
      await db.query(
        "INSERT INTO inbox_items(owner_id,id,body,version) VALUES($1,$2,'legacy inbox',3)",
        [owner, item],
      );
      await db.query(
        "INSERT INTO mcp_grants(id,owner_id,client,scopes,expires,interaction_hash) VALUES('preserved',$1,'local',ARRAY['tasks:read','journal:read','inbox:read'],now()+interval '1 hour','fixture')",
        [owner],
      );
      const snapshot = async () => {
        const data = await db.query(
          `SELECT to_jsonb(u) AS account,to_jsonb(s)-'secure_web' AS session,
         to_jsonb(t) AS task,to_jsonb(j) AS journal,to_jsonb(m) AS mood,to_jsonb(i) AS inbox,to_jsonb(g) AS permission
         FROM users u JOIN sessions s ON s.user_id=u.id JOIN tasks t ON t.owner_id=u.id
         JOIN journal_entries j ON j.owner_id=u.id JOIN journal_moods m ON m.owner_id=u.id
         JOIN inbox_items i ON i.owner_id=u.id JOIN mcp_grants g ON g.owner_id=u.id WHERE u.id=$1`,
          [owner],
        );
        assert.equal(data.rows.length, 1);
        return digest(JSON.stringify(data.rows));
      };
      const before = await snapshot();
      await assert.rejects(migrate(db, true), /migrate/);
      await migrate(db);
      assert.deepEqual(await history(), [...previous, "006.sql", "007.sql", "008.sql", "009.sql", "010.sql", "011.sql"]);
      assert.equal(await snapshot(), before);
      await migrate(db);
      await migrate(db, true);
      assert.equal(
        Number((await db.query<{ n: string | number }>("SELECT count(*) AS n FROM account_preferences")).rows[0].n),
        0,
      );
      assert.equal((await sessionIdentity(db, legacySession))?.id, owner);
      assert.equal(await sessionIdentity(db, legacySession, true), undefined);
      assert.equal(
        (
          await db.query(
            "SELECT 1 FROM auth_tokens WHERE revoked_at IS NOT NULL AND token_hash=$1",
            [digest(legacy)],
          )
        ).rows.length,
        1,
      );
      const profile = {
        origin: "https://life.example.test",
        // Documentation-only address: trusted non-loopback peer in an injected request.
        peer: kind === "private-peer" ? "192.0.2.2" : "127.0.0.1",
        proof: secret(),
      };
      let app = await server(db, profile);
      t.after(async () => {
        await app.close();
        await f?.drop();
      });
      const base = {
        host: "life.example.test",
        origin: profile.origin,
        "x-forwarded-proto": "https",
        "x-forwarded-for": "192.0.2.1",
        "x-life-proxy": profile.proof,
      };
      function browser() {
        const jar = new Map<string, string>();
        let csrf = "",
          sid = "";
        async function call(
          route: string,
          payload?: object,
          extra: Record<string, string> = {},
          remoteAddress = profile.peer,
        ) {
          const r = await app.inject({
            url: "/api/" + route,
            remoteAddress,
            method: payload ? "POST" : "GET",
            payload,
            headers: {
              ...base,
              "x-csrf-token": csrf,
              "x-session-id": sid,
              cookie: [...jar].map(([k, v]) => k + "=" + v).join("; "),
              ...extra,
            },
          });
          for (const c of r.cookies) {
            assert.ok(
              c.name.startsWith("__Host-") &&
                c.secure &&
                c.httpOnly &&
                c.sameSite === "Strict" &&
                !c.domain &&
                c.path === "/",
            );
            jar.set(c.name, c.value);
          }
          if (r.statusCode === 200 && route === "auth/csrf")
            csrf = r.json().token;
          if (r.statusCode === 200 && route === "auth/me") sid = r.json().sid;
          assert.equal(r.headers["access-control-allow-origin"], undefined);
          return r;
        }
        return { call, jar };
      }
      const a = browser(),
        b = browser();
      for (const bad of <Record<string, string>[]>[
        { host: "untrusted.invalid" },
        { origin: "null" },
        { origin: "https://other.example.test" },
        { "x-life-proxy": secret() },
        { "x-forwarded-host": base.host },
        { "x-forwarded-proto": "http" },
        { "x-forwarded-for": "192.0.2.2, 192.0.2.3" },
        { forwarded: "proto=https" },
        { "x-real-ip": "192.0.2.1" },
      ]) {
        assert.equal(
          (await a.call("auth/csrf", undefined, bad)).statusCode,
          403,
        );
      }
      assert.equal(
        (await a.call("auth/csrf", undefined, {}, "192.0.2.1")).statusCode,
        403,
      );
      if (kind === "private-peer")
        assert.equal(
          (await a.call("auth/csrf", undefined, {}, "127.0.0.1")).statusCode,
          403,
        );
      for (const c of [a, b]) {
        assert.equal((await c.call("auth/csrf")).statusCode, 200);
        assert.ok(c.jar.has("__Host-life-csrf"));
      }
      const login = "fixture",
        password = secret();
      const dir = await mkdtemp(join(tmpdir(), "life-invite-"));
      t.after(() => rm(dir, { recursive: true, force: true }));
      if (!process.getuid)
        await assert.rejects(
          deliver(db, "invite", login, dir, true),
          /Private Linux/,
        );
      await deliver(db, "invite", login, dir, false);
      const invite = await readFile(join(dir, "invite.secret"), "utf8");
      assert.equal(Buffer.from(invite, "base64url").length, 32);
      await assert.rejects(deliver(db, "invite", login, dir, false));
      const stored = (
        await db.query("SELECT * FROM auth_tokens WHERE invite_login=$1", [
          login,
        ])
      ).rows;
      assert.ok(
        stored.length === 1 &&
          stored[0].token_hash === digest(invite) &&
          !JSON.stringify(stored).includes(invite),
      );
      const signup = { login, password, token: invite };
      await revokeInvite(db, login);
      assert.equal((await a.call("auth/register", signup)).statusCode, 400);
      signup.token = await issue(db, login.toUpperCase());
      assert.equal(
        (await a.call("auth/register", { ...signup, login: "another" }))
          .statusCode,
        400,
      );
      for (const bad of <Record<string, string>[]>[
        { origin: "" },
        { "x-csrf-token": "invalid" },
      ])
        assert.equal(
          (await a.call("auth/register", signup, bad)).statusCode,
          403,
        );
      const race = await Promise.all([
        a.call("auth/register", signup),
        b.call("auth/register", signup),
      ]);
      assert.deepEqual(race.map((r) => r.statusCode).sort(), [204, 400]);
      const [winner, other] = race[0].statusCode === 204 ? [a, b] : [b, a];
      const existing = browser();
      await existing.call("auth/csrf");
      assert.equal(
        (
          await existing.call("auth/login", {
            login: "old_account",
            password: oldPassword,
          })
        ).statusCode,
        204,
      );
      assert.equal((await existing.call("auth/me")).json().id, owner);
      assert.ok((await existing.call("inbox")).body.includes(item));
      const token = winner.jar.get("__Host-life");
      assert.ok(token);
      assert.equal(await sessionIdentity(db, token), undefined);
      assert.equal((await winner.call("auth/me")).json().showAccess, false);
      assert.equal((await winner.call("access")).statusCode, 404);
      await winner.call("auth/csrf");
      assert.equal(
        (await winner.call("access", { action: "approve", id: randomUUID() }))
          .statusCode,
        404,
      );
      assert.ok(!(await winner.call("inbox")).body.includes(item));
      assert.equal(
        (
          await winner.call("inbox", {
            action: "archive",
            id: item,
            key: randomUUID(),
            version: 3,
          })
        ).statusCode,
        404,
      );
      const entry = (
        await winner.call("journal", {
          action: "create",
          day: "2026-03-07",
          text: "Synthetic",
          key: randomUUID(),
        })
      ).json();
      const remove = (
        await winner.call("journal", {
          action: "propose_delete",
          id: entry.id,
          key: randomUUID(),
          version: 1,
        })
      ).json();
      const approval = {
        target: "journal",
        action: "approve",
        id: remove.proposal,
      };
      assert.equal(
        (await winner.call("journal/decision", approval)).statusCode,
        200,
      );
      assert.equal(
        (await winner.call("journal/decision", approval)).statusCode,
        409,
      );
      assert.equal((await other.call("auth/me")).statusCode, 401);
      const errors = await Promise.all(
        ["fixture", "unknown"].map((login) =>
          other.call("auth/login", { login, password: secret() }),
        ),
      );
      assert.ok(
        errors.every((r) => r.statusCode === 401 && r.body === errors[0].body),
      );
      for (let i = 0; i < 4; i++)
        assert.equal(
          (await other.call("auth/login", { login, password: secret() }))
            .statusCode,
          401,
        );
      const ipKey = "login:ip:192.0.2.7";
      for (let i = 0; i < 30; i++) assert.ok(await reserve(db, ipKey, 30));
      await app.close();
      db = open();
      app = await server(db, profile);
      assert.equal((await winner.call("auth/me")).statusCode, 200);
      await other.call("auth/csrf");
      assert.equal(
        (
          await other.call(
            "auth/login",
            { login, password },
            { "x-forwarded-for": "192.0.2.5" },
          )
        ).statusCode,
        429,
      );
      assert.equal(
        (
          await other.call(
            "auth/login",
            { login: "fresh_user", password },
            { "x-forwarded-for": "192.0.2.7" },
          )
        ).statusCode,
        429,
      );
      await db.exec(
        "UPDATE auth_limits SET until_at=now()-interval '1 second'",
      );
      assert.equal(
        (await other.call("auth/login", { login, password })).statusCode,
        204,
      );
      await winner.call("auth/csrf");
      assert.equal((await winner.call("auth/logout-all", {})).statusCode, 204);
      assert.equal((await other.call("auth/me")).statusCode, 401);
      const attempts = await Promise.all(
        Array.from({ length: 12 }, () => reserve(db, "race", 5)),
      );
      assert.equal(attempts.filter(Boolean).length, 5);
      const logs = JSON.stringify(
        (await db.query("SELECT * FROM auth_audit")).rows,
      );
      assert.ok(
        [password, invite, signup.token, profile.proof, token, login].every(
          (v) => !logs.includes(v),
        ),
      );
    },
  );
}
