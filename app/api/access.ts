import { decide } from "./journal";
import type { FastifyInstance } from "fastify";
import type { Database } from "./database";
import { identity } from "./auth";
import { record, scopes } from "./task-service";
import { apply } from "./domain";
import { z } from "zod";
export function access(app: FastifyInstance, db: Database) {
  app.route({
    method: ["GET", "POST"],
    url: "/api/access",
    async handler(req, res) {
      const me = await identity(db, req);
      if (!me || me.sid !== req.headers["x-session-id"])
        return res.code(401).send();
      const owner = me.id;
      if (req.method === "GET")
        return {
          grants: (
            await db.query(
              "SELECT id,client,scopes,expires FROM mcp_grants WHERE owner_id=$1 AND revoked IS NULL AND expires>now()",
              [owner],
            )
          ).rows,
          journal: (
            await db.query(
              "SELECT p.id,p.target_type,g.client,coalesce(e.title,left(e.body,80)) AS title,e.day::text,e.version FROM journal_proposals p JOIN journal_entries e ON e.id=p.entry_id AND e.owner_id=p.owner_id AND e.version=p.version JOIN mcp_grants g ON g.id=p.grant_id AND g.owner_id=p.owner_id WHERE p.owner_id=$1 AND p.decision IS NULL AND p.expires>now() AND g.revoked IS NULL AND g.expires>now()",
              [owner],
            )
          ).rows,
          proposals: (
            await db.query(
              "SELECT p.id,t.title,t.day,t.version,g.client,p.expires FROM mcp_proposals p JOIN mcp_grants g ON g.id=p.grant_id JOIN tasks t ON t.id=p.task_id AND t.owner_id=g.owner_id AND t.version=p.version WHERE g.owner_id=$1 AND g.revoked IS NULL AND g.expires>now() AND p.expires>now() AND p.decision IS NULL",
              [owner],
            )
          ).rows,
        };
      const input = z
        .strictObject({
          action: z.enum(["approve", "reject", "revoke"]),
          target: z.enum(["task", "journal"]).optional(),
          id: z.string().min(1).max(200),
        })
        .safeParse(req.body);
      if (!input.success) return res.code(400).send();
      const { action, id } = input.data;
      const ok = await db.transaction(async (tx) => {
        if (action === "revoke") {
          const g = (
            await tx.query<{ client: string }>(
              "UPDATE mcp_grants SET revoked=now() WHERE id=$1 AND owner_id=$2 AND revoked IS NULL RETURNING client",
              [id, owner],
            )
          ).rows[0];
          if (!g) return false;
          await record(
            tx,
            { owner, grant: id, client: g.client, permissions: [] },
            action,
            "ok",
          );
          return true;
        }
        if (!z.uuid().safeParse(id).success) return false;
        if (input.data.target === "journal")
          return decide(tx, owner, id, action);
        const p = (
          await tx.query<{
            client: string;
            grant_id: string;
            task_id: string;
            version: number;
          }>(
            "SELECT g.client,p.grant_id,p.task_id,p.version FROM mcp_proposals p JOIN mcp_grants g ON g.id=p.grant_id WHERE p.id=$1 AND g.owner_id=$2 AND $3=ANY(g.scopes) AND g.revoked IS NULL AND g.expires>clock_timestamp() AND p.expires>clock_timestamp() AND p.decision IS NULL FOR UPDATE OF g,p",
            [id, owner, scopes[2]],
          )
        ).rows[0];
        if (!p) return false;
        const actor = {
          owner,
          grant: p.grant_id,
          client: p.client,
          permissions: [],
        };
        if (action === "approve") {
          const outcome = await apply(tx, owner, id, {
            action: "delete",
            id: p.task_id,
            version: p.version,
          });
          if (typeof outcome === "number") {
            await record(
              tx,
              actor,
              action,
              "stale",
              p.task_id,
              id,
              p.version,
              undefined,
              id,
            );
            return false;
          }
        }
        await tx.query("UPDATE mcp_proposals SET decision=$2 WHERE id=$1", [
          id,
          action,
        ]);
        await record(
          tx,
          actor,
          action,
          "ok",
          p.task_id,
          id,
          p.version,
          undefined,
          id,
        );
        return true;
      });
      return ok ? { ok } : res.code(409).send();
    },
  });
}
