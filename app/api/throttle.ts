import type { Sql } from "./database";
import { digest } from "./tokens";

// Reserve before Argon2. Failed or interrupted requests count until the
// fixed window ends. Rejections never extend the deadline.
export async function reserve(db: Sql, key: string, max: number) {
  const result = await db.query<{ until_at: string }>(
    `
 INSERT INTO auth_limits AS l(bucket,hits,until_at) VALUES($1,1,now()+interval '15 minutes')
 ON CONFLICT(bucket) DO UPDATE SET
 hits=CASE WHEN l.until_at<=now() THEN 1 ELSE l.hits+1 END,
 until_at=CASE WHEN l.until_at<=now() THEN excluded.until_at ELSE l.until_at END
 WHERE l.hits<$2 OR l.until_at<=now() RETURNING until_at::text`,
    [digest(key), max],
  );
  return result.rows[0]?.until_at;
}
export async function release(db: Sql, key: string, until: string) {
  await db.query(
    "DELETE FROM auth_limits WHERE bucket=$1 AND until_at=$2::timestamptz",
    [digest(key), until],
  );
}
export async function prune(db: Sql) {
  await db.query(
    "DELETE FROM auth_limits WHERE bucket IN (SELECT bucket FROM auth_limits WHERE until_at<=now() ORDER BY until_at LIMIT 64) AND until_at<=now()",
  );
}
