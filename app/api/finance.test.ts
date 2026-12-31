import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID as key } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { embedded, postgres, type Database, type Sql } from "./database";
import { migrate } from "./migrations";
import { FinanceService } from "./finance-service";
import { TaskService } from "./task-service";
import { JournalService } from "./journal";
import { AccountPreferencesService, devPreferenceModules } from "./account-preferences-service";
import {
  applyFinanceCommand, emptyFinanceLedger, financeBalances, financeSummary,
  financeCommandCanonicalBytes, type FinanceCommand, type FinanceLedger, type LedgerError,
} from "../contracts/finance-ledger";

const A="00000000-0000-4000-8000-0000000000a1",B="00000000-0000-4000-8000-0000000000b2";
const day="2026-01-20", start="2026-01-01";
const sha=(s:string)=>createHash("sha256").update(s).digest("hex");
const oldTables=["account_preferences","auth_audit","auth_limits","auth_tokens","completions","habit_day_states",
  "habit_revisions","habits","inbox_items","journal_entries","journal_moods","journal_proposals","mcp_audit",
  "mcp_grants","mcp_proposals","receipts","schema_migrations","sessions","task_occurrence_states","task_series",
  "task_series_revisions","tasks","users"] as const;
const newTables=["finance_accounts","finance_events","finance_postings"] as const;
async function fresh(mode:string){
  if(mode==="postgres"){
    const schema="test_"+key().replaceAll("-","");
    const admin=postgres();try{await admin.query("CREATE SCHEMA "+schema);}finally{await admin.close();}
    const open=()=>postgres(schema);
    return {open,async remove(){const db=open();try{await db.query("DROP SCHEMA "+schema+" CASCADE");}finally{await db.close();}}};
  }
  const folder=await mkdtemp(join(tmpdir(),"life-finance-fixture-"));
  return {open:()=>embedded(join(folder,"data")),remove:()=>rm(folder,{recursive:true,force:true})};
}
async function seedOld(db:Database){
  await db.exec("CREATE TABLE schema_migrations(name text PRIMARY KEY,digest text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())");
  for(let i=1;i<=10;i++){
    const name=String(i).padStart(3,"0")+".sql";
    const sql=(await readFile(new URL(name,import.meta.url),"utf8")).replaceAll("\r\n","\n");
    await db.transaction(async tx=>{await tx.exec(sql);await tx.query("INSERT INTO schema_migrations(name,digest) VALUES($1,$2)",[name,sha(sql)]);});
    if(i===9)await db.exec(await readFile(new URL("./test-fixtures/preferences-old009.sql",import.meta.url),"utf8"));
  }
  // Existing app-only fixture populates every earlier table; also populate
  // both settings rows with distinct strict values before true 010 -> 011.
  await db.query("INSERT INTO account_preferences(owner_id,version,hidden_modules) VALUES($1,2,ARRAY['journal']),($2,3,ARRAY['tasks'])",[A,B]);
}
async function tables(tx:Sql){
  return (await tx.query<{tablename:string}>(`SELECT tablename FROM pg_tables WHERE schemaname=current_schema() ORDER BY tablename COLLATE "C"`)).rows.map(r=>r.tablename);
}
async function fingerprint(tx:Sql,after=false){
  return Promise.all(oldTables.map(async name=>{
    const filter=after&&name==="schema_migrations"?"WHERE name<>'011.sql'":"";
    const rows=(await tx.query<{row:string}>(`SELECT to_jsonb(t)::text AS row FROM ${name} t ${filter} ORDER BY to_jsonb(t)::text COLLATE "C"`)).rows;
    assert.ok(rows.length,name+" must be populated");
    return [name,rows.length,sha(rows.map(r=>r.row).join("\n"))];
  }));
}
async function counts(tx:Sql,owner=A){
  const values=await Promise.all([...newTables,"receipts" as const].map(async name=>
    Number((await tx.query<{n:string|number}>(`SELECT count(*) AS n FROM ${name} WHERE owner_id=$1`,[owner])).rows[0].n)));
  return values;
}
async function users(db:Database){
  await db.query("INSERT INTO users(id,login,password_hash) VALUES($1,'finance_fixture_a','synthetic-not-login'),($2,'finance_fixture_b','synthetic-not-login')",[A,B]);
}
type Body=FinanceCommand extends infer T?T extends FinanceCommand?Omit<T,"key"|"version">:never:never;
class Oracle {
  ledger:FinanceLedger=emptyFinanceLedger(A);
  today=day;
  readonly service:FinanceService;
  constructor(db:Database){this.service=new FinanceService(db,()=>({today:this.today,recorded_at:this.today+"T12:00:00.000Z"}));}
  command(body:Body,version=this.ledger.version,k=key()){return {...body,key:k,version};}
  async apply(body:Body,expected:"accepted"|LedgerError="accepted"){
    const command=this.command(body),before=this.ledger;
    const result=await this.service.write(A,command);
    assert.equal(result.status,expected);
    const pure=applyFinanceCommand(before,{owner:A,today:this.today,recorded_at:this.today+"T12:00:00.000Z",
      source:"web",event_id:result.status==="accepted"?result.event.id:key()},command);
    assert.equal(pure.status,result.status);
    if(result.status==="accepted"){
      if(pure.status!=="accepted")assert.fail();
      assert.deepEqual(result.event,pure.event);
      this.ledger=pure.ledger;
    }else assert.equal(pure.ledger,before);
    return result;
  }
  async open(name:string,currency:"RUB"|"JPY"|"USD"="RUB",opening_minor="0",date=start){
    const r=await this.apply({action:"open_account",name,currency,opening_minor,day:date});
    if(r.status!=="accepted")assert.fail(r.status);
    return r.event.id;
  }
  async accepted(body:Body){const r=await this.apply(body);if(r.status!=="accepted")assert.fail(r.status);return r.event;}
  async check(through=day){
    const a=await this.service.accounts(A,{through,limit:100});
    if(a.status!=="ok")assert.fail(a.status);
    assert.equal(a.version,this.ledger.version);
    const sort=<T extends {id:string}>(rows:T[])=>rows.sort((x,y)=>x.id<y.id?-1:x.id>y.id?1:0);
    assert.deepEqual(sort([...a.accounts]),sort(financeBalances(this.ledger,A,through)));
    const s=await this.service.summary(A,{from:start,through});
    if(s.status!=="ok")assert.fail(s.status);
    assert.deepEqual(s.summary,financeSummary(this.ledger,A,start,through));
  }
}
const income=(account_id:string,amount_minor:string,d=start)=>({action:"income",account_id,amount_minor,day:d} as const);
const expense=(account_id:string,amount_minor:string,d=start)=>({action:"expense",account_id,amount_minor,day:d} as const);
const transfer=(from_account_id:string,to_account_id:string,from_minor:string,to_minor=from_minor,d=start,fee_minor?:string)=>({
  action:"transfer",from_account_id,to_account_id,from_minor,to_minor,day:d,...(fee_minor===undefined?{}:{fee_minor})} as const);
