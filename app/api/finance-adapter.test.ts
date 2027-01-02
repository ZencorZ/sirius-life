import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID as key } from "node:crypto";
import { McpServer, InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import Fastify from "fastify";
import { embedded,type Database,type Sql } from "./database";
import { fixture } from "./fixture";
import { migrate } from "./migrations";
import { server } from "./server";
import { client } from "./accounts";
import { issue, secret } from "./tokens";
import { FinanceService, financeScopes, devFinanceClock } from "./finance-service";
import { financeRoutes } from "./finance-routes";
import { registerFinance } from "./finance-tools";
import type { Actor } from "./task-service";

type Response = {status:string;event?:{id:string;version:number;source:string;postings:{delta_minor:string;kind:string}[];command:Record<string,unknown>}};
const readNames=["finance_accounts","finance_clock","finance_events","finance_summary"];
function result(m:{structuredContent?:unknown}):Response {
  return m.structuredContent as Response;
}
const currentDay=()=>new Date().toISOString().slice(0,10);
async function counts(db:Sql,owner:string) {
  const values=[];
  for(const name of ["finance_accounts","finance_events","finance_postings","receipts"]){
    values.push(Number((await db.query<{n:string|number}>(`SELECT count(*) AS n FROM ${name} WHERE owner_id=$1`,[owner])).rows[0].n));
  }
  return values;
}
for(const mode of ["embedded","postgres"]){
  const native=mode==="postgres";if(native&&!process.env.LIFE_PG_PASSWORD)continue;
  test("Finance "+mode+": authenticated REST and independently scoped MCP SDK share exact ledger/audit",async t=>{
    const f=native?await fixture():undefined;
    const db=f?.open()??embedded();
    const peer=native?f!.open():undefined;
    await migrate(db);
    const codeA=await issue(db,"finance_adapter_a"),codeB=await issue(db,"finance_adapter_b");
    const app=await server(db);
    t.after(async()=>{await peer?.close();await app.close();await f?.drop();});
    const signup=async(login:string,token:string)=>{
      const c=client(app);
      await c.call("auth/csrf");
      assert.equal((await c.call("auth/register",{login,password:secret(),token})).statusCode,204);
      await c.call("auth/csrf");
      const me=(await c.call("auth/me")).json();
      return {c,owner:me.id as string};
    };
    const a=await signup("finance_adapter_a",codeA),b=await signup("finance_adapter_b",codeB);
    const anon=client(app);await anon.call("auth/csrf");
    const today=currentDay();
    const clockResponse=await a.c.call("finance/clock");
    assert.equal(clockResponse.statusCode,200);assert.equal(clockResponse.headers["cache-control"],"no-store");
    const clock=clockResponse.json();
    assert.deepEqual(clock,{status:"ok",version:0,today,time_zone:"UTC"});
    const open={action:"open_account",key:key(),version:0,name:"Synthetic wallet",currency:"RUB",day:today,opening_minor:"100000"};
    for(const [route,payload] of [["finance",open],["finance/query",{action:"accounts"}]] as const){
      assert.equal((await anon.call(route,payload)).statusCode,401);
      assert.equal((await a.c.call(route,payload,{"x-csrf-token":""})).statusCode,403);
      assert.equal((await a.c.call(route,payload,{origin:"https://example.invalid"})).statusCode,403);
      assert.equal((await a.c.call(route,payload,{"x-session-id":key()})).statusCode,401);
    }
    assert.equal((await anon.call("finance/clock")).statusCode,401);
    assert.equal((await a.c.call("finance/clock",undefined,{"x-session-id":key()})).statusCode,401);
    assert.equal((await a.c.call("finance",{...open,owner_id:b.owner})).statusCode,400);
    assert.equal((await a.c.call("finance",{...open,opening_minor:100000})).statusCode,400);
    const nextDay=new Date(Date.parse(today+"T00:00:00Z")+2*86400000).toISOString().slice(0,10);
    assert.equal((await a.c.call("finance",{...open,day:nextDay})).statusCode,409);
    for(const bad of [{action:"accounts",owner_id:b.owner},{action:"accounts",limit:101},{action:"events",after_version:-1},
      {action:"summary",from:"2026-01-01",through:"2027-01-02"},{action:"events",after_version:"0"},
      JSON.parse('{"action":"accounts","__proto__":false}')]){
      assert.equal((await a.c.call("finance/query",bad)).statusCode,400);
    }
    assert.deepEqual(await counts(db,a.owner),[0,0,0,0]);
    assert.deepEqual((await b.c.call("finance/query",{action:"accounts"})).json(),{status:"ok",version:0,accounts:[],more:false});

    const makeActor=async(owner:string,permissions:string[]):Promise<Actor>=>{
      const grant=key();
      await db.query("INSERT INTO mcp_grants(id,owner_id,client,scopes,expires,interaction_hash) VALUES($1,$2,'synthetic',$3,now()+interval '1 hour',$4)",[grant,owner,permissions,"synthetic-"+grant]);
      return {owner,grant,client:"synthetic",permissions};
    };
    const actor=await makeActor(a.owner,[...financeScopes]);
    const readActor=await makeActor(a.owner,[financeScopes[0]]);
    const writeActor=await makeActor(a.owner,[financeScopes[1]]);
    const otherActor=await makeActor(b.owner,[...financeScopes]);
    const unrelated=await makeActor(a.owner,["tasks:read","tasks:write"]);
    const connect=async(actor:Actor,connection:Database=peer??db)=>{
      const mcp=new McpServer({name:"finance-test",version:"0.1.0"});
      const sdk=new Client({name:"finance-client",version:"0.1.0"});
      registerFinance(mcp,actor,new FinanceService(connection,devFinanceClock));
      const [c,s]=InMemoryTransport.createLinkedPair();await mcp.connect(s);await sdk.connect(c);
      t.after(async()=>{await sdk.close();await mcp.close();});
      return sdk;
    };
    const sdk=await connect(actor),readOnly=await connect(readActor),writeOnly=await connect(writeActor),other=await connect(otherActor);
    const forged=await connect({...unrelated,permissions:[...financeScopes]});
    const wrongClient=await connect({...actor,client:"other"});
    const wrongOwner=await connect({...actor,owner:b.owner});
    const listed=async(client:Client)=>(await client.listTools()).tools.map(x=>x.name).sort();
    assert.deepEqual(await listed(sdk),[...readNames,"finance_post"].sort());
    assert.deepEqual(await listed(readOnly),[...readNames].sort());
    assert.deepEqual(await listed(writeOnly),["finance_post"]);
    assert.deepEqual(await listed(await connect(unrelated)),[]);
    const query=(s:Client,name:string,args:Record<string,unknown>={})=>s.callTool({
      name,arguments:["finance_accounts","finance_events","finance_summary"].includes(name)?{query:args}:args,
    });
    const post=(s:Client,cmd:Record<string,unknown>)=>query(s,"finance_post",{command:cmd});
    assert.deepEqual((await query(readOnly,"finance_clock")).structuredContent,clock);
    for(const wrong of [forged,wrongClient,wrongOwner]){
      assert.equal((await query(wrong,"finance_accounts")).isError,true);
      assert.equal((await post(wrong,open)).isError,true);
    }
    for(const bad of [
      {...open,owner_id:b.owner},{...open,opening_minor:100000},{...open,opening_minor:"1.25"},
      {...open,opening_minor:"9223372036854775808"},{...open,name:""},{...open,day:nextDay},
      JSON.parse(JSON.stringify(open).replace(/}$/ ,',"__proto__":false}')),
      JSON.parse(JSON.stringify(open).replace(/}$/ ,',"__proto__":{"bad":1}}')),
      {...open,constructor:"bad"},
    ])assert.equal((await post(sdk,bad)).isError,true);
    assert.equal((await query(readOnly,"finance_accounts",{owner_id:b.owner})).isError,true);
    assert.equal((await query(readOnly,"finance_accounts",JSON.parse('{"limit":1,"__proto__":false}'))).isError,true);
    assert.equal((await query(readOnly,"finance_accounts",JSON.parse('{"limit":1,"__proto__":{"bad":1}}'))).isError,true);
    // SDK protocol normalizes the outer argument record before tool schema.
    // The top-level own proto cannot inject a query or change owner/filter.
    const normalized=await readOnly.callTool({name:"finance_accounts",arguments:JSON.parse('{"query":{"limit":1},"__proto__":{"owner_id":"foreign"}}')});
    assert.deepEqual(normalized.structuredContent,(await query(readOnly,"finance_accounts",{limit:1})).structuredContent);
    assert.deepEqual(await counts(db,a.owner),[0,0,0,0]);

    let version=0;
    const mutations:Response[]=[];
    const restWrite=async(cmd:Record<string,unknown>,status=200)=>{
      const response=await a.c.call("finance",cmd);assert.equal(response.statusCode,status);
      assert.equal(response.headers["cache-control"],"no-store");
      return response.json() as Response;
    };
    const mutate=async(fields:Record<string,unknown>,via:"web"|"mcp"="web")=>{
      const cmd={...fields,key:key(),version};
      const value=via==="web"?await restWrite(cmd):result(await post(sdk,cmd));
      assert.equal(value.status,"accepted");assert.equal(value.event?.version,++version);
      assert.equal(value.event?.source,via);mutations.push(value);
      return value.event!;
    };
    const created=result(await post(sdk,open));
    assert.equal(created.status,"accepted");assert.equal(created.event?.source,"mcp");
    version=1;mutations.push(created);
    const wallet=created.event!.id;
    const replay=await restWrite(open);
    assert.deepEqual(replay,{...created,status:"replay"});
    assert.deepEqual(result(await post(sdk,open)),replay);
    // A normalized extra outer proto cannot alter the nested command or replay.
    const wrapped=JSON.parse(JSON.stringify({command:open}).replace(/}$/ ,',"__proto__":{"owner_id":"foreign","amount_minor":"999"}}'));
    assert.equal(Object.hasOwn(wrapped,"__proto__"),true);
    assert.deepEqual(result(await sdk.callTool({name:"finance_post",arguments:wrapped})),replay);
    assert.deepEqual(await counts(db,a.owner),[1,1,1,1]);
    const ownOther=await post(other,open);assert.equal(result(ownOther).status,"accepted");
    assert.notEqual(result(ownOther).event?.id,wallet);
    const foreignId=result(ownOther).event!.id;
    const secondary=(await mutate({action:"open_account",name:"Synthetic second",currency:"RUB",day:today,opening_minor:"0"})).id;
    await mutate({action:"income",account_id:wallet,day:today,amount_minor:"20000",memo:"Synthetic confidential memo marker"},"mcp");
    const expense=await mutate({action:"expense",account_id:wallet,day:today,amount_minor:"5000"});
    const transfer=await mutate({action:"transfer",from_account_id:wallet,to_account_id:secondary,day:today,from_minor:"30000",to_minor:"30000",fee_minor:"100"},"mcp");
    assert.deepEqual(transfer.postings.map(p=>[p.delta_minor,p.kind]),[["-30000","transfer_out"],["30000","transfer_in"],["-100","fee"]]);
    const refund=await mutate({action:"refund",expense_id:expense.id,account_id:secondary,day:today,amount_minor:"2000"});
    assert.equal((await restWrite({action:"refund",expense_id:expense.id,account_id:wallet,day:today,amount_minor:"3001",key:key(),version},409)).status,"refund_exceeds");
    assert.equal((await restWrite({action:"reverse",operation_id:expense.id,day:today,reason:"Synthetic reversal",key:key(),version},409)).status,"has_refunds");
    // A known foreign account and original ID do not provide rights.
    assert.equal((await restWrite({action:"transfer",from_account_id:wallet,to_account_id:foreignId,day:today,from_minor:"1",to_minor:"1",key:key(),version},404)).status,"not_found");
    for(const command of [
      {action:"refund",expense_id:expense.id,account_id:foreignId,day:today,amount_minor:"1",key:key(),version:1},
      {action:"reverse",operation_id:expense.id,day:today,reason:"Synthetic foreign",key:key(),version:1},
      {action:"income",account_id:wallet,day:today,amount_minor:"1",key:key(),version:1},
    ])assert.equal((await post(other,command)).isError,true);
    await mutate({action:"reverse",operation_id:refund.id,day:today,reason:"Synthetic undo refund"},"mcp");
    await mutate({action:"reverse",operation_id:expense.id,day:today,reason:"Synthetic correct"});
    await mutate({action:"adjust_balance",account_id:wallet,day:today,delta_minor:"100",reason:"Synthetic reconciliation"},"mcp");
    const balances=(await a.c.call("finance/query",{action:"accounts"})).json();
    assert.equal(balances.accounts.find((x:{id:string;balance_minor:string})=>x.id===wallet).balance_minor,"90000");
    assert.equal(balances.accounts.find((x:{id:string;balance_minor:string})=>x.id===secondary).balance_minor,"30000");
    const summary=(await a.c.call("finance/query",{action:"summary",from:today,through:today})).json();
    assert.deepEqual(summary.summary,[{currency:"RUB",opening_minor:"100000",income_minor:"20000",expense_minor:"100",
      refund_minor:"0",fee_minor:"100",correction_minor:"100",transfer_in_minor:"30000",transfer_out_minor:"30000",
      operating_minor:"19900",cash_change_minor:"120000"}]);
    assert.deepEqual((await query(readOnly,"finance_accounts")).structuredContent,balances);
    assert.deepEqual((await query(sdk,"finance_accounts")).structuredContent,balances);
    assert.deepEqual((await query(readOnly,"finance_summary",{from:today,through:today})).structuredContent,summary);
    await mutate({action:"transfer",from_account_id:secondary,to_account_id:wallet,day:today,from_minor:"30000",to_minor:"30000"});
    await mutate({action:"archive_account",account_id:secondary},"mcp");
    assert.equal((await restWrite({action:"income",account_id:secondary,amount_minor:"1",day:today,key:key(),version},409)).status,"account_archived");
    await mutate({action:"rename_account",account_id:secondary,name:"Synthetic renamed"});
    await mutate({action:"reopen_account",account_id:secondary},"mcp");
    // Explicit large amount remains an integer JSON string across both ingress paths.
    await mutate({action:"income",account_id:secondary,day:today,amount_minor:"9007199254740993"},"mcp");
    const page=(await query(readOnly,"finance_accounts",{limit:1})).structuredContent as {accounts:unknown[];more:boolean;next:string};
    assert.equal(page.accounts.length,1);assert.equal(page.more,true);
    const next=(await a.c.call("finance/query",{action:"accounts",limit:1,after_id:page.next})).json();
    assert.equal(next.accounts.length,1);assert.equal(next.more,false);
    const firstEvents=(await query(readOnly,"finance_events",{limit:2})).structuredContent as {events:unknown[];next:number;more:boolean};
    assert.equal(firstEvents.events.length,2);assert.equal(firstEvents.next,2);assert.equal(firstEvents.more,true);
    const nextEvents=(await a.c.call("finance/query",{action:"events",after_version:firstEvents.next,limit:2})).json();
    assert.deepEqual(nextEvents.events,mutations.slice(2,4).map(x=>x.event));
    const bPage=(await query(other,"finance_accounts")).structuredContent as {accounts:{id:string}[]};
    assert.deepEqual(bPage.accounts.map(x=>x.id),[foreignId]);

    const same={action:"income",account_id:wallet,day:today,amount_minor:"1",key:key(),version};
    const [sameWeb,sameMcp]=await Promise.all([restWrite(same),post(writeOnly,same)]);
    const sameSdk=result(sameMcp);
    assert.deepEqual([sameWeb.status,sameSdk.status].sort(),["accepted","replay"]);
    assert.deepEqual(sameWeb.event,sameSdk.event);version++;
    const concurrent=[{...same,key:key(),version,amount_minor:"2"},{...same,key:key(),version,amount_minor:"3"}];
    const [raceWeb,raceSdk]=await Promise.all([a.c.call("finance",concurrent[0]),post(writeOnly,concurrent[1])]);
    assert.equal(Number(raceWeb.statusCode===200)+Number(result(raceSdk)?.status==="accepted"),1);
    if(raceWeb.statusCode!==200){assert.equal(raceWeb.statusCode,409);assert.equal(raceWeb.json().status,"stale");}
    if(result(raceSdk)?.status!=="accepted")assert.equal(raceSdk.isError,true);
    version++;
    assert.equal((await a.c.call("finance/query",{action:"events",limit:100})).json().events.length,version);
    const taskKey=key();
    assert.equal((await a.c.call("tasks",{action:"create",title:"Synthetic task",day:today,show_on_calendar:false},{"idempotency-key":taskKey})).statusCode,200);
    assert.equal((await restWrite({...same,key:taskKey,version},409)).status,"key_conflict");
    assert.equal((await a.c.call("tasks",{action:"create",title:"Synthetic conflict",day:today,show_on_calendar:false},{"idempotency-key":open.key})).statusCode,409);
    const before=await counts(db,a.owner);
    // Stale/discovered permissions are not authority.
    await db.query("UPDATE mcp_grants SET revoked=now() WHERE id=$1",[actor.grant]);
    assert.equal((await post(sdk,open)).isError,true); // exact receipt replay denied
    assert.equal((await query(sdk,"finance_accounts")).isError,true);
    await db.query("UPDATE mcp_grants SET expires=now()-interval '1 second' WHERE id=$1",[readActor.grant]);
    assert.equal((await query(readOnly,"finance_events")).isError,true);
    await db.query("UPDATE mcp_grants SET scopes=ARRAY['finance:read'] WHERE id=$1",[writeActor.grant]);
    assert.equal((await post(writeOnly,{...same,key:key(),version})).isError,true);
    await db.query("UPDATE users SET active=false WHERE id=$1",[b.owner]);
    assert.equal((await query(other,"finance_accounts")).isError,true);
    assert.equal((await post(other,open)).isError,true);
    assert.equal((await b.c.call("finance/query",{action:"accounts"})).statusCode,401);
    assert.deepEqual(await counts(db,a.owner),before);
    const audit=(await db.query<{action:string;outcome:string;request_id:string|null}>(
      "SELECT action,outcome,request_id FROM mcp_audit WHERE grant_id=$1",[actor.grant])).rows;
    assert.ok(audit.some(x=>x.action==="finance_post"&&x.outcome==="accepted"&&x.request_id===open.key));
    assert.ok(audit.some(x=>x.action==="finance_post"&&x.outcome==="replay"&&x.request_id===open.key));
    assert.ok(audit.some(x=>x.action==="finance_accounts"&&x.outcome==="ok"));
    assert.ok(!JSON.stringify((await db.query("SELECT * FROM mcp_audit")).rows).includes("Synthetic confidential memo marker"));
    assert.deepEqual((await a.c.call("finance/query",{action:"events",limit:100})).json().version,version);
    assert.equal((await a.c.call("auth/logout",{})).statusCode,204);
    // Logout clears both session and CSRF cookie. Global CSRF may reject
    // POST before identity; after a fresh CSRF token, session still fails.
    assert.equal((await a.c.call("finance/query",{action:"accounts"})).statusCode,403);
    assert.equal((await a.c.call("finance/clock")).statusCode,401);
    await a.c.call("auth/csrf");
    assert.equal((await a.c.call("finance/query",{action:"accounts"})).statusCode,401);
  });

  test("Finance "+mode+": scope expiry after first live grant check and immutable actor binding",async t=>{
    const f=native?await fixture():undefined;
    const db=f?.open()??embedded(),peer=native?f!.open():undefined;await migrate(db);
    t.after(async()=>{await peer?.close();await db.close();await f?.drop();});
    const a=key(),b=key();
    await db.query("INSERT INTO users(id,login,password_hash) VALUES($1,'finance_lock_a','synthetic'),($2,'finance_lock_b','synthetic')",[a,b]);
    const grantA=key(),grantB=key();
    for(const [owner,grant] of [[a,grantA],[b,grantB]]){
      await db.query("INSERT INTO mcp_grants(id,owner_id,client,scopes,expires,interaction_hash) VALUES($1,$2,'synthetic',ARRAY['finance:read','finance:write'],now()+interval '1 hour',$3)",[grant,owner,"synthetic-"+grant]);
    }
    const actor:Actor={owner:a,grant:grantA,client:"synthetic",permissions:[...financeScopes]};
    // Change the caller's object after withOwner captures it, before any
    // transaction SQL. Owner/grant must remain bound to the same snapshot.
    const wrapped:Database={...db,transaction:work=>db.transaction(tx=>{
      actor.owner=b;actor.grant=grantB;actor.permissions.splice(0,actor.permissions.length,"finance:read");
      return work(tx);
    })};
    const open={action:"open_account",key:key(),version:0,name:"Synthetic binding",currency:"RUB",day:currentDay(),opening_minor:"0"};
    const bound=await new FinanceService(wrapped,devFinanceClock).mcpWrite(actor,open);
    assert.equal(bound.status,"accepted");
    assert.deepEqual(await counts(db,a),[1,1,1,1]);assert.deepEqual(await counts(db,b),[0,0,0,0]);
    // Controlled synthetic delay at the global receipt lock, after an
    // actual successful DB grant lookup. Clock_timestamp expiry must be
    // checked again before an old receipt replay or new fact.
    const expiring:Actor={owner:a,grant:grantA,client:"synthetic",permissions:[...financeScopes]};
    let firstCheck=false,delayed=false,checks=0;
    const delayedDb:Database={...db,transaction:work=>db.transaction(async tx=>{
      await tx.query("UPDATE mcp_grants SET expires=clock_timestamp()+interval '2 seconds' WHERE id=$1",[grantA]);
      const instrument:Sql={...tx,async query<T extends object=Record<string,unknown>>(sql:string,params?:unknown[]){
        if(sql.includes("FROM mcp_grants g JOIN users u")){
          checks++;
          const rows=await tx.query<T>(sql,params);
          if(checks===1)firstCheck=rows.rows.length===1;
          return rows;
        }
        if(sql.includes("hashtextextended($1::uuid::text || $2::uuid::text")){
          delayed=true;await tx.query("SELECT pg_sleep(2.2)");
        }
        return tx.query<T>(sql,params);
      }};
      return work(instrument);
    })};
    const expired=await new FinanceService(delayedDb,devFinanceClock).mcpWrite(expiring,open);
    assert.equal(expired.status,"forbidden");assert.equal(firstCheck,true);assert.equal(delayed,true);assert.equal(checks,2);
    assert.deepEqual(await counts(db,a),[1,1,1,1]);
    if(peer){
      // Native row-lock path: revoke on one connection but hold its UPDATE
      // uncommitted. A separate complete command must wait for that grant
      // row; lock_timeout proves no stale pre-checked actor slips through.
      const revocable=key();
      await db.query("INSERT INTO mcp_grants(id,owner_id,client,scopes,expires,interaction_hash) VALUES($1,$2,'synthetic',ARRAY['finance:write'],now()+interval '1 hour',$3)",[revocable,a,"synthetic-"+revocable]);
      const claim:Actor={owner:a,grant:revocable,client:"synthetic",permissions:[financeScopes[1]]};
      let unlock!:()=>void,locked!:()=>void;
      const gate=new Promise<void>(r=>unlock=r),ready=new Promise<void>(r=>locked=r);
      const holder=db.transaction(async tx=>{
        await tx.query("UPDATE mcp_grants SET revoked=now() WHERE id=$1",[revocable]);locked();await gate;
      });
      const timed:Database={...peer,transaction:work=>peer.transaction(async tx=>{
        await tx.exec("SET LOCAL lock_timeout='750ms'");return work(tx);
      })};
      const next={...open,key:key(),version:1,name:"Synthetic blocked revocation"};
      try{
        await Promise.race([ready,holder.then(()=>{throw Error("Holder released early");})]);
        await assert.rejects(new FinanceService(timed,devFinanceClock).mcpWrite(claim,next),
          (err:unknown)=>typeof err==="object"&&err!==null&&"code" in err&&err.code==="55P03");
      }finally{unlock();await holder;}
      assert.deepEqual(await new FinanceService(peer,devFinanceClock).mcpWrite(claim,next),{status:"forbidden"});
      assert.deepEqual(await counts(db,a),[1,1,1,1]);
    }
  });
}

