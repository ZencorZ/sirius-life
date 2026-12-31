// Independently authored, local app-only synthetic data for migration regressions.
// All values are invented for these tests; no external fixture dependency.
import { createHash, randomUUID } from "node:crypto";
import type { Database } from "./database";

const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const id = randomUUID;

type Person = { owner: string; task: string; journal: string; grant: string };
export type AppFixtureData = { people: [Person, Person] };

export async function seedApp005(db: Database): Promise<AppFixtureData> {
  const person = (): Person => ({
    owner: id(),
    task: id(),
    journal: id(),
    grant: id(),
  });
  const people: [Person, Person] = [person(), person()];
  await db.transaction(async (tx) => {
    for (const [index, p] of people.entries()) {
      const label = index ? "Beta" : "Alpha";
      const day = index ? "2025-02-04" : "2025-02-03";
      const taskVersion = index ? 3 : 2;
      const request = id();
      await tx.query(
        "INSERT INTO users(id,login,password_hash) VALUES($1,$2,$3)",
        [
          p.owner,
          `fixture_${label.toLowerCase()}`,
          "synthetic-not-a-login-hash",
        ],
      );
      await tx.query(
        "INSERT INTO sessions(user_id,token_hash,expires_at) VALUES($1,$2,$3)",
        [p.owner, hash(id()), "2035-02-01T10:00:00Z"],
      );
      await tx.query(
        "INSERT INTO auth_tokens(token_hash,user_id,purpose,expires_at) VALUES($1,$2,'reset',$3)",
        [hash(id()), p.owner, "2035-02-01T10:00:00Z"],
      );
      await tx.query("INSERT INTO auth_audit(user_id,event) VALUES($1,$2)", [
        p.owner,
        "synthetic-event",
      ]);
      await tx.query(
        "INSERT INTO tasks(owner_id,id,title,day,show_on_calendar,version,details) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [
          p.owner,
          p.task,
          `Fixture task ${label}`,
          day,
          index === 0,
          taskVersion,
          `Invented details ${label}`,
        ],
      );
      await tx.query(
        "INSERT INTO completions(owner_id,id,completed_at) VALUES($1,$2,$3)",
        [p.owner, p.task, `${day}T08:30:00Z`],
      );
      await tx.query(
        "INSERT INTO receipts(owner_id,key,payload,result) VALUES($1,$2,$3::jsonb,$4::jsonb)",
        [
          p.owner,
          request,
          JSON.stringify(hash(`fixture-receipt-${label}`)),
          JSON.stringify({ id: p.task, version: taskVersion }),
        ],
      );
      await tx.query(
        "INSERT INTO mcp_grants(id,owner_id,client,scopes,expires,interaction_hash) VALUES($1,$2,$3,$4,$5,$6)",
        [
          p.grant,
          p.owner,
          "synthetic-client",
          ["tasks:read"],
          "2035-02-01T10:00:00Z",
          hash(id()),
        ],
      );
      await tx.query(
        "INSERT INTO mcp_proposals(grant_id,task_id,version,request_id,decision) VALUES($1,$2,$3,$4,$5)",
        [p.grant, p.task, taskVersion, id(), index ? "reject" : "approve"],
      );
      await tx.query(
        "INSERT INTO mcp_audit(owner_id,grant_id,client,action,object_id,request_id,outcome,before_version,after_version) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        [
          p.owner,
          p.grant,
          "synthetic-client",
          "fixture-read",
          p.task,
          id(),
          "ok",
          taskVersion,
          taskVersion,
        ],
      );
      await tx.query(
        "INSERT INTO journal_entries(owner_id,id,day,title,body,version) VALUES($1,$2,$3,$4,$5,2)",
        [
          p.owner,
          p.journal,
          day,
          `Fixture journal ${label}`,
          "An invented memory for a local test.",
        ],
      );
      await tx.query(
        "INSERT INTO journal_moods(owner_id,day,mood,version) VALUES($1,$2,$3,2)",
        [p.owner, day, index ? 2 : 3],
      );
      await tx.query(
        "INSERT INTO journal_proposals(owner_id,grant_id,entry_id,version,decision) VALUES($1,$2,$3,2,$4)",
        [p.owner, p.grant, p.journal, index ? "reject" : "approve"],
      );
      await tx.query(
        "INSERT INTO inbox_items(owner_id,body,version,archived) VALUES($1,$2,2,$3)",
        [p.owner, `Fixture inbox ${label}`, index === 1],
      );
      await tx.query(
        "INSERT INTO inbox_items(owner_id,target_type,target_id,version) VALUES($1,'task',$2,2)",
        [p.owner, p.task],
      );
    }
  });
  return { people };
}

export async function seedApp006(db: Database) {
  await db.query(
    "INSERT INTO auth_limits(bucket,hits,until_at) VALUES($1,3,$2)",
    ["synthetic-bucket", "2035-02-01T10:00:00Z"],
  );
}

export async function seedApp007(db: Database, fixture: AppFixtureData) {
  await db.transaction(async (tx) => {
    for (const [index, p] of fixture.people.entries()) {
      const series = id();
      const rule = {
        frequency: "daily",
        start_day: "2025-02-01",
        end: { type: "never" },
      };
      await tx.query(
        "INSERT INTO task_series(owner_id,id,title,details,show_on_calendar,rule,version) VALUES($1,$2,$3,$4,$5,$6::jsonb,1)",
        [
          p.owner,
          series,
          `Fixture recurrence ${index + 1}`,
          "Synthetic recurring plan",
          index === 0,
          JSON.stringify(rule),
        ],
      );
      await tx.query(
        "INSERT INTO task_occurrence_states(owner_id,series_id,original_day,version,completed_at) VALUES($1,$2,$3,$4,$5)",
        [
          p.owner,
          series,
          "2025-02-02",
          index ? 2 : 1,
          index ? null : "2025-02-02T08:30:00Z",
        ],
      );
    }
  });
}
