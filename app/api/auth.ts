import { sessionCookie, verifiedProxy } from "./web-policy";
import { reserve, release, prune } from "./throttle";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import cookie from "@fastify/cookie";
import csrf from "@fastify/csrf-protection";
import limiter from "@fastify/rate-limit";
import { hash, verify, argon2id } from "argon2";
import { z } from "zod";
import { secret, digest, audit } from "./tokens";
import type { Database, Sql } from "./database";

const credentials = z.strictObject({
  login: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{3,48}$/)
    .toLowerCase(),
  password: z.string().min(15).max(128),
});
const code = z.string().regex(/^[\w-]{43}$/);
const encode = (pw: string) =>
  hash(pw, { type: argon2id, memoryCost: 65536, timeCost: 3, parallelism: 1 });
const baseOpts = { path: "/", httpOnly: true, sameSite: "strict" as const };

type Identity = { id: string; login: string; sid: string };
export async function identity(db: Sql, req: FastifyRequest) {
  const secure = !!verifiedProxy(req);
  return sessionIdentity(db, req.cookies[sessionCookie(secure)], secure);
}
export async function sessionIdentity(db: Sql, token?: string, secure = false) {
  if (!token || !code.safeParse(token).success) return;
  return (
    await db.query<Identity>(
      `UPDATE sessions s SET last_seen=now() FROM users u
 WHERE s.user_id=u.id AND s.secure_web=$2 AND u.active AND s.token_hash=$1 AND s.revoked_at IS NULL
 AND s.expires_at>now() AND s.last_seen>now()-interval '24 hours'
 RETURNING u.id,u.login,s.id AS sid`,
      [digest(token), secure],
    )
  ).rows[0];
}
const fail = (res: FastifyReply, status = 400) =>
  res.code(status).send({ error: "request failed" });
