import { search } from "./search";
import type { SearchInput } from "@life/contracts";
import type { Database, Sql } from "./database";
import { list, apply, type Change } from "./domain";
import type { Command } from "@life/contracts";
export const scopes = [
  "tasks:read",
  "tasks:write",
  "tasks:delete:propose",
] as const;
export type Actor = {
  owner: string;
  client: string;
  grant: string;
  permissions: string[];
};
export type Query =
  | { action: "list"; day?: string; offset: number; limit: number }
  | { action: "get"; id: string };
export type Operation =
  Query | Change | { action: "propose"; id: string; version: number };
export const needed = (op: Operation) =>
  op.action === "list" || op.action === "get"
    ? scopes[0]
    : op.action === "propose"
      ? scopes[2]
      : scopes[1];
export async function authorized(tx: Sql, a: Actor) {
  return (
    await tx.query<{ scopes: string[] }>(
      "SELECT scopes FROM mcp_grants g JOIN users u ON u.id=g.owner_id WHERE g.id=$1 AND g.owner_id=$2 AND client=$3 AND u.active AND revoked IS NULL AND expires>clock_timestamp() FOR SHARE OF g,u",
      [a.grant, a.owner, a.client],
    )
  ).rows[0];
}
export async function record(
  tx: Sql,
  a: Actor,
  action: string,
  outcome: string,
  id?: string,
  key?: string,
  before?: number,
  after?: number,
  proposal?: string,
) {
  await tx.query(
    "INSERT INTO mcp_audit(owner_id,grant_id,client,action,outcome,object_id,request_id,before_version,after_version,proposal_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
    [
      a.owner,
      a.grant,
      a.client,
      action,
      outcome,
      id,
      key,
      before,
      after,
      proposal,
    ],
  );
}
async function propose(
  tx: Sql,
  a: Actor,
  c: Extract<Operation, { action: "propose" }>,
  key: string,
) {
  const params = [a.grant, key, c.id, c.version];
  const existing = async () =>
    (
      await tx.query<{ id: string; matches: boolean; valid: boolean }>(
        "SELECT id,task_id=$3 AND version=$4 AS matches,decision IS NULL AND expires>clock_timestamp() AS valid FROM mcp_proposals WHERE grant_id=$1 AND request_id=$2",
        params,
      )
    ).rows[0];
  const row = (
    await tx.query<{ version: number }>(
      "SELECT version FROM tasks WHERE owner_id=$1 AND id=$2 FOR UPDATE",
      [a.owner, c.id],
    )
  ).rows[0];
  if (!row) return 404;
  if (row.version !== c.version) return 409;
  await tx.query(
    "INSERT INTO mcp_proposals(grant_id,request_id,task_id,version) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
    params,
  );
  const saved = await existing();
  return saved.matches && saved.valid
    ? { proposal: saved.id, version: c.version }
    : 409;
}
export class TaskService {
  search(a: Actor, input: SearchInput) {
    return this.db.transaction(async (tx) => {
      const scope = input.section + ":read",
        grant = await authorized(tx, a);
      if (!grant?.scopes.includes(scope) || !a.permissions.includes(scope))
        return null;
      return search(tx, a.owner, input);
    });
  }
  constructor(private db: Database) {}
  read(owner: string) {
    return list(this.db, owner);
  }
  write(owner: string, key: string, c: Command) {
    return this.db.transaction((tx) => apply(tx, owner, key, c));
  }
  call(a: Actor, op: Operation, key?: string) {
    return this.db.transaction(async (tx) => {
      const grant = await authorized(tx, a),
        scope = needed(op);
      const id = "id" in op ? op.id : undefined;
      if (
        !grant?.scopes.includes(scope) ||
        !a.permissions.includes(scope) ||
        op.action === "delete"
      ) {
        await record(tx, a, op.action, "forbidden", id, key);
        return 403;
      }
      const result =
        op.action === "list"
          ? {
              tasks: await list(
                tx,
                a.owner,
                undefined,
                op.day,
                op.limit,
                op.offset,
              ),
            }
          : op.action === "get"
            ? (await list(tx, a.owner, op.id))[0]
            : op.action === "propose"
              ? await propose(tx, a, op, key!)
              : await apply(tx, a.owner, key!, op);
      const value = result ?? 404;
      await record(
        tx,
        a,
        op.action,
        typeof value === "number" ? String(value) : "ok",
        typeof value === "object" && "id" in value ? value.id : id,
        key,
        "version" in op ? op.version : undefined,
        typeof value === "object" && "version" in value
          ? value.version
          : undefined,
        typeof value === "object" && "proposal" in value
          ? value.proposal
          : undefined,
      );
      return value;
    });
  }
}
