import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import {
  fields,
  inboxCommand,
  type InboxCommand,
  type InboxOperation,
  type InboxItem,
  type InboxResult,
} from "@life/contracts";
import type { Database, Sql } from "./database";
import { apply } from "./domain";
import { change as journalChange } from "./journal";
import { authorized, record, type Actor } from "./task-service";
import { identity } from "./auth";
import { digest } from "./tokens";

export const inboxScopes = ["inbox:read", "inbox:write"] as const;
export function required(action: InboxOperation["action"]) {
  switch (action) {
    case "get":
    case "list":
      return ["inbox:read"];
    case "route_task":
      return [...inboxScopes, "tasks:write"];
    case "route_journal":
      return [...inboxScopes, "journal:write"];
    default:
      return ["inbox:write"];
  }
}
async function select(
  tx: Sql,
  owner: string,
  id?: string,
  archive?: boolean,
  limit?: number,
  offset = 0,
) {
  return (
    await tx.query<InboxItem>(
      `SELECT id,version,created_at,body AS text,archived FROM inbox_items
WHERE owner_id=$1 AND target_id IS NULL AND ($2::uuid IS NULL OR id=$2)
AND ($3::boolean IS NULL OR archived=$3)
ORDER BY created_at DESC,id LIMIT $4 OFFSET $5`,
      [owner, id ?? null, archive ?? null, limit ?? null, offset],
    )
  ).rows;
}
async function write(
  tx: Sql,
  a: Actor,
  c: InboxCommand,
): Promise<InboxResult | 404 | 409 | 422> {
  const owner = a.owner;
  await tx.query(
    "SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text || $2::uuid::text,0))",
    [owner, c.key],
  );
  const hash = digest(JSON.stringify(["inbox", c]));
  const receipt = (
    await tx.query<{ payload: string; result: InboxResult }>(
      "SELECT payload,result FROM receipts WHERE owner_id=$1 AND key=$2",
      [owner, c.key],
    )
  ).rows[0];
  if (receipt) return receipt.payload === hash ? receipt.result : 409;
  let result: InboxResult;
  if (c.action === "create") {
    result = (
      await tx.query<InboxResult>(
        "INSERT INTO inbox_items(owner_id,body) VALUES($1,$2) RETURNING id,version",
        [owner, c.text],
      )
    ).rows[0];
  } else {
    const item = (
      await tx.query<{
        body: string | null;
        version: number;
        archived: boolean;
      }>(
        "SELECT body,version,archived FROM inbox_items WHERE owner_id=$1 AND id=$2 FOR UPDATE",
        [owner, c.id],
      )
    ).rows[0];
    if (!item) return 404;
    if (
      !item.body ||
      item.version !== c.version ||
      item.archived !== (c.action === "restore")
    )
      return 409;
    result = { id: c.id, version: c.version + 1 };
    if (c.action === "route_task" || c.action === "route_journal") {
      // Reuse the destination's transactional write; never commit an intermediate copy.
      let created;
      if (c.action === "route_task") {
        const title = fields.title.safeParse(c.title ?? item.body);
        if (!title.success) return 422;
        created = await apply(
          tx,
          owner,
          randomUUID(),
          {
            action: "create",
            title: title.data,
            day: c.day,
            show_on_calendar: c.show_on_calendar,
          },
          title.data === item.body ? null : item.body,
        );
        result.target = "task";
      } else {
        created = await journalChange(tx, a, {
          action: "create",
          key: randomUUID(),
          text: item.body,
          day: c.day,
          time: c.time,
          title: c.title,
        });
        result.target = "journal";
      }
      if (typeof created === "number" || !created.id || !created.version)
        throw Error("Destination failed");
      result.targetId = created.id;
      result.targetVersion = created.version;
      const linked = await tx.query(
        "UPDATE inbox_items SET body=NULL,target_type=$3,target_id=$4,version=version+1 WHERE owner_id=$1 AND id=$2 AND target_id IS NULL AND version=$5 RETURNING id",
        [owner, c.id, result.target, created.id, c.version],
      );
      if (linked.rows.length !== 1) throw Error("Link failed");
      await record(
        tx,
        a,
        "inbox_link_" + result.target,
        "ok",
        created.id,
        c.key,
        undefined,
        created.version,
      );
    } else {
      await tx.query(
        "UPDATE inbox_items SET body=coalesce($3,body),archived=$4,version=version+1 WHERE owner_id=$1 AND id=$2",
        [
          owner,
          c.id,
          c.action === "edit" ? c.text : null,
          c.action === "archive",
        ],
      );
    }
  }
  await tx.query(
    "INSERT INTO receipts(owner_id,key,payload,result) VALUES($1,$2,$3,$4)",
    [owner, c.key, JSON.stringify(hash), JSON.stringify(result)],
  );
  return result;
}
export class InboxService {
  constructor(private db: Database) {}
  active(owner: string, archive: boolean) {
    return select(this.db, owner, undefined, archive);
  }
  run(actor: Actor | string, c: InboxOperation) {
    const a =
      typeof actor === "string"
        ? {
            owner: actor,
            grant: "",
            client: "web",
            permissions: [] as string[],
          }
        : actor;
    return this.db.transaction(async (tx) => {
      if (typeof actor !== "string") {
        const grant = await authorized(tx, a);
        if (
          !grant ||
          !required(c.action).every(
            (s) => grant.scopes.includes(s) && a.permissions.includes(s),
          )
        ) {
          await record(tx, a, "inbox_" + c.action, "forbidden");
          return 403;
        }
      }
      const r =
        c.action === "list"
          ? {
              items: await select(
                tx,
                a.owner,
                undefined,
                c.archived,
                c.limit,
                c.offset,
              ),
            }
          : c.action === "get"
            ? ((await select(tx, a.owner, c.id))[0] ?? 404)
            : await write(tx, a, c);
      await record(
        tx,
        a,
        "inbox_" + c.action,
        typeof r === "number" ? String(r) : "ok",
        typeof r === "object" && "id" in r
          ? r.id
          : "id" in c
            ? c.id
            : undefined,
        "key" in c ? c.key : undefined,
        "version" in c ? c.version : undefined,
        typeof r === "object" && "version" in r ? r.version : undefined,
      );
      return r;
    });
  }
}
export function inboxRoutes(app: FastifyInstance, db: Database) {
  const service = new InboxService(db);
  app.route({
    method: ["GET", "POST"],
    url: "/api/inbox",
    bodyLimit: 32768,
    async handler(req, res) {
      const me = await identity(db, req);
      if (!me || me.sid !== req.headers["x-session-id"])
        return res.code(401).send();
      if (req.method === "GET")
        return service.active(
          me.id,
          (req.query as { archived?: string }).archived === "true",
        );
      const cmd = inboxCommand.safeParse(req.body);
      if (!cmd.success) return res.code(400).send();
      const result = await service.run(me.id, cmd.data);
      return typeof result === "number" ? res.code(result).send() : result;
    },
  });
}
