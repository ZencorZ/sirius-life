import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Database } from "./database";

const scripts = [
  "001.sql",
  "002.sql",
  "003.sql",
  "004.sql",
  "005.sql",
  "006.sql",
  "007.sql",
  "008.sql",
  "009.sql",
  "010.sql",
  "011.sql",
];
export async function migrate(db: Database, checkOnly = false) {
  const files = await Promise.all(
    scripts.map(async (name) => {
      const sql = (
        await readFile(new URL(name, import.meta.url), "utf8")
      ).replaceAll("\r\n", "\n");
      return {
        name,
        sql,
        digest: createHash("sha256").update(sql).digest("hex"),
      };
    }),
  );
  await db.transaction(async (tx) => {
    if (!checkOnly) {
      await tx.query("SELECT pg_advisory_xact_lock(100,1)");
      await tx.query(
        "CREATE TABLE IF NOT EXISTS schema_migrations(name text PRIMARY KEY,digest text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())",
      );
    }
    const { rows } = await tx.query<{ name: string; digest: string }>(
      "SELECT name,digest FROM schema_migrations ORDER BY name",
    );
    rows.forEach(({ name, digest }, i) => {
      if (files[i]?.name !== name || files[i]?.digest !== digest)
        throw Error("Migration history mismatch");
    });
    if (checkOnly && files.length !== rows.length)
      throw Error("Run npm run migrate:pg");
    for (const file of files.slice(rows.length)) {
      await tx.exec(file.sql);
      await tx.query(
        "INSERT INTO schema_migrations(name,digest) VALUES($1,$2)",
        [file.name, file.digest],
      );
    }
  });
}