test("Finance production does not register routes/tools or invoke persistence through MCP",async()=>{
  const past=process.env.NODE_ENV;
  const app=Fastify(),mcp=new McpServer({name:"production-denial",version:"0.1.0"});
  const sdk=new Client({name:"test",version:"0.1.0"});
  const forbidden=()=>{throw Error("DB must not be accessed");};
  const db={query:forbidden,exec:forbidden,transaction:forbidden,close:forbidden} as Database;
  const actor={owner:key(),grant:key(),client:"synthetic",permissions:[...financeScopes]};
  try{
    process.env.NODE_ENV="production";
    const svc=new FinanceService(db,devFinanceClock);
    financeRoutes(app,db);registerFinance(mcp,actor,svc);
    assert.equal((await app.inject({method:"POST",url:"/api/finance",payload:{}})).statusCode,404);
    assert.equal((await app.inject({method:"POST",url:"/api/finance/query",payload:{}})).statusCode,404);
    assert.equal((await app.inject({url:"/api/finance/clock"})).statusCode,404);
    const [c,s]=InMemoryTransport.createLinkedPair();await mcp.connect(s);await sdk.connect(c);
    assert.equal(sdk.getServerCapabilities()?.tools,undefined);
    assert.deepEqual(await svc.mcpWrite(actor,{}),{status:"forbidden"});
    assert.deepEqual(await svc.mcpAccounts(actor),{status:"forbidden"});
    assert.deepEqual(await svc.mcpEvents(actor),{status:"forbidden"});
    assert.deepEqual(await svc.mcpSummary(actor,{}),{status:"forbidden"});
    assert.deepEqual(await svc.mcpContext(actor),{status:"forbidden"});
  }finally{
    if(past===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=past;
    await sdk.close();await mcp.close();await app.close();
  }
});