export async function auth(app: FastifyInstance, db: Database, secure = false) {
  const opts = { ...baseOpts, secure };
  const name = sessionCookie(secure);
  const csrfName = secure ? "__Host-life-csrf" : "_csrf";
  await app.register(cookie);
  await app.register(csrf, {
    cookieOpts: opts,
    cookieKey: csrfName,
    getToken: (req) => String(req.headers["x-csrf-token"] ?? ""),
  });
  await app.register(limiter, { global: false });
  app.addHook("onRequest", (req, res, next) => {
    if (["GET", "HEAD"].includes(req.method)) return next();

    app.csrfProtection(req, res, next);
  });
  const dummy = await encode(secret());

  let active = 0;
  const limit = {
    config: {
      rateLimit: {
        max: 30,
        timeWindow: "15 minutes",
        keyGenerator: (req: FastifyRequest) => verifiedProxy(req) ?? req.ip,
      },
    },
  };
  app.get("/api/auth/csrf", async (_, res) => ({ token: res.generateCsrf() }));
  for (const action of ["login", "register", "reset-password"]) {
    app.post("/api/auth/" + action, limit, async (req, res) => {
      const reset = action === "reset-password",
        login = action === "login";
      const parsed = (
        login ? credentials : credentials.extend({ token: code })
      ).safeParse(req.body);
      if (!parsed.success) return fail(res);
      const input = parsed.data;
      if (active >= 2) return fail(res, 429);
      const key = action + ":login:" + input.login;
      active++;
      try {
        await prune(db);
        if (
          !(await reserve(
            db,
            action + ":ip:" + (verifiedProxy(req) ?? req.ip),
            30,
          ))
        )
          return fail(res, 429);
        const until = await reserve(db, key, 5);
        if (!until) return fail(res, 429);
        const account = (
          await db.query<{ id: string; password_hash: string }>(
            "SELECT id,password_hash FROM users WHERE login=$1 AND active",
            [input.login],
          )
        ).rows[0];
        const token = secret();
        if (login) {
          const valid = await verify(
            account?.password_hash ?? dummy,
            input.password,
          );
          if (!valid || !account) {
            await audit(db, "login_denied");
            return fail(res, 401);
          }
        }
        const encoded = login ? "" : await encode(input.password);
        const ok = await db.transaction(async (tx) => {
          let id = account?.id;
          if (login || reset) {
            if (
              !id ||
              !(
                await tx.query(
                  "SELECT id FROM users WHERE id=$1 AND active AND password_hash=$2 FOR UPDATE",
                  [id, account.password_hash],
                )
              ).rows.length
            )
              return false;
          }
          if (!login) {
            const used = await tx.query(
              "UPDATE auth_tokens SET consumed_at=now() WHERE token_hash=$1 AND purpose=$2 AND user_id IS NOT DISTINCT FROM $3::uuid AND invite_login IS NOT DISTINCT FROM $4::text AND revoked_at IS NULL AND consumed_at IS NULL AND expires_at>clock_timestamp() RETURNING purpose",
              [
                digest(code.parse("token" in input ? input.token : null)),
                reset ? "reset" : "invite",
                reset ? id : null,
                reset ? null : input.login,
              ],
            );
            if (!used.rows.length) return false;
            if (reset) {
              await tx.query("UPDATE users SET password_hash=$2 WHERE id=$1", [
                id,
                encoded,
              ]);
              await tx.query(
                "UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL",
                [id],
              );
            } else {
              id = (
                await tx.query<{ id: string }>(
                  "INSERT INTO users(login,password_hash) VALUES($1,$2) RETURNING id",
                  [input.login, encoded],
                )
              ).rows[0].id;
            }
          }
          if (!reset) {
            await tx.query(
              "UPDATE sessions SET revoked_at=now() WHERE token_hash=$1 AND secure_web=$2",
              [digest(req.cookies[name] ?? ""), secure],
            );
            await tx.query(
              "INSERT INTO sessions(user_id,token_hash,secure_web) VALUES($1,$2,$3)",
              [id, digest(token), secure],
            );
          }
          if (reset)
            await tx.query(
              "UPDATE mcp_grants SET revoked=now() WHERE owner_id=$1 AND revoked IS NULL",
              [id],
            );
          await release(tx, key, until);
          await audit(tx, action, id);
          return true;
        });
        if (!ok) return fail(res, login ? 401 : 400);

        if (!reset) res.setCookie(name, token, { ...opts, maxAge: 14 * 86400 });
        res.clearCookie(csrfName, opts);
        return res.code(204).send();
      } catch (e: any) {
        if (e.code === "23505") return fail(res);
        throw e;
      } finally {
        active--;
      }
    });
  }
  app.get("/api/auth/me", async (req, res) => {
    const me = await identity(db, req);
    return me ? { ...me, showAccess: !secure } : fail(res, 401);
  });
  app.get("/api/auth/sessions", async (req, res) => {
    const me = await identity(db, req);
    if (!me || req.headers["x-session-id"] !== me.sid) return fail(res, 401);
    return (
      await db.query(
        "SELECT id,created_at,last_seen FROM sessions WHERE user_id=$1 AND revoked_at IS NULL AND expires_at>now() AND last_seen>now()-interval '24 hours' ORDER BY created_at DESC",
        [me.id],
      )
    ).rows;
  });
  for (const action of ["logout", "logout-all", "sessions/:id"]) {
    app.route({
      method: action === "sessions/:id" ? "DELETE" : "POST",
      url: "/api/auth/" + action,
      async handler(req, res) {
        const me = await identity(db, req);
        if (!me || req.headers["x-session-id"] !== me.sid)
          return fail(res, 401);
        const target =
          action === "logout-all"
            ? null
            : action === "logout"
              ? me.sid
              : (req.params as { id: string }).id;
        if (target !== null && !z.uuid().safeParse(target).success)
          return fail(res);
        const ok = await db.transaction(async (tx) => {
          const result = await tx.query(
            "UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND ($2::uuid IS NULL OR id=$2) AND revoked_at IS NULL RETURNING id",
            [me.id, target],
          );
          if (!result.rows.length) return false;
          await audit(tx, action, me.id);
          return true;
        });
        if (!ok) return fail(res, 404);
        if (!target || target === me.sid)
          res.clearCookie(name, opts).clearCookie(csrfName, opts);
        return res.code(204).send();
      },
    });
  }
}
