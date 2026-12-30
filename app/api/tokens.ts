import { createHash, randomBytes } from "node:crypto";
import type { Database, Sql } from "./database";
export const secret = () => randomBytes(32).toString("base64url");
export const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export async function audit(tx: Sql, event: string, user?: string) {
  await tx.query("INSERT INTO auth_audit(event,user_id) VALUES ($1,$2)", [
    event,
    user ?? null,
  ]);
}
export function normalizeLogin(login: string) {
  if (!/^[a-zA-Z0-9_-]{3,48}$/.test(login)) throw Error("Invalid login");
  return login.toLowerCase();
}
async function invalidate(tx: Sql, login: string) {
  await tx.query("SELECT pg_advisory_xact_lock(111,hashtext($1))", [login]);
  await tx.query(
    "UPDATE auth_tokens SET revoked_at=now() WHERE invite_login=$1 AND revoked_at IS NULL AND consumed_at IS NULL",
    [login],
  );
}
export async function revokeInvite(db: Database, value: string) {
  const login = normalizeLogin(value);
  await db.transaction(async (tx) => {
    await invalidate(tx, login);
    await audit(tx, "invite_revoked");
  });
}
export async function issue(
  db: Database,
  value: string,
  purpose: "invite" | "reset" = "invite",
  send?: (value: string) => Promise<void>,
) {
  const login = normalizeLogin(value);
  const token = secret();
  await db.transaction(async (tx) => {
    const reset = purpose === "reset";
    if (!reset) await invalidate(tx, login);
    const user = (
      await tx.query<{ id: string; active: boolean }>(
        "SELECT id,active FROM users WHERE login=$1 FOR UPDATE",
        [login],
      )
    ).rows[0];
    if (reset) {
      if (!user?.active) throw Error("Invalid account");
      await tx.query(
        "UPDATE auth_tokens SET revoked_at=now() WHERE user_id=$1 AND consumed_at IS NULL AND revoked_at IS NULL",
        [user.id],
      );
    } else if (user) throw Error("Invalid account");
    await tx.query(
      "INSERT INTO auth_tokens(token_hash,user_id,purpose,expires_at,invite_login) VALUES($1,$2,$3,now()+$4::interval,$5)",
      [
        digest(token),
        user?.id ?? null,
        purpose,
        reset ? "15 minutes" : "24 hours",
        reset ? null : login,
      ],
    );
    await audit(tx, reset ? "reset_issued" : "invite_issued", user?.id);
    await send?.(token);
  });
  return token;
}