const refund=(expense_id:string,account_id:string,amount_minor:string,d=start)=>({action:"refund",expense_id,account_id,amount_minor,day:d} as const);
const reverse=(operation_id:string,d=start)=>({action:"reverse",operation_id,day:d,reason:"Synthetic reversal"} as const);
const clock=()=>({today:day,recorded_at:day+"T12:00:00.000Z"});
function command(body:Body,version:number,k=key()){return {...body,version,key:k};}
function accepted(r:Awaited<ReturnType<FinanceService["write"]>>){
  if(r.status!=="accepted")assert.fail(r.status);
  return r.event;
}
for(const mode of ["embedded","postgres"]){
  if(mode==="postgres"&&!process.env.LIFE_PG_PASSWORD)continue;
  test("Finance "+mode+": true populated 010 -> 011 preserves all 23 old tables",async t=>{
    const f=await fresh(mode),db=f.open();
    t.after(async()=>{await db.close();await f.remove();});
    await seedOld(db);
    assert.deepEqual(await tables(db),[...oldTables]);
    const before=await fingerprint(db);
    await assert.rejects(migrate(db,true),/migrate/);
    assert.deepEqual(await tables(db),[...oldTables]);
    await migrate(db);await migrate(db);await migrate(db,true);
    assert.deepEqual(await tables(db),[...oldTables,...newTables].sort());
    assert.deepEqual(await fingerprint(db,true),before);
    for(const n of newTables)assert.equal((await db.query("SELECT * FROM "+n)).rows.length,0);
    const history=(await db.query<{name:string;digest:string}>("SELECT name,digest FROM schema_migrations ORDER BY name")).rows;
    assert.deepEqual(history.map(r=>r.name),Array.from({length:11},(_,i)=>String(i+1).padStart(3,"0")+".sql"));
    for(const row of history)assert.equal(row.digest,sha((await readFile(new URL(row.name,import.meta.url),"utf8")).replaceAll("\r\n","\n")));
    const service=new FinanceService(db,clock);
    assert.deepEqual(await service.accounts(A),{status:"ok",version:0,accounts:[],more:false});
    assert.deepEqual(await service.events(B),{status:"ok",version:0,events:[],more:false});
    assert.deepEqual(await service.summary(A,{from:start,through:day}),{status:"ok",version:0,summary:[]});
    assert.deepEqual(await counts(db),[0,0,0,1]); // old receipt retained
  });

  test("Finance "+mode+": exact pure oracle, FX/fee, historical refund caps, archive and bounded reports",async t=>{
    const f=await fresh(mode),db=f.open();
    t.after(async()=>{await db.close();await f.remove();});
    await migrate(db);await users(db);
    const o=new Oracle(db),a=await o.open("RUB A","RUB","9007199254740993"),b=await o.open("RUB B"),c=await o.open("JPY C","JPY");
    await o.apply(transfer(a,a,"1"),"same_account");
    await o.apply(transfer(a,b,"1","2"),"currency_mismatch");
    await o.apply(transfer(a,c,"20","1","2026-01-02","2"));
    const e=await o.accepted(expense(a,"100","2026-01-03"));
    await o.apply(refund(e.id,c,"10","2026-01-03"),"currency_mismatch");
    await o.apply(refund(e.id,b,"10","2026-01-02"),"invalid_day");
    const r=await o.accepted(refund(e.id,b,"80","2026-01-04"));
    await o.apply(reverse(e.id,"2026-01-04"),"has_refunds");
    await o.apply(reverse(r.id,"2026-01-10"));
    await o.apply(refund(e.id,b,"21","2026-01-05"),"refund_exceeds");
    const r2=await o.accepted(refund(e.id,b,"20","2026-01-05"));
    await o.apply(reverse(r2.id,"2026-01-11"));
    await o.apply(reverse(e.id,"2026-01-10"),"invalid_day");
    await o.apply(reverse(e.id,"2026-01-11"));
    await o.apply(refund(e.id,a,"1","2026-01-12"),"already_reversed");
    await o.apply({action:"adjust_balance",account_id:a,day:"2026-01-12",delta_minor:"-1",reason:"Synthetic correction"});
    const t2=await o.accepted(transfer(a,b,"100","100","2026-01-12"));
    await o.apply({action:"archive_account",account_id:b},"nonzero_balance");
    await o.apply(reverse(t2.id,"2026-01-12"));
    o.today="2026-01-13";
    await o.apply({action:"archive_account",account_id:b});
    await o.apply(income(b,"1","2026-01-13"),"account_archived");
    o.today="2026-01-14";await o.apply({action:"rename_account",account_id:b,name:"Synthetic archived"});
    o.today="2026-01-15";await o.apply({action:"reopen_account",account_id:b});
    await o.apply(income(b,"1","2026-01-14"),"invalid_day");
    await o.apply(income(b,"1","2026-01-16"),"invalid_day");
    await o.apply(income(b,"1","2026-01-15"));
    const big=await o.accepted(income(a,"9223372036854775807","2026-01-15"));
    await o.apply(reverse(big.id,"2026-01-15"));
    for(const d of [start,"2026-01-05","2026-01-10","2026-01-13","2026-01-14","2026-01-15",day])await o.check(d);
    const foreign=accepted(await o.service.write(B,command({action:"open_account",name:"Synthetic foreign",currency:"RUB",day:start,opening_minor:"9"},0)));
    const foreignExpense=accepted(await o.service.write(B,command(expense(foreign.id,"1"),1)));
    await o.apply(transfer(a,foreign.id,"1"),"not_found");
    await o.apply(refund(foreignExpense.id,a,"1"),"not_found");
    await o.apply(reverse(foreignExpense.id),"not_found");
    const bPage=await o.service.accounts(B);
    assert.equal(bPage.status,"ok");if(bPage.status==="ok")assert.deepEqual(bPage.accounts.map(x=>x.id),[foreign.id]);
    // Page deterministically through every event and account without duplicate
    // IDs, with a deliberately small page size and exact pure event payloads.
    const all=[];let after=0;
    for(;;){const p=await o.service.events(A,{after_version:after,limit:3});
      if(p.status!=="ok")assert.fail(p.status);all.push(...p.events);
      if(!p.more)break;after=p.next!;
    }
    assert.deepEqual(all,[...o.ledger.events]);
    const ids:string[]=[];let afterId:string|undefined;
    for(;;){const p=await o.service.accounts(A,{limit:1,...(afterId?{after_id:afterId}:{})});
      if(p.status!=="ok")assert.fail(p.status);ids.push(...p.accounts.map(x=>x.id));
      if(!p.more)break;afterId=p.next;
    }
    assert.deepEqual(ids,[a,b,c].sort());
    for(const input of [{limit:0},{limit:101},{limit:1.5},{owner_id:B},{after_id:"bad"},
      JSON.parse('{"limit":1,"__proto__":false}')])assert.deepEqual(await o.service.accounts(A,input),{status:"invalid_input"});
    assert.deepEqual(await o.service.events(A,{after_version:-1}),{status:"invalid_input"});
    assert.equal((await o.service.summary(A,{from:"2026-01-01",through:"2027-01-01"})).status,"ok");
    assert.deepEqual(await o.service.summary(A,{from:"2026-01-01",through:"2027-01-02"}),{status:"invalid_input"});
    assert.deepEqual(await o.service.summary(A,{from:"2024-01-01",through:"2024-12-31"}),{status:"ok",version:o.ledger.version,summary:[]});
    assert.deepEqual(await o.service.summary(A,{from:"2024-01-01",through:"2025-01-01"}),{status:"invalid_input"});
    assert.deepEqual(await o.service.summary(A,{from:day,through:start}),{status:"invalid_input"});
    assert.deepEqual(await o.service.accounts(key()),{status:"forbidden"});
    const inactive=key();
    await db.query("INSERT INTO users(id,login,password_hash,active) VALUES($1,'finance_fixture_inactive','synthetic',false)",[inactive]);
    assert.deepEqual(await o.service.accounts(inactive),{status:"forbidden"});
    assert.deepEqual(await o.service.events(inactive),{status:"forbidden"});
    assert.deepEqual(await o.service.summary(inactive,{from:start,through:day}),{status:"forbidden"});
    assert.deepEqual(await o.service.write(inactive,command({action:"open_account",name:"Synthetic inactive",currency:"RUB",day:start,opening_minor:"0"},0)),{status:"forbidden"});
    assert.deepEqual(await counts(db,inactive),[0,0,0,0]);
    const priorCounts=await counts(db);
    assert.deepEqual(await o.service.write(A,{...command(income(a,"1"),o.ledger.version),owner_id:B}),{status:"invalid_input"});
    assert.deepEqual(await counts(db),priorCounts);
    // An actual synthetic lifetime of mixed independent transitions is
    // compared to the exact pure reference at every step.
    let rng=0x5badb002;
    const next=(n:number)=>{rng=(Math.imul(rng,1664525)+1013904223)>>>0;return(rng>>>7)%n;};
    const reversible:string[]=[];
    for(let i=0;i<36;i++){
      const target=[a,b,c][next(3)],other=[a,b,c].filter(x=>x!==target)[next(2)];
      const amount=String(next(500)+1),action=next(4);
      if(action===0)reversible.push((await o.accepted(income(target,amount,o.today))).id);
      else if(action===1)reversible.push((await o.accepted(expense(target,amount,o.today))).id);
      else if(action===2)reversible.push((await o.accepted(transfer(target,other,amount,
        target!==c&&other!==c?amount:String(next(99)+1),o.today,"1"))).id);
      else if(reversible.length)await o.apply(reverse(reversible.splice(next(reversible.length),1)[0],o.today));
      else await o.apply({action:"adjust_balance",account_id:target,day:o.today,delta_minor:amount,reason:"Synthetic"});
      await o.check();
    }
  });

  test("Finance "+mode+": concurrent owner revision, replay, global receipt namespace and rollback",async t=>{
    const f=await fresh(mode);let db=f.open();let peer:Database|undefined;
    t.after(async()=>{await peer?.close();await db.close();await f.remove();});
    await migrate(db);await users(db);
    if(mode==="postgres")peer=f.open();
    let service=new FinanceService(db,clock),other=new FinanceService(peer??db,clock);
    const original=command({action:"open_account",name:"Synthetic",currency:"RUB",day:start,opening_minor:"1000"},0);
    const pair=await Promise.all([service.write(A,original),other.write(A,original)]);
    assert.deepEqual(pair.map(x=>x.status).sort(),["accepted","replay"]);
    const first=pair.find(x=>x.status==="accepted")!;
    if(first.status!=="accepted")assert.fail();const account=first.event.id;
    const repeated=pair.find(x=>x.status==="replay");
    if(repeated?.status!=="replay")assert.fail();
    assert.deepEqual(repeated.event,first.event);
    assert.deepEqual(await counts(db),[1,1,1,1]);
    const racing=await Promise.all([service.write(A,command(income(account,"1"),1)),other.write(A,command(income(account,"2"),1))]);
    assert.deepEqual(racing.map(x=>x.status).sort(),["accepted","stale"]);
    const e=accepted(await service.write(A,command(expense(account,"100"),2)));
    const rs=[command(refund(e.id,account,"60"),3),command(refund(e.id,account,"60"),3)];
    const refunds=await Promise.all([service.write(A,rs[0]),other.write(A,rs[1])]);
    assert.deepEqual(refunds.map(x=>x.status).sort(),["accepted","stale"]);
    assert.equal((await service.write(A,command(refund(e.id,account,"60"),4))).status,"refund_exceeds");
    const receipt=await service.write(A,original);
    assert.equal(receipt.status,"replay");if(receipt.status==="replay")assert.deepEqual(receipt.event,first.event);
    assert.equal((await service.write(A,{...original,name:"Changed"})).status,"key_conflict");
    const taskKey=key(), task=new TaskService(db);
    const taskCommand={action:"create",title:"Synthetic task",day:start,show_on_calendar:false} as const;
    assert.notEqual(await task.write(A,taskKey,taskCommand),409);
    assert.equal((await service.write(A,command(income(account,"1"),4,taskKey))).status,"key_conflict");
    assert.equal(await task.write(A,original.key,taskCommand),409);
    const prefs=new AccountPreferencesService(db,devPreferenceModules);
    assert.equal(await prefs.patch(A,{action:"patch",key:original.key,version:1,changes:{module_visibility:{tasks:false}}}),409);
    const journal=new JournalService(peer??db),k=key();
    const jr=await journal.run(A,{action:"create",key:k,day:start,text:"Synthetic journal"});
    assert.notEqual(jr,409);
    assert.equal((await service.write(A,command(income(account,"1"),4,k))).status,"key_conflict");
    assert.equal(await journal.run(A,{action:"create",key:original.key,day:start,text:"Synthetic conflict"}),409);
    // Actual legacy-vs-finance collision. Native mode has two independent
    // clients and different lock namespaces. Exactly one claim persists.
    const common=key(),before=await counts(db);
    const jc=(await db.query<{n:string|number}>("SELECT count(*) AS n FROM journal_entries WHERE owner_id=$1",[A])).rows[0].n;
    const attempt=await Promise.allSettled([
      service.write(A,command(income(account,"7"),4,common)),
      journal.run(A,{action:"create",key:common,day:start,text:"Synthetic concurrent journal"}),
    ]);
    const financeWon=attempt[0].status==="fulfilled"&&attempt[0].value.status==="accepted";
    const journalWon=attempt[1].status==="fulfilled"&&typeof attempt[1].value!=="number";
    assert.equal(Number(financeWon)+Number(journalWon),1);
    if(!financeWon)assert.ok(attempt[0].status==="fulfilled"&&attempt[0].value.status==="key_conflict");
    if(!journalWon){
      if(attempt[1].status==="fulfilled")assert.equal(attempt[1].value,409);
      else assert.equal((attempt[1].reason as {code?:string}).code,"23505");
    }
    const after=await counts(db);
    assert.deepEqual(after,[before[0],before[1]+Number(financeWon),before[2]+Number(financeWon),before[3]+1]);
    assert.equal(Number((await db.query<{n:string|number}>("SELECT count(*) AS n FROM journal_entries WHERE owner_id=$1",[A])).rows[0].n),Number(jc)+Number(journalWon));
    const version=4+Number(financeWon);
    // Fault injected only AFTER event and every posting were inserted.
    let sawLegs=false;
    const faulty:Database={...db,transaction:work=>db.transaction(tx=>work({...tx,
      async query<T extends object=Record<string,unknown>>(sql:string,params?:unknown[]){
        if(sql.startsWith("INSERT INTO receipts")){
          sawLegs=Number((await tx.query<{n:string|number}>("SELECT count(*) AS n FROM finance_postings WHERE owner_id=$1",[A])).rows[0].n)===after[2]+1;
          throw Error("synthetic receipt failure");
        }
        return tx.query<T>(sql,params);
      }}))};
    const retry=command({action:"open_account",name:"Synthetic rollback",currency:"USD",day:start,opening_minor:"0"},version);
    await assert.rejects(new FinanceService(faulty,clock).write(A,retry),/synthetic receipt failure/);
    assert.ok(sawLegs);assert.deepEqual(await counts(db),after);
    const opened=accepted(await service.write(A,retry));
    const transferCommand=command(transfer(account,opened.id,"5","1",start,"1"),version+1);
    const beforeTransfer=await counts(db);
    // Fail after inserting all three legs, before receipt/commit.
    let completeLegs=false;
    const faultyTransfer:Database={...db,transaction:work=>db.transaction(tx=>work({...tx,
      async query<T extends object=Record<string,unknown>>(sql:string,params?:unknown[]){
        if(sql.startsWith("INSERT INTO receipts")){
          completeLegs=Number((await tx.query<{n:string|number}>("SELECT count(*) AS n FROM finance_postings WHERE owner_id=$1",[A])).rows[0].n)===beforeTransfer[2]+3;
          throw Error("synthetic transfer rollback");
        }
        return tx.query<T>(sql,params);
      }}))};
    await assert.rejects(new FinanceService(faultyTransfer,clock).write(A,transferCommand),/synthetic transfer rollback/);
    assert.ok(completeLegs);assert.deepEqual(await counts(db),beforeTransfer);
    const done=accepted(await service.write(A,transferCommand));
    assert.equal(done.postings.length,3);
    const prior=await service.events(A,{limit:100});
    await peer?.close();peer=undefined;await db.close();db=f.open();service=new FinanceService(db,clock);
    assert.deepEqual(await service.events(A,{limit:100}),prior);
    const exact=await service.write(A,transferCommand);
    assert.equal(exact.status,"replay");if(exact.status==="replay")assert.deepEqual(exact.event,done);
  });

  test("Finance "+mode+": direct SQL append-only, scoped FK/check, receipt and posting-set/cap defences",async t=>{
    const f=await fresh(mode),db=f.open();
    t.after(async()=>{await db.close();await f.remove();});
    await migrate(db);await users(db);
    const svc=new FinanceService(db,clock);
    const a=accepted(await svc.write(A,command({action:"open_account",name:"A",currency:"RUB",day:start,opening_minor:"100"},0)));
    const b=accepted(await svc.write(A,command({action:"open_account",name:"B",currency:"RUB",day:start,opening_minor:"0"},1)));
    const foreign=accepted(await svc.write(B,command({action:"open_account",name:"Foreign",currency:"RUB",day:start,opening_minor:"0"},0)));
    const e=accepted(await svc.write(A,command(expense(a.id,"50"),2)));
    const r=accepted(await svc.write(A,command(refund(e.id,b.id,"40","2026-01-05"),3)));
    accepted(await svc.write(A,command(reverse(r.id,"2026-01-10"),4)));
    const before=await counts(db);
    for(const sql of [
      "UPDATE finance_events SET amount_minor=1 WHERE owner_id=$1","DELETE FROM finance_events WHERE owner_id=$1",
      "UPDATE finance_postings SET delta_minor=1 WHERE owner_id=$1","DELETE FROM finance_postings WHERE owner_id=$1",
      "UPDATE finance_accounts SET currency='USD' WHERE owner_id=$1","DELETE FROM finance_accounts WHERE owner_id=$1",
    ])await assert.rejects(db.query(sql,[A]),/append-only/);
    await assert.rejects(db.exec("TRUNCATE finance_postings"),/append-only/);
    await assert.rejects(db.query("DELETE FROM users WHERE id=$1",[A]));
    const orphan=key();
    await assert.rejects(db.query("INSERT INTO finance_accounts(owner_id,id,currency,opened_day,initial_name) VALUES($1,$2,'RUB',$3,'Orphan')",[A,orphan,start]));
    await assert.rejects(db.query("INSERT INTO finance_postings(owner_id,event_id,leg,account_id,currency,delta_minor,kind) VALUES($1,$2,2,$3,'RUB',1,'income')",[A,e.id,foreign.id]));
    // DB refund trigger checks a historical prefix, not merely current cap.
    await assert.rejects(db.query(`INSERT INTO finance_events(owner_id,id,version,request_key,day,recorded_at,source,action,account_id,currency,related_id,related_action,amount_minor)
      VALUES($1,$2,6,$3,'2026-01-06','2026-01-20T12:00:00Z','web','refund',$4,'RUB',$5,'expense',11)`,[A,key(),key(),b.id,e.id]),/refund exceeds original/);
    // Same currency unequal principal, same account, wrong currency, unknown owner,
    // oversized signed bigint, negative amount: immediate DB constraints.
    const insertTransfer=`INSERT INTO finance_events(owner_id,id,version,request_key,day,recorded_at,source,action,account_id,currency,counter_account_id,counter_currency,amount_minor,counter_minor)
       VALUES($1,$2,6,$3,$4,'2026-01-20T12:00:00Z','web','transfer',$5,$6,$7,$8,$9,$10)`;
    for(const args of [[A,key(),key(),start,a.id,"RUB",b.id,"RUB","1","2"],
      [A,key(),key(),start,a.id,"RUB",a.id,"RUB","1","1"],
      [A,key(),key(),start,a.id,"USD",b.id,"RUB","1","1"],
      [A,key(),key(),start,a.id,"RUB",foreign.id,"RUB","1","1"],
      [A,key(),key(),start,a.id,"RUB",b.id,"RUB","9223372036854775808","1"],
      [A,key(),key(),start,a.id,"RUB",b.id,"RUB","-1","-1"]])
      await assert.rejects(db.query(insertTransfer,args));
    const addReceipt=async(tx:Sql,id:string,k:string,version:number)=>
      tx.query("INSERT INTO receipts(owner_id,key,payload,result) VALUES($1,$2,$3::jsonb,$4::jsonb)",[A,k,JSON.stringify("0".repeat(64)),JSON.stringify({type:"finance_ledger.v1",event_id:id,version})]);
    // A preinserted identity is not yet a real account. In old broken
    // admission this complete event (receipt and all legs) could appear
    // before its matching opening, then satisfy the deferred FK at COMMIT.
    // Test income, metadata, and the counterparty of a transfer, all scoped.
    for(const action of ["income","rename_account","transfer"] as const){
      await assert.rejects(db.transaction(async tx=>{
        const pending=key(),eventId=key(),k=key();
        await tx.query("INSERT INTO finance_accounts(owner_id,id,currency,opened_day,initial_name) VALUES($1,$2,'RUB',$3,'Pending opening')",[A,pending,start]);
        await addReceipt(tx,eventId,k,6);
        if(action==="income"){
          await tx.query(`INSERT INTO finance_events(owner_id,id,version,request_key,day,recorded_at,source,action,account_id,currency,amount_minor)
             VALUES($1,$2,6,$3,$4,'2026-01-20T12:00:00Z','web','income',$5,'RUB',1)`,[A,eventId,k,start,pending]);
        }else if(action==="rename_account"){
          await tx.query(`INSERT INTO finance_events(owner_id,id,version,request_key,day,recorded_at,source,action,account_id,currency,name)
             VALUES($1,$2,6,$3,$4,'2026-01-20T12:00:00Z','web','rename_account',$5,'RUB','Invalid earlier rename')`,[A,eventId,k,start,pending]);
        }else await tx.query(insertTransfer,[A,eventId,k,start,a.id,"RUB",pending,"RUB","1","1"]);
        await tx.query("INSERT INTO finance_postings SELECT e.owner_id,e.id,p.leg,p.account_id,p.currency,p.delta_minor,p.kind FROM finance_events e CROSS JOIN LATERAL finance_expected_postings(e) p WHERE e.owner_id=$1 AND e.id=$2",[A,eventId]);
        const openingKey=key();await addReceipt(tx,pending,openingKey,7);
        await tx.query(`INSERT INTO finance_events(owner_id,id,version,request_key,day,recorded_at,source,action,account_id,currency,name,amount_minor)
          VALUES($1,$2,7,$3,$4,'2026-01-20T12:00:00Z','web','open_account',$2,'RUB','Pending opening',0)`,[A,pending,openingKey,start]);
        await tx.query("INSERT INTO finance_postings SELECT e.owner_id,e.id,p.leg,p.account_id,p.currency,p.delta_minor,p.kind FROM finance_events e CROSS JOIN LATERAL finance_expected_postings(e) p WHERE e.owner_id=$1 AND e.id=$2",[A,pending]);
      }),action==="rename_account"?/opening unavailable/:/account inactive/);
      assert.deepEqual(await counts(db),before);
    }
    // Physically representable IDs and timestamps must reconstruct exactly,
    // not poison the application command parser or truncate UTC precision.
    for(const [eventId,request,stamp,constraint] of [
      ["00000000-0000-0000-0000-000000000000",key(),"2026-01-20T12:00:00.000Z","finance_events_id_check"],
      [key(),"00000000-0000-4000-0000-000000000001","2026-01-20T12:00:00.000Z","finance_events_request_key_check"],
      [key(),key(),"2026-01-20T12:00:00.000001Z","finance_events_recorded_at_check"],
    ])await assert.rejects(db.transaction(async tx=>{
      await addReceipt(tx,eventId,request,6);
      await tx.query(`INSERT INTO finance_events(owner_id,id,version,request_key,day,recorded_at,source,action,account_id,currency,amount_minor)
         VALUES($1,$2,6,$3,$5,$4,'web','income',$6,'RUB',1)`,[A,eventId,request,stamp,start,a.id]);
      await tx.query("INSERT INTO finance_postings SELECT e.owner_id,e.id,p.leg,p.account_id,p.currency,p.delta_minor,p.kind FROM finance_events e CROSS JOIN LATERAL finance_expected_postings(e) p WHERE e.owner_id=$1 AND e.id=$2",[A,eventId]);
    }), (error:unknown)=>typeof error==="object"&&error!==null&&"code" in error&&error.code==="23514"&&"constraint" in error&&error.constraint===constraint);
    await assert.rejects(db.query("INSERT INTO finance_accounts(owner_id,id,currency,opened_day,initial_name) VALUES($1,'00000000-0000-0000-0000-000000000000','RUB',$2,'Synthetic invalid identity')",[A,start]),
      (error:unknown)=>typeof error==="object"&&error!==null&&"code" in error&&error.code==="23514"&&"constraint" in error&&error.constraint==="finance_accounts_id_check");
    // Correct entry and receipt but only half the transfer: deferred commit
    // must fail and remove both event and half posting.
    await assert.rejects(db.transaction(async tx=>{
      const id=key(),k=key();await tx.query(insertTransfer,[A,id,k,start,a.id,"RUB",b.id,"RUB","1","1"]);
      await tx.query("INSERT INTO finance_postings(owner_id,event_id,leg,account_id,currency,delta_minor,kind) VALUES($1,$2,1,$3,'RUB',-1,'transfer_out')",[A,id,a.id]);
      await addReceipt(tx,id,k,6);
    }),/posting set mismatch/);
    // Extra later posting on a previously valid entry is rejected too.
    await assert.rejects(db.query("INSERT INTO finance_postings(owner_id,event_id,leg,account_id,currency,delta_minor,kind) VALUES($1,$2,2,$3,'RUB',1,'income')",[A,e.id,a.id]),/posting set mismatch/);
    // Attempt to observe an incomplete prior event within a single transaction.
    await assert.rejects(db.transaction(async tx=>{
      const id=key(),k=key();await tx.query(insertTransfer,[A,id,k,start,a.id,"RUB",b.id,"RUB","1","1"]);
      await addReceipt(tx,id,k,6);
      await tx.query(insertTransfer.replace("VALUES($1,$2,6","VALUES($1,$2,7"),[A,key(),key(),start,a.id,"RUB",b.id,"RUB","1","1"]);
    }),/posting set mismatch/);
    // A fully present posting set without its global receipt is not a ledger event.
    await assert.rejects(db.transaction(async tx=>{
      const id=key(),k=key();await tx.query(insertTransfer,[A,id,k,start,a.id,"RUB",b.id,"RUB","1","1"]);
      await tx.query("INSERT INTO finance_postings SELECT e.owner_id,e.id,p.leg,p.account_id,p.currency,p.delta_minor,p.kind FROM finance_events e CROSS JOIN LATERAL finance_expected_postings(e) p WHERE e.owner_id=$1 AND e.id=$2",[A,id]);
    }));
    assert.deepEqual(await counts(db),before);
    assert.equal((await svc.events(A)).status,"ok");
  });
}

