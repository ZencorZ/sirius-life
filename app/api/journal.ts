import { z } from "zod";
import type { FastifyInstance } from "fastify";
import {
  journalCommand,
  type Entry,
  type Operation,
  type JournalCommand,
  type Mark,
} from "@life/contracts";
import type { Database, Sql } from "./database";
import { identity } from "./auth";
import { type Actor, authorized, record } from "./task-service";
import { digest } from "./tokens";
export const journalScopes = [
  "journal:read",
  "journal:write",
  "journal:delete:propose",
] as const;
export function permission(action: Operation["action"]) {
  return action === "list" || action === "get"
    ? journalScopes[0]
    : action === "propose_delete"
      ? journalScopes[2]
      : journalScopes[1];
}
async function entries(
  tx: Sql,
  owner: string,
  id?: string,
  day?: string,
  limit?: number,
  offset = 0,
) {
  return (
    await tx.query<Entry>(
      `SELECT e.id,e.version,e.day::text,to_char(e.at_time,'HH24:MI') AS time,e.title,e.body AS text,
m.mood,coalesce(m.version,0) AS "moodVersion" FROM journal_entries e LEFT JOIN journal_moods m USING(owner_id,day)
WHERE owner_id=$1 AND ($2::uuid IS NULL OR e.id=$2) AND ($3::date IS NULL OR e.day=$3)
ORDER BY e.day DESC,e.at_time DESC NULLS LAST,e.id LIMIT $4 OFFSET $5`,
      [owner, id ?? null, day ?? null, limit ?? null, offset],
    )
  ).rows;
}
async function marks(tx: Sql, owner: string, day?: string) {
  return (
    await tx.query<Mark & { day: string }>(
      'SELECT day::text,mood,version AS "moodVersion" FROM journal_moods WHERE owner_id=$1 AND ($2::date IS NULL OR day=$2)',
      [owner, day ?? null],
    )
  ).rows;
}
async function lock(tx: Sql, owner: string) {
  await tx.query(
    "SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text,714))",
    [owner],
  );
}
// The caller holds the owner's journal lock for the entire transaction.
// Retain the version so stale mood writes cannot recreate the old value.
async function clearLastMood(tx: Sql, owner: string, day: string) {
  await tx.query(
    "UPDATE journal_moods SET mood=NULL,version=version+1 WHERE owner_id=$1 AND day=$2 AND mood IS NOT NULL AND NOT EXISTS (SELECT 1 FROM journal_entries WHERE owner_id=$1 AND day=$2)",
    [owner, day],
  );
}
type Result = {
  id?: string;
  version?: number;
  day?: string;
  moodVersion?: number;
  proposal?: string;
};
export async function change(
  tx: Sql,
  a: Actor,
  c: JournalCommand,
): Promise<Result | 404 | 409 | 400> {
  const owner = a.owner;
  await lock(tx, owner);
  const hash = digest(JSON.stringify(["journal", a.grant, c]));
  const old = (
    await tx.query<{ payload: string; result: Result }>(
      "SELECT payload,result FROM receipts WHERE owner_id=$1 AND key=$2",
      [owner, c.key],
    )
  ).rows[0];
  if (old) return old.payload === hash ? old.result : 409;
  const entry = "id" in c ? (await entries(tx, owner, c.id))[0] : undefined;
  if ("id" in c) {
    if (!entry) return 404;
    if (entry.version !== c.version) return 409;
  }
  const result: Result = {};
  if (c.action === "propose_delete") {
    result.proposal = (
      await tx.query<{ id: string }>(
        "INSERT INTO journal_proposals(owner_id,grant_id,entry_id,version) VALUES($1,$2,$3,$4) RETURNING id",
        [owner, a.grant || null, c.id, c.version],
      )
    ).rows[0].id;
    result.id = c.id;
    result.version = c.version;
  } else {
    const day = c.day ?? entry!.day;
    const mark = c.action === "mood" ? c : c.mark;
    const edit = c.action === "edit";
    const changed =
      !edit || ["title", "time", "text", "day"].some((field) => field in c);
    if (!changed && !mark) return 400;
    if (mark) {
      const version = (await marks(tx, owner, day))[0]?.moodVersion ?? 0;
      if (mark.moodVersion !== version) return 409;
      await tx.query(
        "INSERT INTO journal_moods(owner_id,day,mood,version) VALUES($1,$2,$3,1) ON CONFLICT(owner_id,day) DO UPDATE SET mood=excluded.mood,version=journal_moods.version+1",
        [owner, day, mark.mood],
      );
      result.moodVersion = version + 1;
      result.day = day;
    }
    if (c.action === "create") {
      result.id = (
        await tx.query<{ id: string }>(
          "INSERT INTO journal_entries(owner_id,day,at_time,title,body) VALUES($1,$2,$3,$4,$5) RETURNING id",
          [owner, day, c.time ?? null, c.title ?? null, c.text],
        )
      ).rows[0].id;
      result.version = 1;
    } else if (edit) {
      if (changed)
        await tx.query(
          "UPDATE journal_entries SET day=$3,at_time=$4,title=$5,body=$6,version=version+1 WHERE owner_id=$1 AND id=$2",
          [
            owner,
            c.id,
            day,
            c.time === undefined ? entry!.time : c.time,
            c.title === undefined ? entry!.title : c.title,
            c.text ?? entry!.text,
          ],
        );
      result.id = c.id;
      if (day !== entry!.day) await clearLastMood(tx, owner, entry!.day);
      result.version = c.version + Number(changed);
    }
  }
  await tx.query(
    "INSERT INTO receipts(owner_id,key,payload,result) VALUES($1,$2,$3,$4)",
    [owner, c.key, JSON.stringify(hash), JSON.stringify(result)],
  );
  return result;
}
export class JournalService {
  constructor(private db: Database) {}
  snapshot(owner: string) {
    return this.db.transaction(async (tx) => {
      await lock(tx, owner);
      return {
        entries: await entries(tx, owner),
        marks: await marks(tx, owner),
      };
    });
  }
  run(actor: Actor | string, c: Operation) {
    const web = typeof actor === "string";
    const a = web
      ? { owner: actor, client: "web", grant: "", permissions: [] as string[] }
      : actor;
    return this.db.transaction(async (tx) => {
      const scope = permission(c.action);
      if (
        !web &&
        (!a.permissions.includes(scope) ||
          !(await authorized(tx, a))?.scopes.includes(scope))
      ) {
        await record(tx, a, "journal_" + c.action, "forbidden");
        return 403;
      }
      const result = await (async () => {
        if (c.action === "get")
          return (await entries(tx, a.owner, c.id))[0] ?? 404;
        if (c.action === "list") {
          await lock(tx, a.owner);
          return {
            entries: await entries(
              tx,
              a.owner,
              undefined,
              c.day,
              c.limit,
              c.offset,
            ),
            marks: c.day ? await marks(tx, a.owner, c.day) : [],
          };
        }
        return change(tx, a, c);
      })();
      const success = typeof result !== "number" ? result : undefined;
      await record(
        tx,
        a,
        "journal_" + c.action,
        typeof result === "number" ? String(result) : "ok",
        success && "id" in success ? success.id : "id" in c ? c.id : undefined,
        "key" in c ? c.key : undefined,
        "version" in c ? c.version : undefined,
        success && "version" in success ? success.version : undefined,
        success && "proposal" in success ? success.proposal : undefined,
      );
      return result;
    });
  }
}
export async function decide(
  tx: Sql,
  owner: string,
  id: string,
  action: "approve" | "reject",
  localOnly = false,
) {
  const proposal = (
    await tx.query<{
      entry_id: string;
      version: number;
      grant_id: string | null;
    }>(
      "SELECT entry_id,version,grant_id FROM journal_proposals WHERE owner_id=$1 AND id=$2 AND decision IS NULL AND expires>clock_timestamp() AND target_type='journal' FOR UPDATE",
      [owner, id],
    )
  ).rows[0];
  if (!proposal || (localOnly && proposal.grant_id !== null)) return false;
  const { grant_id, entry_id, version } = proposal;
  await lock(tx, owner);
  const client = grant_id
    ? (
        await tx.query<{ client: string }>(
          "SELECT client FROM mcp_grants WHERE id=$1 AND owner_id=$2 AND revoked IS NULL AND expires>clock_timestamp() AND $3=ANY(scopes) FOR SHARE",
          [grant_id, owner, journalScopes[2]],
        )
      ).rows[0]?.client
    : "web";
  if (!client) return false;
  if (
    !(
      await tx.query(
        "SELECT 1 FROM journal_proposals WHERE id=$1 AND expires>clock_timestamp()",
        [id],
      )
    ).rows.length
  )
    return false;
  if (action === "approve") {
    const removed = (
      await tx.query<{ day: string }>(
        "DELETE FROM journal_entries WHERE owner_id=$1 AND id=$2 AND version=$3 RETURNING day::text",
        [owner, entry_id, version],
      )
    ).rows[0];
    if (!removed) return false;
    await clearLastMood(tx, owner, removed.day);
  }
  await tx.query("UPDATE journal_proposals SET decision=$2 WHERE id=$1", [
    id,
    action,
  ]);
  await record(
    tx,
    { owner, grant: grant_id ?? "", client, permissions: [] },
    "journal_" + action,
    "ok",
    entry_id,
    undefined,
    version,
    undefined,
    id,
  );
  return true;
}
export function journalRoutes(app: FastifyInstance, db: Database) {
  const decision = z.strictObject({
    target: z.literal("journal"),
    action: z.enum(["approve", "reject"]),
    id: z.uuid(),
  });
  app.post("/api/journal/decision", async (req, res) => {
    const me = await identity(db, req);
    if (!me || req.headers["x-session-id"] !== me.sid)
      return res.code(401).send();
    const parsed = decision.safeParse(req.body);
    if (!parsed.success) return res.code(400).send();
    const { id, action } = parsed.data;
    const ok = await db.transaction((tx) =>
      decide(tx, me.id, id, action, true),
    );
    return ok ? { ok } : res.code(409).send();
  });
  const service = new JournalService(db);
  app.route({
    url: "/api/journal",
    method: ["GET", "POST"],
    bodyLimit: 32768,
    async handler(req, res) {
      const me = await identity(db, req);
      if (!me || req.headers["x-session-id"] !== me.sid)
        return res.code(401).send();
      if (req.method === "GET") return service.snapshot(me.id);
      const c = journalCommand.safeParse(req.body);
      if (!c.success) return res.code(400).send();
      const result = await service.run(me.id, c.data);
      return typeof result === "number" ? res.code(result).send() : result;
    },
  });
}
