import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { embedded, postgres, type Database, type Sql } from "./database";
import { migrate } from "./migrations";
import { AccountPreferencesService, devPreferenceModules } from "./account-preferences-service";
import {
  defaultAccountPreferences,
  preferenceGroups,
  preferenceModules,
  type PreferenceModule,
} from "../contracts/account-preferences";

const A = "00000000-0000-4000-8000-0000000000a1",
  B = "00000000-0000-4000-8000-0000000000b2",
  priorKey = "20000000-0000-4000-8000-000000000001";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const patch = (changes: unknown, version = 1, key = randomUUID()) => ({
  action: "patch", key, version, changes,
});
const oldTables = [
  "auth_audit", "auth_limits", "auth_tokens", "completions", "habit_day_states",
  "habit_revisions", "habits", "inbox_items", "journal_entries", "journal_moods",
  "journal_proposals", "mcp_audit", "mcp_grants", "mcp_proposals", "receipts",
  "schema_migrations", "sessions", "task_occurrence_states", "task_series",
  "task_series_revisions", "tasks", "users",
] as const;
const domainTables = oldTables.filter((name) => name !== "receipts" && name !== "schema_migrations");
async function fresh(mode: string) {
  if (mode === "postgres") {
    const schema = "test_" + randomUUID().replaceAll("-", "");
    const admin = postgres();
    try { await admin.query("CREATE SCHEMA " + schema); }
    finally { await admin.close(); }
    return {
      open: () => postgres(schema),
      async remove() {
        const db = postgres();
        try { await db.query("DROP SCHEMA " + schema + " CASCADE"); }
        finally { await db.close(); }
      },
    };
  }
  const folder = await mkdtemp(join(tmpdir(), "life-preferences-test-"));
  return {
    open: () => embedded(join(folder, "data")),
    remove: () => rm(folder, { recursive: true, force: true }),
  };
}
async function seed009(db: Database) {
  await db.exec("CREATE TABLE schema_migrations(name text PRIMARY KEY,digest text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())");
  for (let i = 1; i <= 9; i++) {
    const name = String(i).padStart(3, "0") + ".sql";
    const sql = (await readFile(new URL(name, import.meta.url), "utf8")).replaceAll("\r\n", "\n");
    await db.transaction(async (tx) => {
      await tx.exec(sql);
      await tx.query("INSERT INTO schema_migrations(name,digest) VALUES($1,$2)", [name, sha(sql)]);
    });
  }
  await db.exec(await readFile(new URL("./test-fixtures/preferences-old009.sql", import.meta.url), "utf8"));
}
async function tables(db: Sql) {
  return (
    await db.query<{ tablename: string }>(
      'SELECT tablename FROM pg_tables WHERE schemaname=current_schema() ORDER BY tablename COLLATE "C"',
    )
  ).rows.map((r) => r.tablename);
}
async function fingerprint(db: Sql, names: readonly string[], upgraded = false) {
  const values = [];
  for (const name of names) {
    assert.ok(oldTables.includes(name as typeof oldTables[number]));
    const filter = upgraded && name === "schema_migrations" ? "WHERE name NOT IN ('010.sql','011.sql')" : "";
    const rows = (
      await db.query<{ row: string }>(
        `SELECT to_jsonb(t)::text AS row FROM ${name} t ${filter} ORDER BY to_jsonb(t)::text COLLATE "C"`,
      )
    ).rows;
    assert.ok(rows.length, name + " must contain a synthetic row");
    values.push([name, rows.length, sha(rows.map((r) => r.row).join("\n"))]);
  }
  return values;
}
async function countPrefs(db: Sql, owner: string) {
  return Number((await db.query<{ n: string | number }>(
    "SELECT count(*) AS n FROM account_preferences WHERE owner_id=$1", [owner],
  )).rows[0].n);
}
async function countReceipts(db: Sql, owner: string) {
  return Number((await db.query<{ n: string | number }>(
    "SELECT count(*) AS n FROM receipts WHERE owner_id=$1", [owner],
  )).rows[0].n);
}

