import { randomUUID } from "node:crypto";
import type { Sql } from "./database";
import type { Task, Command } from "@life/contracts";
export const list = (
  db: Sql,
  owner: string,
  id?: string,
  day?: string,
  limit?: number,
  offset = 0,
) =>
  db
    .query<Task>(
      "SELECT id,title,details,day::text,show_on_calendar,version,completed_at FROM tasks LEFT JOIN completions USING(owner_id,id) WHERE owner_id=$1 AND ($2::uuid IS NULL OR id=$2) AND ($3::date IS NULL OR day=$3) ORDER BY day,id LIMIT $4 OFFSET $5",
      [owner, id ?? null, day ?? null, limit ?? null, offset],
    )
    .then((r) => r.rows);
export type Change =
  | Command
  | { action: "move"; id: string; day: string; version: number }
  | {
      action: "patch";
      id: string;
      title?: string;
      show_on_calendar?: boolean;
      version: number;
    };
export async function apply(
  tx: Sql,
  owner: string,
  key: string,
  c: Change,
  details: string | null = null,
) {
  // Serialize retries before reading receipts. UUID casts normalize case.
  await tx.query(
    "SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text || $2::uuid::text,0))",
    [owner, key],
  );
  const receipt = await tx.query<{
    matches: boolean;
    result: { id: string; version: number };
  }>(
    "SELECT payload=to_jsonb(encode(sha256(convert_to($3::jsonb::text,'UTF8')),'hex')) AS matches,result FROM receipts WHERE owner_id=$1 AND key=$2",
    [owner, key, JSON.stringify(c)],
  );
  const old = receipt.rows[0];
  if (old) return old.matches ? old.result : 409;
  const id = c.action === "create" ? randomUUID() : c.id;
  const ids = [owner, id];
  if (c.action === "create") {
    await tx.query(
      "INSERT INTO tasks(owner_id,id,title,day,show_on_calendar,details) VALUES($1,$2,$3,$4,$5,$6)",
      [...ids, c.title, c.day, c.show_on_calendar, details],
    );
  } else {
    const row = (
      await tx.query<{ version: number }>(
        "SELECT version FROM tasks WHERE owner_id=$1 AND id=$2 FOR UPDATE",
        ids,
      )
    ).rows[0];
    if (!row) return 404;
    if (row.version !== c.version) return 409;
    if (c.action === "delete")
      await tx.query("DELETE FROM tasks WHERE owner_id=$1 AND id=$2", ids);
    else {
      if (c.action === "move")
        await tx.query("UPDATE tasks SET day=$3 WHERE owner_id=$1 AND id=$2", [
          ...ids,
          c.day,
        ]);
      if (c.action === "patch")
        await tx.query(
          "UPDATE tasks SET title=coalesce($3,title),show_on_calendar=coalesce($4,show_on_calendar) WHERE owner_id=$1 AND id=$2",
          [...ids, c.title ?? null, c.show_on_calendar ?? null],
        );
      if (c.action === "edit")
        await tx.query(
          "UPDATE tasks SET title=$3,day=$4,show_on_calendar=$5 WHERE owner_id=$1 AND id=$2",
          [...ids, c.title, c.day, c.show_on_calendar],
        );
      if (c.action === "complete")
        await tx.query(
          "INSERT INTO completions(owner_id,id) VALUES($1,$2) ON CONFLICT DO NOTHING",
          ids,
        );
      if (c.action === "reopen")
        await tx.query(
          "DELETE FROM completions WHERE owner_id=$1 AND id=$2",
          ids,
        );
      await tx.query(
        "UPDATE tasks SET version=version+1 WHERE owner_id=$1 AND id=$2",
        ids,
      );
    }
  }
  const result = { id, version: c.action === "create" ? 1 : c.version + 1 };
  await tx.query(
    "INSERT INTO receipts VALUES($1,$2,to_jsonb(encode(sha256(convert_to($3::jsonb::text,'UTF8')),'hex')),$4)",
    [owner, key, JSON.stringify(c), JSON.stringify(result)],
  );
  return result;
}
