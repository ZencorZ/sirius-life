import { randomUUID } from "node:crypto";
import type { Database } from "./database";
import type { Task, Command } from "@life/contracts";
export const list = (db: Database, owner: string) =>
  db
    .query<Task>(
      "SELECT id,title,day::text,show_on_calendar,version,completed_at FROM tasks LEFT JOIN completions USING(owner_id,id) WHERE owner_id=$1 ORDER BY day,id",
      [owner],
    )
    .then((r) => r.rows);
export function execute(db: Database, owner: string, key: string, c: Command) {
  return db.transaction(async (tx) => {
    // Serialize retries before reading receipts. UUID casts normalize case.
    await tx.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text || $2::uuid::text,0))",
      [owner, key],
    );
    const receipt = await tx.query<{
      matches: boolean;
      result: { id: string };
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
        "INSERT INTO tasks(owner_id,id,title,day,show_on_calendar) VALUES($1,$2,$3,$4,$5)",
        [...ids, c.title, c.day, c.show_on_calendar],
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
    await tx.query(
      "INSERT INTO receipts VALUES($1,$2,to_jsonb(encode(sha256(convert_to($3::jsonb::text,'UTF8')),'hex')),$4)",
      [owner, key, JSON.stringify(c), JSON.stringify({ id })],
    );
    return { id };
  });
}
