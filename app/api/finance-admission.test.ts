import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID as key } from "node:crypto";
import { embedded, type Database } from "./database";
import { fixture } from "./fixture";
import { migrate } from "./migrations";
import { dropFinanceFixture } from "./finance-test-fixture";
import { FinanceService } from "./finance-service";
import { applyFinanceCommand, emptyFinanceLedger } from "../contracts/finance-ledger";

const today="2026-01-20", recorded_at=today+"T12:00:00.123Z";
async function fixtureFor(native:boolean){
  if(native){
    const f=await fixture();return {db:f.open(),peer:f.open(),remove:()=>f.drop()};
  }
  const db=embedded();await migrate(db);return {db,peer:undefined,remove:async()=>{}};
}
const rowCount=async(db:Database,owner:string,table:"finance_accounts"|"finance_events"|"finance_postings"|"receipts")=>
  Number((await db.query<{n:string|number}>(`SELECT count(*) AS n FROM ${table} WHERE owner_id=$1`,[owner])).rows[0].n);
for(const mode of ["embedded","postgres"]){
  const native=mode==="postgres";if(native&&!process.env.LIFE_PG_PASSWORD)continue;
  test("Finance "+mode+": physical canonical UUID v1/v8, millisecond time and historical local dates",async t=>{
    const f=await fixtureFor(native),{db}=f;
    t.after(async()=>{await f.peer?.close();await db.close();await f.remove();});
    const owner=key();
    await db.query("INSERT INTO users(id,login,password_hash) VALUES($1,'finance_canonical_fixture','synthetic')",[owner]);
    const svc=new FinanceService(db,()=>({today,recorded_at}));
    let oracle=emptyFinanceLedger(owner);
    const open={action:"open_account",key:"10000000-0000-1000-8000-000000000001",version:0,
      name:"Synthetic canonical",currency:"KWD",day:"0001-01-01",opening_minor:"0"} as const;
    const first=await svc.write(owner,open);
    if(first.status!=="accepted")assert.fail(first.status);
    const expected=applyFinanceCommand(oracle,{owner,today,recorded_at,event_id:first.event.id,source:"web"},open);
    if(expected.status!=="accepted")assert.fail(expected.status);
    assert.deepEqual(first.event,expected.event);oracle=expected.ledger;
    const add={action:"income",key:"10000000-0000-8000-b000-000000000002",version:1,
      account_id:first.event.id,day:"2024-02-29",amount_minor:"9223372036854775807",memo:"Synthetic leap"} as const;
    const second=await svc.write(owner,add);
    if(second.status!=="accepted")assert.fail(second.status);
    const expected2=applyFinanceCommand(oracle,{owner,today,recorded_at,event_id:second.event.id,source:"web"},add);
    if(expected2.status!=="accepted")assert.fail(expected2.status);
    assert.deepEqual(second.event,expected2.event);
    assert.equal(second.event.recorded_at,recorded_at);
    assert.equal(second.event.day,"2024-02-29");
    const page=await svc.accounts(owner,{through:"0001-01-01"});
    if(page.status!=="ok")assert.fail(page.status);
    assert.equal(page.accounts[0].opened_day,"0001-01-01");
    assert.equal(page.accounts[0].balance_minor,"0");
    assert.equal((await svc.write(owner,add)).status,"replay");
    // Empty-only historical reset cannot erase a nonempty ledger, even in DEV.
    const before=await svc.events(owner);
    await assert.rejects(dropFinanceFixture(db),/Finance fixture is not empty/);
    assert.deepEqual(await svc.events(owner),before);
    await migrate(db,true);
  });
  test("Finance "+mode+": direct owner deactivation admission and identity-lock order",async t=>{
    const f=await fixtureFor(native),{db,peer}=f;
    t.after(async()=>{await peer?.close();await db.close();await f.remove();});
    const owner=key();
    await db.query("INSERT INTO users(id,login,password_hash) VALUES($1,'finance_inactive_fixture','synthetic')",[owner]);
    const svc=new FinanceService(db,()=>({today,recorded_at}));
    const first=await svc.write(owner,{action:"open_account",key:key(),version:0,name:"Synthetic",currency:"RUB",day:today,opening_minor:"0"});
    if(first.status!=="accepted")assert.fail(first.status);
    const attempt=async(tx:Parameters<Parameters<Database["transaction"]>[0]>[0])=>{
      const eventId=key(),request=key();
      await tx.query(`INSERT INTO finance_events(owner_id,id,version,request_key,day,recorded_at,source,action,account_id,currency,amount_minor)
        VALUES($1,$2,2,$3,$4,$5,'web','income',$6,'RUB',1)`,[owner,eventId,request,today,recorded_at,first.event.id]);
      await tx.query("INSERT INTO finance_postings SELECT e.owner_id,e.id,p.leg,p.account_id,p.currency,p.delta_minor,p.kind FROM finance_events e CROSS JOIN LATERAL finance_expected_postings(e) p WHERE e.owner_id=$1 AND e.id=$2",[owner,eventId]);
      await tx.query("INSERT INTO receipts(owner_id,key,payload,result) VALUES($1,$2,$3::jsonb,$4::jsonb)",[owner,request,JSON.stringify("0".repeat(64)),JSON.stringify({type:"finance_ledger.v1",event_id:eventId,version:2})]);
    };
    if(peer){
      // Hold an actual user row UPDATE on one native connection. A complete
      // direct event on another connection must wait on FOR SHARE rather
      // than observe the old active snapshot and commit. lock_timeout makes
      // the assertion deterministic without sleeps or process races.
      let unlock!:()=>void, locked!:()=>void;
      const gate=new Promise<void>(r=>unlock=r),ready=new Promise<void>(r=>locked=r);
      const holder=db.transaction(async tx=>{
        await tx.query("UPDATE users SET active=false WHERE id=$1",[owner]);
        locked();await gate;
      });
      try{
        await Promise.race([ready,holder.then(()=>{throw Error("Holder released early");})]);
        await assert.rejects(peer.transaction(async tx=>{
          await tx.exec("SET LOCAL lock_timeout='750ms'");
          await attempt(tx);
        }),(error:unknown)=>typeof error==="object"&&error!==null&&"code" in error&&error.code==="55P03");
      }finally{unlock();await holder;}
    }else await db.query("UPDATE users SET active=false WHERE id=$1",[owner]);
    await assert.rejects((peer??db).transaction(attempt),/Finance owner unavailable/);
    assert.deepEqual(await svc.write(owner,{action:"income",key:key(),version:1,account_id:first.event.id,day:today,amount_minor:"1"}),{status:"forbidden"});
    for(const table of ["finance_accounts","finance_events","finance_postings","receipts"] as const)
      assert.equal(await rowCount(db,owner,table),1);
  });
}