test("Finance DEV guard: production refuses every service operation before database access",async()=>{
  const past=process.env.NODE_ENV;
  const forbidden=()=>{throw Error("DB must not be accessed");};
  const svc=new FinanceService({query:forbidden,exec:forbidden,transaction:forbidden,close:forbidden} as Database,clock);
  try{
    process.env.NODE_ENV="production";
    assert.deepEqual(await svc.write(A,command(income(key(),"1"),0)),{status:"forbidden"});
    assert.deepEqual(await svc.accounts(A),{status:"forbidden"});
    assert.deepEqual(await svc.events(A),{status:"forbidden"});
    assert.deepEqual(await svc.summary(A,{from:start,through:day}),{status:"forbidden"});
  }finally{if(past===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=past;}
});

test("Finance embedded: new table/function ACL denies synthetic prior app and issuer roles",async t=>{
  const db=embedded();t.after(()=>db.close());
  await migrate(db);
  // No real production role or operational configuration. Synthetic roles
  // have old-domain grants only; 011 must grant them no new capabilities.
  await db.exec(`CREATE ROLE finance_fixture_app NOLOGIN; CREATE ROLE finance_fixture_issuer NOLOGIN;
    GRANT USAGE ON SCHEMA public TO finance_fixture_app,finance_fixture_issuer;
    GRANT SELECT ON tasks TO finance_fixture_app;
    GRANT SELECT,INSERT ON receipts TO finance_fixture_app;
    GRANT SELECT ON users TO finance_fixture_issuer;`);
  for(const role of ["finance_fixture_app","finance_fixture_issuer"]){
    for(const table of newTables){
      const acl=(await db.query<{allowed:boolean}>(`SELECT bool_or(has_table_privilege($1,$2,priv)) AS allowed
         FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) priv`,[role,table])).rows[0];
      assert.equal(acl.allowed,false);
    }
    for(const fn of ["finance_account_opened(uuid,uuid,int)","finance_account_live(uuid,uuid,date,int)","finance_assert_event(uuid,uuid)","finance_expected_postings(finance_events)"]){
      assert.equal((await db.query<{allowed:boolean}>("SELECT has_function_privilege($1,$2,'EXECUTE') AS allowed",[role,fn])).rows[0].allowed,false);
    }
    await assert.rejects(db.transaction(async tx=>{
      await tx.exec("SET LOCAL ROLE "+role);
      await tx.query("SELECT * FROM finance_events");
    }),/permission denied/);
    await assert.rejects(db.transaction(async tx=>{
      await tx.exec("SET LOCAL ROLE "+role);
      await tx.query("SELECT finance_account_live($1,$2,$3,$4)",[A,key(),day,1]);
    }),/permission denied/);
  }
  // Old granted access remains real; newer 011 objects are not included.
  await db.transaction(async tx=>{
    await tx.exec("SET LOCAL ROLE finance_fixture_app");
    assert.equal((await tx.query("SELECT count(*) FROM tasks")).rows.length,1);
  });
});

test("Finance embedded: inherited optional amount/link/date/page cannot become a real posting or projection",async t=>{
  const db=embedded();t.after(()=>db.close());
  await migrate(db);await users(db);
  const svc=new FinanceService(db,clock);
  const a=accepted(await svc.write(A,command({action:"open_account",name:"A",currency:"RUB",day:start,opening_minor:"100"},0)));
  const b=accepted(await svc.write(A,command({action:"open_account",name:"B",currency:"RUB",day:start,opening_minor:"0"},1)));
  const old=Object.getOwnPropertyDescriptors(Object.prototype);
  const fields={fee_minor:"17",day:"0001-01-01",related_id:key(),counter_account_id:key(),through:"0001-01-01",after_id:key()};
  try{
    for(const [name,value] of Object.entries(fields))Object.defineProperty(Object.prototype,name,{value,writable:true,configurable:true});
    const result=accepted(await svc.write(A,command(transfer(a.id,b.id,"100"),2)));
    assert.equal(result.postings.length,2);
    assert.deepEqual(result.postings.map(p=>p.delta_minor),["-100","100"]);
    const r=accepted(await svc.write(A,command({action:"archive_account",account_id:a.id},3)));
    assert.equal(r.day,day);
    const page=await svc.accounts(A);
    if(page.status!=="ok")assert.fail(page.status);
    assert.equal(page.accounts.length,2);
    assert.equal(page.accounts.find(x=>x.id===a.id)?.balance_minor,"0");
    assert.equal(page.accounts.find(x=>x.id===b.id)?.balance_minor,"100");
  }finally{
    for(const name of Object.keys(fields))if(Object.hasOwn(old,name))Object.defineProperty(Object.prototype,name,old[name]);else Reflect.deleteProperty(Object.prototype,name);
  }
});