for (const mode of ["embedded", "postgres"]) {
  if (mode === "postgres" && !process.env.LIFE_PG_PASSWORD) continue;
  test("Preferences " + mode + ": populated true 009 -> 011 preserves all 22 tables", async (t) => {
    const f = await fresh(mode);
    const db = f.open();
    t.after(async () => { await db.close(); await f.remove(); });
    await seed009(db);
    assert.deepEqual(await tables(db), [...oldTables]);
    const before = await fingerprint(db, oldTables);
    await assert.rejects(migrate(db, true), /migrate:pg/);
    assert.deepEqual(await tables(db), [...oldTables]);
    await migrate(db);
    await migrate(db);
    await migrate(db, true);
    assert.deepEqual(await tables(db), ["account_preferences", "finance_accounts", "finance_events", "finance_postings", ...oldTables].sort());
    assert.deepEqual(await fingerprint(db, oldTables, true), before);
    assert.equal(await countPrefs(db, A), 0);
    assert.equal(await countPrefs(db, B), 0);
    for (const table of ["finance_accounts","finance_events","finance_postings"]) assert.equal((await db.query("SELECT * FROM "+table)).rows.length,0);
    const svc = new AccountPreferencesService(db, devPreferenceModules);
    const read = await svc.read(A);
    assert.notEqual(read, 403);
    if (read === 403) throw Error();
    assert.deepEqual(read.preferences, defaultAccountPreferences());
    assert.deepEqual(read.navigation.visible_modules, ["tasks", "journal"]);
    assert.equal(await countPrefs(db, A), 0);
    const history = (await db.query<{ name: string }>("SELECT name FROM schema_migrations ORDER BY name")).rows;
    assert.deepEqual(history.map((r) => r.name), Array.from({ length: 11 }, (_, i) => String(i + 1).padStart(3, "0") + ".sql"));
  });

  test("Preferences " + mode + ": owner scope, lazy defaults, exact receipt and concurrent versions", async (t) => {
    const f = await fresh(mode);
    let db = f.open();
    let peer: Database | undefined;
    t.after(async () => { await peer?.close(); await db.close(); await f.remove(); });
    await seed009(db);
    await migrate(db);
    if (mode === "postgres") peer = f.open();
    const available: PreferenceModule[] = [...devPreferenceModules];
    let svc = new AccountPreferencesService(db, available);
    const concurrent = new AccountPreferencesService(peer ?? db, devPreferenceModules);
    available.push("finance"); // Mutating caller's array must not make it available.
    const empty = await svc.read(A);
    if (empty === 403) throw Error();
    assert.deepEqual(empty.available_modules, ["tasks","journal"]);
    assert.equal(empty.navigation.modules.finance, "unavailable");
    assert.equal(await countPrefs(db, A), 0);
    assert.equal(await countReceipts(db, A), 1);
    // Unauthorized and invalid/stale/unavailable calls never materialize defaults.
    const unknown = randomUUID(), inactive = randomUUID();
    await db.query("INSERT INTO users(id,login,password_hash,active) VALUES($1,'preferences_fixture_inactive','synthetic',false)", [inactive]);
    assert.equal(await svc.read("bad"), 403);
    assert.equal(await svc.read(unknown), 403);
    assert.equal(await svc.read(inactive), 403);
    assert.equal(await svc.patch(inactive, patch({module_visibility:{tasks:false}})), 403);
    assert.equal(await svc.patch(A, {...patch({module_visibility:{tasks:false}}), owner_id:B}), 400);
    assert.deepEqual(await svc.patch(A, patch({module_visibility:{tasks:false}},2)), {status:"stale",preferences:defaultAccountPreferences()});
    assert.deepEqual(await svc.patch(A, patch({module_visibility:{finance:false}})), {status:"unavailable_module"});
    assert.equal(await countPrefs(db, A), 0);
    assert.equal(await countReceipts(db, A), 1);
    // Global owner/key receipt namespace: an earlier domain receipt is not a prefs receipt.
    assert.equal(await svc.patch(A, patch({module_visibility:{tasks:false}},1,priorKey)), 409);
    assert.equal(await countPrefs(db,A),0);
    const noOp = patch({module_visibility:{tasks:true}});
    assert.deepEqual(await svc.patch(A,noOp), {status:"unchanged",preferences:defaultAccountPreferences()});
    assert.equal(await countPrefs(db,A),1);
    assert.equal(await countReceipts(db,A),2);
    const c = patch({module_visibility:{tasks:false,journal:false}});
    const [a1,a2] = await Promise.all([svc.patch(A,c), concurrent.patch(A,{...c,changes:{module_visibility:{journal:false,tasks:false}}})]);
    assert.deepEqual(a1,a2);
    assert.deepEqual(a1,{status:"changed",preferences:{...defaultAccountPreferences(),version:2,hidden_modules:["tasks","journal"]}});
    assert.equal(await countReceipts(db,A),3);
    assert.equal(await svc.patch(A,{...c,changes:{module_visibility:{tasks:true}}}),409);
    const next1=patch({module_visibility:{tasks:true}},2),
      next2=patch({module_visibility:{journal:true}},2);
    const racing=await Promise.all([svc.patch(A,next1),concurrent.patch(A,next2)]);
    const tagged=racing.map((r)=>typeof r==="number"?r:r.status).sort();
    assert.deepEqual(tagged,["changed","stale"]);
    assert.equal(await countReceipts(db,A),4);
    // Exact replay of historical result even after current version changes.
    assert.deepEqual(await svc.patch(A,c),a1);
    assert.deepEqual(await svc.patch(A,noOp),{status:"unchanged",preferences:defaultAccountPreferences()});
    const b0=await svc.read(B);
    if(b0===403) throw Error();
    assert.deepEqual(b0.preferences,defaultAccountPreferences());
    assert.equal(await countPrefs(db,B),0);
    // Same request key belongs to a different owner; result is independently scoped.
    assert.deepEqual(await svc.patch(B,c),a1);
    assert.equal(await countPrefs(db,B),1);
    assert.equal(await countReceipts(db,B),2);
    const latest=await svc.read(A);
    if(latest===403) throw Error();
    assert.equal(latest.preferences.version,3);
    assert.equal(latest.preferences.hidden_modules.length,1);
    await peer?.close(); peer=undefined;
    await db.close(); db=f.open();
    svc=new AccountPreferencesService(db,devPreferenceModules);
    const after=await svc.read(A);
    if(after===403) throw Error();
    assert.deepEqual(after,latest);
    assert.deepEqual(await svc.patch(A,c),a1);
  });

  test("Preferences " + mode + ": visibility/search, domain preservation, DB constraints and atomic rollback", async (t) => {
    const f=await fresh(mode), db=f.open();
    t.after(async()=>{ await db.close(); await f.remove(); });
    await seed009(db); await migrate(db);
    const before=await fingerprint(db,domainTables);
    const scoped=new AccountPreferencesService(db,["tasks","journal","habits"]);
    const query=(section:string)=>({section,query:"Synthetic"});
    const taskBefore=await scoped.search(A,query("tasks")),
      journalBefore=await scoped.search(A,query("journal")),
      inboxBefore=await scoped.search(A,query("inbox"));
    for (const result of [taskBefore,journalBefore,inboxBefore]) {
      if(typeof result==="number") throw Error();
      assert.equal(result.page.items.length,1);
      assert.equal(result.preferences_version,1);
      assert.ok(JSON.stringify(result.page).includes("preferences_fixture_a"));
      assert.ok(!JSON.stringify(result.page).includes("preferences_fixture_b"));
    }
    const hide=await scoped.patch(A,patch({module_visibility:{tasks:false,journal:false,habits:false}}));
    if(typeof hide==="number"||hide.status!=="changed") throw Error();
    assert.deepEqual(hide.preferences.hidden_modules,["tasks","habits","journal"]);
    const nav=await scoped.read(A);
    if(nav===403) throw Error();
    assert.deepEqual(nav.navigation.visible_groups,[]);
    assert.deepEqual(nav.navigation.mobile_quick_groups,[]);
    for (const section of ["tasks","journal"]) {
      assert.deepEqual(await scoped.search(A,query(section)),{
        preferences_version:2,page:{items:[],more:false},
      });
      const b=await scoped.search(B,query(section));
      if(typeof b==="number") throw Error();
      assert.equal(b.page.items.length,1);
      assert.ok(JSON.stringify(b.page).includes("preferences_fixture_b"));
    }
    // A hidden projection must short-circuit before the actual source query,
    // not retrieve hidden records and merely discard them at the end.
    const hiddenSearchDb:Database={
      exec:(sql)=>db.exec(sql),
      query:(sql,params)=>db.query(sql,params),
      close:()=>db.close(),
      transaction:(work)=>db.transaction((tx)=>work({
        exec:(sql)=>tx.exec(sql),
        query:(sql,params)=>{
          if(sql.includes("WITH source AS")) throw Error("Hidden domain queried");
          return tx.query(sql,params);
        },
      })),
    };
    const hiddenSearch=new AccountPreferencesService(hiddenSearchDb,["tasks","journal","habits"]);
    for(const section of ["tasks","journal"])
      assert.deepEqual(await hiddenSearch.search(A,query(section)),{
        preferences_version:2,page:{items:[],more:false},
      });
    const inboxAfter=await scoped.search(A,query("inbox"));
    if(typeof inboxAfter==="number"||typeof inboxBefore==="number") throw Error();
    assert.deepEqual(inboxAfter.page,inboxBefore.page);
    assert.equal(inboxAfter.preferences_version,2);
    // Hidden preference survives downgrade; unavailable module cannot be enabled
    // by a patch; trusted capability may be restored with no data mutation.
    const downgraded=new AccountPreferencesService(db,devPreferenceModules);
    const unavailable=await downgraded.read(A);
    if(unavailable===403) throw Error();
    assert.equal(unavailable.navigation.modules.habits,"unavailable");
    assert.deepEqual(await downgraded.patch(A,patch({module_visibility:{habits:true}},2)),{status:"unavailable_module"});
    assert.deepEqual((await scoped.read(A) as typeof nav).preferences,nav.preferences);
    const show=await scoped.patch(A,patch({module_visibility:{tasks:true,journal:true,habits:true},group_order:[...preferenceGroups].reverse()},2));
    if(typeof show==="number"||show.status!=="changed") throw Error();
    const visible=await scoped.read(A);
    if(visible===403) throw Error();
    assert.deepEqual(visible.navigation.mobile_quick_groups,["personal","planning"]);
    assert.deepEqual(visible.preferences.hidden_modules,[]);
    const journalAfter=await scoped.search(A,query("journal"));
    if(typeof journalAfter==="number"||typeof journalBefore==="number") throw Error();
    assert.deepEqual(journalAfter.page,journalBefore.page);
    assert.deepEqual(await fingerprint(db,domainTables),before);
    // Direct DB constraint negatives: unknown, duplicate, noncanonical hidden
    // values, NULL, noncanonical dimensions, invalid group permutation/version.
    for(const bad of [
      "hidden_modules=ARRAY['unknown']",
      "hidden_modules=ARRAY['tasks','tasks']",
      "hidden_modules=ARRAY['journal','tasks']",
      "hidden_modules=ARRAY['tasks',NULL]::text[]",
      "hidden_modules='[0:0]={tasks}'::text[]",
      "group_order=ARRAY['planning','finance','health','personal','personal']",
      "group_order=ARRAY['planning','finance','health','development',NULL]::text[]",
      "group_order=ARRAY['planning','finance','health','development','unknown']",
      "group_order='[0:4]={planning,finance,health,development,personal}'::text[]",
      "schema_version=2", "version=0",
    ]) await assert.rejects(db.query("UPDATE account_preferences SET "+bad+" WHERE owner_id=$1",[A]));
    await assert.rejects(db.query("INSERT INTO account_preferences(owner_id) VALUES($1)",[randomUUID()]));
    // Every fixed contract key is admitted in canonical order by 010, and all
    // five groups accept an arbitrary exact permutation. Roll back this direct
    // constraint probe so it cannot change the service's state.
    await assert.rejects(db.transaction(async(tx)=>{
      const allowed=await tx.query("UPDATE account_preferences SET hidden_modules=$2::text[],group_order=$3::text[] WHERE owner_id=$1 RETURNING owner_id",
        [A,[...preferenceModules],[...preferenceGroups].reverse()]);
      assert.equal(allowed.rows.length,1);
      throw Error("synthetic constraint probe rollback");
    }),/synthetic constraint probe rollback/);
    assert.deepEqual(await scoped.read(A),visible);
    // Independent fault injection: throw within the exact transaction after
    // the row write, before the receipt insertion. Both must roll back.
    const failedDb:Database={
      exec:(sql)=>db.exec(sql),
      query:(sql,params)=>db.query(sql,params),
      close:()=>db.close(),
      transaction:(work)=>db.transaction((tx)=>work({
        exec:(sql)=>tx.exec(sql),
        query:(sql,params)=>{
          if(sql.startsWith("INSERT INTO receipts(")) throw Error("synthetic receipt failure");
          return tx.query(sql,params);
        },
      })),
    };
    const fault=new AccountPreferencesService(failedDb,devPreferenceModules);
    const beforeCount=await countReceipts(db,B);
    await assert.rejects(fault.patch(B,patch({module_visibility:{tasks:false}})),/synthetic receipt failure/);
    assert.equal(await countPrefs(db,B),0);
    assert.equal(await countReceipts(db,B),beforeCount);
    const aReceipts=await countReceipts(db,A);
    await assert.rejects(fault.patch(A,patch({module_visibility:{tasks:false}},3)),/synthetic receipt failure/);
    assert.deepEqual(await scoped.read(A),visible);
    assert.equal(await countReceipts(db,A),aReceipts);
    assert.deepEqual(await fingerprint(db,domainTables),before);
    // Guard is service-level; exact production setting cannot reach DB operations.
    const previous=process.env.NODE_ENV;
    try {
      process.env.NODE_ENV="production";
      assert.equal(await scoped.read(A),403);
      assert.equal(await scoped.patch(A,patch({module_visibility:{tasks:false}},3)),403);
      assert.equal(await scoped.search(A,query("tasks")),403);
    } finally { if(previous===undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV=previous; }
    assert.deepEqual(await scoped.read(A),visible);
    assert.equal(preferenceModules.length,19);
  });
}
