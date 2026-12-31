// Local PGlite fixture/migration simulation only. Actual PostgreSQL role,
// separate-cluster and pg_dump/restore assertions live in hosted verify.sh.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import { hash, verify, argon2id } from "argon2";
import { embedded } from "../../api/database";
import { migrate } from "../../api/migrations";
import { digest } from "../../api/tokens";

const previous = [
  "auth_audit", "auth_tokens", "completions", "inbox_items",
  "journal_entries", "journal_moods", "journal_proposals", "mcp_audit",
  "mcp_grants", "mcp_proposals", "receipts", "schema_migrations",
  "sessions", "tasks", "users",
];
const full = [...previous, "auth_limits", "task_occurrence_states", "task_series"].sort();
const sqlFile = async (name: string) =>
  (await readFile(new URL(name, import.meta.url), "utf8"))
    .replaceAll("\r\n", "\n").replace(/^\\set ON_ERROR_STOP on\n/m, "");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

test("true populated 005 fixture upgrades, preserves all old table content, and populates 006 and 007 state", async t => {
  const db = embedded();
  t.after(() => db.close());
  await db.exec("CREATE TABLE schema_migrations(name text PRIMARY KEY,digest text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())");
  for (let i=1;i<=5;i++) {
    const name=String(i).padStart(3,"0")+".sql";
    const text=await sqlFile("../../api/"+name);
    await db.exec(text);
    await db.query("INSERT INTO schema_migrations(name,digest) VALUES($1,$2)",[name,sha(text)]);
  }
  const opts={type:argon2id,memoryCost:65536,timeCost:3,parallelism:1};
  const pwA=randomBytes(32).toString("base64url"), pwB=randomBytes(32).toString("base64url");
  const a=await hash(pwA,opts), b=await hash(pwB,opts);
  assert.notEqual(a,b); assert.ok(await verify(a,pwA)); assert.ok(await verify(b,pwB));
  const fixture=(await sqlFile("./legacy-seed.sql")).replace("__ARGON_A__",a).replace("__ARGON_B__",b);
  assert.ok(!fixture.includes("__ARGON_"));
  await db.exec(fixture);
  async function tables() {
    return (await db.query<{tablename:string}>("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename COLLATE \"C\"")).rows.map(r=>r.tablename);
  }
  async function manifest(names:string[], flavor:"old"|"preserved"|"full") {
    const result=[];
    for(const table of names) {
      let json="to_jsonb(t)", filter="";
      if(flavor==="preserved") {
        if(table==="auth_tokens")json+="-'invite_login'-'revoked_at'";
        if(table==="sessions")json+="-'secure_web'";
        if(table==="schema_migrations")filter="WHERE name NOT IN ('006.sql','007.sql')";
      }
      const rows=(await db.query<{row:string}>(`SELECT (${json})::text AS row FROM public.${table} t ${filter} ORDER BY (${json})::text COLLATE "C"`)).rows;
      assert.ok(rows.length>0,table);
      result.push([table,rows.length,sha(rows.map(r=>r.row).join("\n")+"\n")]);
    }
    return result;
  }
  assert.deepEqual(await tables(),previous);
  const old=await manifest(previous,"old");
  await assert.rejects(migrate(db,true),/migrate:pg/);
  await migrate(db); await migrate(db); await migrate(db,true);
  assert.deepEqual(await tables(),full);
  assert.deepEqual(await manifest(previous,"preserved"),old);
  const sessions=(await db.query<{secure_web:boolean}>("SELECT secure_web FROM sessions")).rows;
  assert.equal(sessions.length,2);
  assert.ok(sessions.every(r=>!r.secure_web));
  for (const [label,revoked,consumed] of [
    ["synthetic-unbound-invite",true,false],
    ["synthetic-consumed-invite",false,true],
    ["synthetic-legacy-reset",false,false],
  ] as const) {
    const result=(await db.query<{revoked:boolean,consumed:boolean,invite_login:string|null}>(
      "SELECT revoked_at IS NOT NULL AS revoked, consumed_at IS NOT NULL AS consumed, invite_login FROM auth_tokens WHERE token_hash=$1",
      [digest(label)],
    )).rows;
    assert.deepEqual(result,[{revoked,consumed,invite_login:null}]);
  }
  const owners=(await db.query<{login:string,password_hash:string}>("SELECT login,password_hash FROM users ORDER BY login")).rows;
  assert.deepEqual(owners.map(r=>r.login),["data_gate_a","data_gate_b"]);
  assert.ok(await verify(owners[0].password_hash,pwA)); assert.ok(await verify(owners[1].password_hash,pwB));
  assert.equal((await db.query("SELECT * FROM auth_limits")).rows.length,0);
  assert.equal((await db.query("SELECT * FROM task_series")).rows.length,0);
  assert.equal((await db.query("SELECT * FROM task_occurrence_states")).rows.length,0);
  await db.exec(await sqlFile("./post-upgrade-seed.sql"));
  await db.exec(await sqlFile("./post-007-seed.sql"));
  const snapshot=await manifest(full,"full");
  assert.equal(snapshot.length,18);
  await db.query("INSERT INTO tasks(owner_id,id,title,day,show_on_calendar) VALUES('00000000-0000-4000-8000-000000000001','90000000-0000-4000-8000-000000000001','Synthetic post-snapshot canary','2026-01-04',false)");
  const after=await manifest(full,"full");
  assert.deepEqual(after.filter(r=>r[0]!=="tasks"),snapshot.filter(r=>r[0]!=="tasks"));
  assert.equal(Number(after.find(r=>r[0]==="tasks")?.[1]), Number(snapshot.find(r=>r[0]==="tasks")?.[1])+1);
  assert.notEqual(after.find(r=>r[0]==="tasks")?.[2],snapshot.find(r=>r[0]==="tasks")?.[2]);
});
