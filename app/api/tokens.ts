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
export async function issue(db: Database, login?: string) {
  const token = secret();
  await db.transaction(async (tx) => {
    let user: string | undefined;
    if (login !== undefined) {
      user = (
        await tx.query<{ id: string }>(
          "SELECT id FROM users WHERE login=$1 AND active FOR UPDATE",
          [login.toLowerCase()],
        )
      ).rows[0]?.id;
      if (!user) throw Error("Unknown account");
      await tx.query(
        "UPDATE auth_tokens SET consumed_at=now() WHERE user_id=$1 AND consumed_at IS NULL",
        [user],
      );
    }
    await tx.query(
      "INSERT INTO auth_tokens VALUES($1,$2,$3,now()+$4::interval,NULL)",
      [
        digest(token),
        user ?? null,
        user ? "reset" : "invite",
        user ? "15 minutes" : "24 hours",
      ],
    );
    await audit(tx, user ? "reset_issued" : "invite_issued", user);
  });
  return token;
}
