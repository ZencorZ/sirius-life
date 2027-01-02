import { randomUUID } from "node:crypto";
import type { Database, Sql } from "./database";
import { digest } from "./tokens";
import { authorized, record, type Actor } from "./task-service";
import {
  currencyDigits, financeCommandCanonicalBytes, localFinanceDay, parseFinanceCommand,
  type AccountBalance, type Currency, type CurrencySummary, type FinanceCommand,
  type FinanceEvent, type LedgerError, type Posting, type PostingClass,
} from "../contracts/finance-ledger";

const MAX_VERSION = 2147483647;
const MAX_PAGE = 100;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![\s\S])/;
const validId = (v: unknown): v is string => typeof v === "string" && uuid.test(v);
type Denied = { status: LedgerError };
type Written = { status: "accepted" | "replay"; event: FinanceEvent };
export type FinanceWrite = Denied | Written;
type Read<T> = Denied | ({status:"ok";version:number} & T);
type Clock = (owner: string) => { today: string; recorded_at: string };
export const financeScopes = Object.freeze(["finance:read","finance:write"] as const);
export const devFinanceTimeZone = "UTC" as const;
// 001–011 do not yet persist an owner calendar zone. DEV explicitly uses
// UTC instead of inferring a zone from a header, browser, or request body.
export function devFinanceClock(_owner:string) {
  const recorded_at=new Date().toISOString();
  return {today:recorded_at.slice(0,10),recorded_at};
}
type Subject = string | Actor;
type FinanceRead<T> = Read<T>;
type Account = { id:string;currency:Currency;opened_day:string;initial_name:string;
  name:string;archived:boolean;active_since:string };
type EventRow = {
  id:string;version:number;request_key:string;day:string;recorded_at:string;
  source:"web"|"mcp";action:FinanceCommand["action"];account_id:string|null;
  currency:Currency|null;counter_account_id:string|null;counter_currency:Currency|null;
  related_id:string|null;related_action:FinanceCommand["action"]|null;name:string|null;
  amount_minor:string|null;counter_minor:string|null;fee_minor:string|null;memo:string|null;reason:string|null;
};
type Leg = Posting & {event_id:string;leg:number};
type Plan = { account_id?:string;currency?:Currency;counter_account_id?:string;counter_currency?:Currency;
  related_id?:string;related_action?:FinanceCommand["action"] };
const deny = (status:LedgerError):Denied => ({status});
const eventColumns = `id,version,request_key,day::text AS day,
 to_char(recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS recorded_at,
 source,action,account_id,currency,counter_account_id,counter_currency,related_id,related_action,name,
 amount_minor::text,counter_minor::text,fee_minor::text,memo,reason`;

async function ownerLock(tx:Sql,owner:string) {
  const active=await tx.query("SELECT id FROM users WHERE id=$1 AND active FOR SHARE",[owner]);
  if(active.rows.length!==1)return false;
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('finance_ledger:' || $1::uuid::text,0))",[owner]);
  return true;
}
async function revision(tx:Sql,owner:string) {
  return (await tx.query<{version:number}>(
    "SELECT version FROM finance_events WHERE owner_id=$1 ORDER BY version DESC LIMIT 1",[owner])).rows[0]?.version??0;
}
async function readAccount(tx:Sql,owner:string,accountId:string):Promise<Account|undefined> {
  return (await tx.query<Account>(`SELECT a.id,a.currency,a.opened_day::text,a.initial_name,
    coalesce(rename.name,a.initial_name) AS name,
    coalesce(lifecycle.action='archive_account',false) AS archived,
    coalesce(lifecycle.day,a.opened_day)::text AS active_since
    FROM finance_accounts a
    LEFT JOIN LATERAL (SELECT name FROM finance_events WHERE owner_id=a.owner_id AND account_id=a.id AND action='rename_account' ORDER BY version DESC LIMIT 1) rename ON true
    LEFT JOIN LATERAL (SELECT action,day FROM finance_events WHERE owner_id=a.owner_id AND account_id=a.id AND action IN ('archive_account','reopen_account') ORDER BY version DESC LIMIT 1) lifecycle ON true
    WHERE a.owner_id=$1 AND a.id=$2`,[owner,accountId])).rows[0];
}
function active(a:Account|undefined,day:string):LedgerError|undefined {
  if(!a)return "not_found";
  if(a.archived)return "account_archived";
  if(day<a.active_since)return "invalid_day";
}
async function latestDay(tx:Sql,owner:string,a:Account) {
  return (await tx.query<{day:string}>(`SELECT greatest($3::date,
    (SELECT max(day) FROM finance_events WHERE owner_id=$1 AND account_id=$2),
    (SELECT max(day) FROM finance_events WHERE owner_id=$1 AND counter_account_id=$2),
    (SELECT max(e.day) FROM finance_postings p JOIN finance_events e ON e.owner_id=p.owner_id AND e.id=p.event_id WHERE p.owner_id=$1 AND p.account_id=$2)
  )::text AS day`,[owner,a.id,a.opened_day])).rows[0].day;
}
async function accountBalance(tx:Sql,owner:string,id:string) {
  return (await tx.query<{amount:string}>(
    "SELECT coalesce(sum(delta_minor),0)::text AS amount FROM finance_postings WHERE owner_id=$1 AND account_id=$2",[owner,id])).rows[0].amount;
}
async function getEvent(tx:Sql,owner:string,id:string):Promise<EventRow|undefined> {
  return (await tx.query<EventRow>(`SELECT ${eventColumns} FROM finance_events WHERE owner_id=$1 AND id=$2`,[owner,id])).rows[0];
}
async function getLegs(tx:Sql,owner:string,ids:string[]):Promise<Leg[]> {
  if(!ids.length)return [];
  // At most MAX_PAGE event IDs (or one original). One bounded indexed lookup.
  return (await tx.query<Leg>(`SELECT event_id,leg,account_id,currency,delta_minor::text,kind FROM finance_postings
    WHERE owner_id=$1 AND event_id=ANY($2::uuid[]) ORDER BY event_id,leg`,[owner,ids])).rows;
}
function eventCommand(e:EventRow):FinanceCommand {
  const base={action:e.action,key:e.request_key,version:e.version-1};
  const memo=e.memo===null?{}:{memo:e.memo};
  let body:unknown;
  switch(e.action) {
    case "open_account":body={...base,name:e.name,currency:e.currency,day:e.day,opening_minor:e.amount_minor};break;
    case "rename_account":body={...base,account_id:e.account_id,name:e.name};break;
    case "archive_account":case "reopen_account":body={...base,account_id:e.account_id};break;
    case "income":case "expense":body={...base,account_id:e.account_id,day:e.day,amount_minor:e.amount_minor,...memo};break;
    case "transfer":body={...base,from_account_id:e.account_id,to_account_id:e.counter_account_id,day:e.day,
      from_minor:e.amount_minor,to_minor:e.counter_minor,...(e.fee_minor===null?{}:{fee_minor:e.fee_minor}),...memo};break;
    case "refund":body={...base,expense_id:e.related_id,account_id:e.account_id,day:e.day,amount_minor:e.amount_minor,...memo};break;
    case "adjust_balance":body={...base,account_id:e.account_id,day:e.day,delta_minor:e.amount_minor,reason:e.reason};break;
    case "reverse":body={...base,operation_id:e.related_id,day:e.day,reason:e.reason};break;
    default:throw Error("Invalid finance event");
  }
  return parseFinanceCommand(body);
}
function eventResult(e:EventRow,legs:Leg[]):FinanceEvent {
  return Object.freeze({id:e.id,version:e.version,day:e.day,recorded_at:e.recorded_at,source:e.source,command:eventCommand(e),
    postings:Object.freeze(legs.map(({event_id:_eventId,leg:_leg,...posting})=>Object.freeze(posting)))});
}
async function readEvent(tx:Sql,owner:string,id:string) {
  const e=await getEvent(tx,owner,id);
  if(!e)return undefined;
  return eventResult(e,await getLegs(tx,owner,[id]));
}
async function reversed(tx:Sql,owner:string,id:string) {
  return (await tx.query("SELECT id FROM finance_events WHERE owner_id=$1 AND related_id=$2 AND action='reverse' LIMIT 1",[owner,id])).rows.length!==0;
}
async function refundExceeds(tx:Sql,owner:string,expense:EventRow,day:string,version:number,amount:string) {
  // Compute bounded result from indexed original-expense dependencies.
  // Include all historical prefixes, never just current refunded total.
  return (await tx.query<{bad:boolean}>(`WITH movement AS (
    SELECT q.day,q.version,q.amount_minor::numeric AS delta FROM finance_events q WHERE q.owner_id=$1 AND q.action='refund' AND q.related_id=$2
    UNION ALL SELECT r.day,r.version,-q.amount_minor::numeric FROM finance_events q JOIN finance_events r
      ON r.owner_id=q.owner_id AND r.related_id=q.id AND r.action='reverse'
      WHERE q.owner_id=$1 AND q.action='refund' AND q.related_id=$2
    UNION ALL SELECT $3::date,$4::int,$5::numeric
  ), prefix AS (SELECT sum(delta) OVER(ORDER BY day,version ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS outstanding FROM movement)
  SELECT EXISTS(SELECT 1 FROM prefix WHERE outstanding<0 OR outstanding>$6::numeric) AS bad`,
  [owner,expense.id,day,version,amount,expense.amount_minor])).rows[0].bad;
}
function effectiveDay(c:FinanceCommand,today:string) {
  return Object.hasOwn(c,"day")?(c as Extract<FinanceCommand,{day:string}>).day:today;
}
async function plan(tx:Sql,owner:string,c:FinanceCommand,id:string,today:string):Promise<Plan|LedgerError> {
  const day=effectiveDay(c,today);
  if(day>today)return "invalid_day";
  const get=(accountId:string)=>readAccount(tx,owner,accountId);
  const scope=(a:Account):Plan=>({account_id:a.id,currency:a.currency});
  switch(c.action){
    case "open_account":return {account_id:id,currency:c.currency};
    case "rename_account":case "archive_account":case "reopen_account":{
      const a=await get(c.account_id);if(!a)return "not_found";
      if(day<await latestDay(tx,owner,a))return "invalid_day";
      if(c.action==="archive_account"){
        if(a.archived)return "account_archived";
        if(await accountBalance(tx,owner,a.id)!=="0")return "nonzero_balance";
      }else if(c.action==="reopen_account"&&!a.archived)return "account_active";
      return scope(a);
    }
    case "income":case "expense":case "adjust_balance":{
      const a=await get(c.account_id),err=active(a,day);
      return err??scope(a!);
    }
    case "transfer":{
      const from=await get(c.from_account_id),to=await get(c.to_account_id);
      const err=active(from,day)??active(to,day);if(err)return err;
      if(from!.id===to!.id)return "same_account";
      if(from!.currency===to!.currency&&c.from_minor!==c.to_minor)return "currency_mismatch";
      return {...scope(from!),counter_account_id:to!.id,counter_currency:to!.currency};
    }
    case "refund":{
      const target=await getEvent(tx,owner,c.expense_id);if(!target)return "not_found";
      if(target.action!=="expense")return "not_expense";
      if(await reversed(tx,owner,target.id))return "already_reversed";
      const a=await get(c.account_id),err=active(a,day);if(err)return err;
      if(day<target.day)return "invalid_day";
      if(a!.currency!==target.currency)return "currency_mismatch";
      if(await refundExceeds(tx,owner,target,day,c.version+1,c.amount_minor))return "refund_exceeds";
      return {...scope(a!),related_id:target.id,related_action:"expense"};
    }
    case "reverse":{
      const target=await getEvent(tx,owner,c.operation_id);if(!target)return "not_found";
      if(!["income","expense","transfer","refund","adjust_balance"].includes(target.action))return "not_reversible";
      if(await reversed(tx,owner,target.id))return "already_reversed";
      if(day<target.day)return "invalid_day";
      if(target.action==="expense"){
        const relation=(await tx.query<{active:boolean;later:boolean}>(`SELECT
          coalesce(bool_or(r.id IS NULL),false) AS active,
          coalesce(bool_or(q.day>$3::date OR r.day>$3::date),false) AS later
          FROM finance_events q LEFT JOIN finance_events r ON r.owner_id=q.owner_id AND r.related_id=q.id AND r.action='reverse'
          WHERE q.owner_id=$1 AND q.related_id=$2 AND q.action='refund'`,[owner,target.id,day])).rows[0];
        if(relation.active)return "has_refunds";
        if(relation.later)return "invalid_day";
      }
      const legs=await getLegs(tx,owner,[target.id]);
      for(const accountId of new Set(legs.map(p=>p.account_id))){
        const err=active(await get(accountId),day);if(err)return err;
      }
      return {related_id:target.id,related_action:target.action};
    }
  }
}

function receiptResult(value:unknown):{type:"finance_ledger.v1";event_id:string;version:number} {
  if(!value||typeof value!=="object"||Array.isArray(value)||Reflect.ownKeys(value).length!==3||
    !["type","event_id","version"].every(k=>Object.hasOwn(value,k)))throw Error("Invalid finance receipt");
  const v=value as Record<string,unknown>;
  if(v.type!=="finance_ledger.v1"||!validId(v.event_id)||typeof v.version!=="number"||
    !Number.isInteger(v.version)||v.version<1||v.version>MAX_VERSION)throw Error("Invalid finance receipt");
  return {type:v.type,event_id:v.event_id,version:v.version};
}
function writeFields(c:FinanceCommand) {
  // Nulls are explicit; no inherited optional fields or arbitrary columns.
  let name:string|null=null,amount:string|null=null,counter:string|null=null,fee:string|null=null,memo:string|null=null,reason:string|null=null;
  switch(c.action){
    case "open_account":name=c.name;amount=c.opening_minor;break;
    case "rename_account":name=c.name;break;
    case "income":case "expense":case "refund":amount=c.amount_minor;if(Object.hasOwn(c,"memo"))memo=c.memo!;break;
    case "transfer":amount=c.from_minor;counter=c.to_minor;if(Object.hasOwn(c,"fee_minor"))fee=c.fee_minor!;if(Object.hasOwn(c,"memo"))memo=c.memo!;break;
    case "adjust_balance":amount=c.delta_minor;reason=c.reason;break;
    case "reverse":reason=c.reason;break;
  }
  return [name,amount,counter,fee,memo,reason];
}
function receiptCollision(error:unknown) {
  return typeof error==="object"&&error!==null&&
    "code" in error&&error.code==="23505"&&"constraint" in error&&error.constraint==="receipts_pkey";
}

/** DEV ledger service; trusted session identity or internal verified MCP
 * actor only. Grant and active identity stay locked in the same transaction
 * as read/write/receipt replay and audit. No production or money movement. */
export class FinanceService {
  constructor(private readonly db:Database,private readonly clock:Clock) {}
  private sampleClock(owner:string):ReturnType<Clock>|undefined{
    try{
      const time=this.clock(owner);
      if(!ownRecord(time,["today","recorded_at"])||!Object.hasOwn(time,"today")||!Object.hasOwn(time,"recorded_at"))throw Error();
      localFinanceDay(time.today);
      if(typeof time.recorded_at!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(time.recorded_at)||
        new Date(time.recorded_at).toISOString()!==time.recorded_at)throw Error();
      localFinanceDay(time.recorded_at.slice(0,10));
      return {today:time.today,recorded_at:time.recorded_at};
    }catch{return;}
  }
  private async withOwner<T extends {status:string}>(
    subject:Subject,scope:typeof financeScopes[number],action:string,
    work:(tx:Sql,owner:string,source:"web"|"mcp")=>Promise<T>,
    command?:FinanceCommand,
  ):Promise<T|Denied>{
    const identity=subjectIdentity(subject);
    if(process.env.NODE_ENV==="production"||!identity)return deny("forbidden");
    // Match the exact immutable actor snapshot and owner used in every SQL
    // statement, even if a trusted caller later mutates its object.
    const {owner,actor}=identity;
    return this.db.transaction(async tx=>{
      if(actor){
        const grant=await authorized(tx,actor);
        if(!grant)return deny("forbidden");
        if(!Array.prototype.includes.call(grant.scopes,scope)||!Array.prototype.includes.call(actor.permissions,scope)){
          await record(tx,actor,action,"forbidden",undefined,command?.key,command?.version);
          return deny("forbidden");
        }
      }
      if(!await ownerLock(tx,owner))return deny("forbidden");
      if(command){
        // Same global owner/key lock as other domain services. Acquire it
        // before the final live authorization check: waiting for a receipt
        // must not allow an expired grant to replay or append a fact.
        await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text || $2::uuid::text,0))",[owner,command.key]);
      }
      if(actor){
        const live=await authorized(tx,actor);
        if(!live||!Array.prototype.includes.call(live.scopes,scope)||!Array.prototype.includes.call(actor.permissions,scope))
          return deny("forbidden");
      }
      const result=await work(tx,owner,actor?"mcp":"web");
      if(actor){
        const event=(Object.hasOwn(result,"event")?(result as T&{event:FinanceEvent}).event:undefined);
        // Status and metadata only. Never log amounts, descriptions or query contents.
        await record(tx,actor,action,result.status,event?.id,command?.key,command?.version,event?.version);
      }
      return result;
    });
  }
  async write(owner:string,raw:unknown):Promise<FinanceWrite>{
    return typeof owner==="string"?this.writeFor(owner,raw):deny("forbidden");
  }
  async mcpWrite(actor:Actor,raw:unknown):Promise<FinanceWrite>{
    return actor&&typeof actor==="object"?this.writeFor(actor,raw):deny("forbidden");
  }
  private async writeFor(subject:Subject,raw:unknown):Promise<FinanceWrite>{
    if(process.env.NODE_ENV==="production"||!subjectIdentity(subject))return deny("forbidden");
    let command:FinanceCommand;
    try{command=parseFinanceCommand(raw);}catch{return deny("invalid_input");}
    try{
      return await this.withOwner<FinanceWrite>(subject,financeScopes[1],"finance_post",async(tx,owner,source)=>{
        // Global owner/key lock already held by withOwner. Legacy journal's
        // distinct namespace can race; uniqueness aborts the entire transaction.
        const hash=digest(financeCommandCanonicalBytes(command));
        const saved=(await tx.query<{payload:unknown;result:unknown}>(
          "SELECT payload,result FROM receipts WHERE owner_id=$1 AND key=$2",[owner,command.key])).rows[0];
        if(saved){
          if(saved.payload!==hash)return deny("key_conflict");
          const receipt=receiptResult(saved.result),event=await readEvent(tx,owner,receipt.event_id);
          if(!event||event.version!==receipt.version||event.command.key!==command.key||
            digest(financeCommandCanonicalBytes(event.command))!==hash)throw Error("Finance receipt does not match event");
          return {status:"replay",event};
        }
        const current=await revision(tx,owner);
        if(command.version!==current)return deny("stale");
        if(current===MAX_VERSION)return deny("version_exhausted");
        const id=randomUUID();
        // Clock only from trusted construction, sampled once after owner lock.
        const time=this.sampleClock(owner);
        if(!time)return deny("invalid_context");
        const p=await plan(tx,owner,command,id,time.today);
        if(typeof p==="string")return deny(p);
        if(command.action==="open_account"){
          await tx.query("INSERT INTO finance_accounts(owner_id,id,currency,opened_day,initial_name) VALUES($1,$2,$3,$4,$5)",[owner,id,command.currency,command.day,command.name]);
        }
        const ownPlan=(key:keyof Plan)=>Object.hasOwn(p,key)?p[key]??null:null;
        await tx.query(`INSERT INTO finance_events(owner_id,id,version,request_key,day,recorded_at,source,action,
          account_id,currency,counter_account_id,counter_currency,related_id,related_action,name,amount_minor,counter_minor,fee_minor,memo,reason)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
          [owner,id,current+1,command.key,effectiveDay(command,time.today),time.recorded_at,source,command.action,
            ownPlan("account_id"),ownPlan("currency"),ownPlan("counter_account_id"),ownPlan("counter_currency"),
            ownPlan("related_id"),ownPlan("related_action"),...writeFields(command)]);
        await tx.query(`INSERT INTO finance_postings(owner_id,event_id,leg,account_id,currency,delta_minor,kind)
          SELECT e.owner_id,e.id,p.leg,p.account_id,p.currency,p.delta_minor,p.kind FROM finance_events e
          CROSS JOIN LATERAL finance_expected_postings(e) p WHERE e.owner_id=$1 AND e.id=$2`,[owner,id]);
        await tx.query("INSERT INTO receipts(owner_id,key,payload,result) VALUES($1,$2,$3::jsonb,$4::jsonb)",
          [owner,command.key,JSON.stringify(hash),JSON.stringify(Object.assign(Object.create(null),{type:"finance_ledger.v1",event_id:id,version:current+1}))]);
        const event=await readEvent(tx,owner,id);
        if(!event||digest(financeCommandCanonicalBytes(event.command))!==hash)throw Error("Finance event reconstruction mismatch");
        // Deferred DB posting-set and receipt checks before COMMIT. Any
        // failure rolls back account, event, every leg, receipt and revision.
        return {status:"accepted",event};
      },command);
    }catch(error){if(receiptCollision(error))return deny("key_conflict");throw error;}
  }

  async accounts(owner:string,input:unknown={}):Promise<Read<{accounts:AccountBalance[];more:boolean;next?:string}>>{
    return typeof owner==="string"?this.accountsFor(owner,input):deny("forbidden");
  }
  async mcpAccounts(actor:Actor,input:unknown={}):Promise<Read<{accounts:AccountBalance[];more:boolean;next?:string}>>{
    return actor&&typeof actor==="object"?this.accountsFor(actor,input):deny("forbidden");
  }
  private async accountsFor(subject:Subject,input:unknown):Promise<Read<{accounts:AccountBalance[];more:boolean;next?:string}>>{
    if(process.env.NODE_ENV==="production"||!subjectIdentity(subject))return deny("forbidden");
    const page=accountPage(input);if(!page)return deny("invalid_input");
    return this.withOwner<FinanceRead<{accounts:AccountBalance[];more:boolean;next?:string}>>(subject,financeScopes[0],"finance_accounts",async(tx,owner)=>{
      const version=await revision(tx,owner);
      const rows=(await tx.query<AccountBalance>(`WITH page AS MATERIALIZED (
        SELECT id,owner_id,currency,opened_day,initial_name FROM finance_accounts
        WHERE owner_id=$1 AND ($2::uuid IS NULL OR id>$2::uuid) AND ($3::date IS NULL OR opened_day<=$3::date)
        ORDER BY id LIMIT $4
      ) SELECT a.id,coalesce(rename.name,a.initial_name) AS name,a.currency,a.opened_day::text,
        coalesce(lifecycle.action='archive_account',false) AS archived,
        (SELECT coalesce(sum(p.delta_minor),0)::text FROM finance_postings p JOIN finance_events e ON e.owner_id=p.owner_id AND e.id=p.event_id
         WHERE p.owner_id=a.owner_id AND p.account_id=a.id AND ($3::date IS NULL OR e.day<=$3::date)) AS balance_minor
      FROM page a
      LEFT JOIN LATERAL(SELECT name FROM finance_events WHERE owner_id=a.owner_id AND account_id=a.id AND action='rename_account' AND ($3::date IS NULL OR day<=$3::date) ORDER BY version DESC LIMIT 1) rename ON true
      LEFT JOIN LATERAL(SELECT action FROM finance_events WHERE owner_id=a.owner_id AND account_id=a.id AND action IN ('archive_account','reopen_account') AND ($3::date IS NULL OR day<=$3::date) ORDER BY version DESC LIMIT 1) lifecycle ON true
      ORDER BY a.id`,[owner,page.after_id??null,page.through??null,page.limit+1])).rows;
      const accounts=rows.slice(0,page.limit),more=rows.length>page.limit;
      return {status:"ok",version,accounts,more,...(more?{next:accounts.at(-1)!.id}:{})};
    });
  }
  async events(owner:string,input:unknown={}):Promise<Read<{events:FinanceEvent[];more:boolean;next?:number}>>{
    return typeof owner==="string"?this.eventsFor(owner,input):deny("forbidden");
  }
  async mcpEvents(actor:Actor,input:unknown={}):Promise<Read<{events:FinanceEvent[];more:boolean;next?:number}>>{
    return actor&&typeof actor==="object"?this.eventsFor(actor,input):deny("forbidden");
  }
  private async eventsFor(subject:Subject,input:unknown):Promise<Read<{events:FinanceEvent[];more:boolean;next?:number}>>{
    if(process.env.NODE_ENV==="production"||!subjectIdentity(subject))return deny("forbidden");
    const page=eventPage(input);if(!page)return deny("invalid_input");
    return this.withOwner<FinanceRead<{events:FinanceEvent[];more:boolean;next?:number}>>(subject,financeScopes[0],"finance_events",async(tx,owner)=>{
      const version=await revision(tx,owner);
      const rows=(await tx.query<EventRow>(`SELECT ${eventColumns} FROM finance_events WHERE owner_id=$1 AND version>$2 ORDER BY version LIMIT $3`,[owner,page.after_version,page.limit+1])).rows;
      const slice=rows.slice(0,page.limit),more=rows.length>page.limit;
      const legs=await getLegs(tx,owner,slice.map(e=>e.id));
      const byId=new Map<string,Leg[]>();
      for(const p of legs){const list=byId.get(p.event_id)??[];list.push(p);byId.set(p.event_id,list);}
      const events=slice.map(e=>eventResult(e,byId.get(e.id)??[]));
      return {status:"ok",version,events,more,...(more?{next:events.at(-1)!.version}:{})};
    });
  }
  async summary(owner:string,input:unknown):Promise<Read<{summary:CurrencySummary[]}>>{
    return typeof owner==="string"?this.summaryFor(owner,input):deny("forbidden");
  }
  async mcpSummary(actor:Actor,input:unknown):Promise<Read<{summary:CurrencySummary[]}>>{
    return actor&&typeof actor==="object"?this.summaryFor(actor,input):deny("forbidden");
  }
  private async summaryFor(subject:Subject,input:unknown):Promise<Read<{summary:CurrencySummary[]}>>{
    if(process.env.NODE_ENV==="production"||!subjectIdentity(subject))return deny("forbidden");
    const range=summaryRange(input);if(!range)return deny("invalid_input");
    return this.withOwner<FinanceRead<{summary:CurrencySummary[]}>>(subject,financeScopes[0],"finance_summary",async(tx,owner)=>{
      const version=await revision(tx,owner);
      // At most nine currencies * eight classes; SQL numeric SUM is exact.
      const rows=(await tx.query<{currency:Currency;kind:PostingClass;amount:string}>(`SELECT p.currency,p.kind,sum(p.delta_minor)::text AS amount
       FROM finance_events e JOIN finance_postings p ON p.owner_id=e.owner_id AND p.event_id=e.id
       WHERE e.owner_id=$1 AND e.day BETWEEN $2::date AND $3::date GROUP BY p.currency,p.kind`,[owner,range.from,range.through])).rows;
      const totals=new Map<Currency,Map<PostingClass,bigint>>();
      for(const row of rows){const m=totals.get(row.currency)??new Map();m.set(row.kind,BigInt(row.amount));totals.set(row.currency,m);}
      const summary=[...totals].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([currency,row])=>{
        if(!Object.hasOwn(currencyDigits,currency))throw Error("Invalid finance currency");
        const get=(kind:PostingClass)=>row.get(kind)??0n;
        const expense=-(get("expense")+get("fee")+get("refund")),operating=get("income")-expense;
        return {currency,opening_minor:get("opening").toString(),income_minor:get("income").toString(),expense_minor:expense.toString(),
          refund_minor:get("refund").toString(),fee_minor:(-get("fee")).toString(),correction_minor:get("correction").toString(),
          transfer_in_minor:get("transfer_in").toString(),transfer_out_minor:(-get("transfer_out")).toString(),
          operating_minor:operating.toString(),cash_change_minor:(get("opening")+get("correction")+operating+get("transfer_in")+get("transfer_out")).toString()};
      });
      return {status:"ok",version,summary};
    });
  }
  async context(owner:string):Promise<Read<{today:string}>>{
    return typeof owner==="string"?this.contextFor(owner):deny("forbidden");
  }
  async mcpContext(actor:Actor):Promise<Read<{today:string}>>{
    return actor&&typeof actor==="object"?this.contextFor(actor):deny("forbidden");
  }
  private async contextFor(subject:Subject):Promise<Read<{today:string}>>{
    return this.withOwner<Read<{today:string}>>(subject,financeScopes[0],"finance_clock",async(tx,owner)=>{
      const time=this.sampleClock(owner);
      if(!time)return deny("invalid_context");
      return {status:"ok",version:await revision(tx,owner),today:time.today};
    });
  }
}

function subjectIdentity(subject:Subject):{owner:string;actor?:Actor}|undefined{
  if(typeof subject==="string")return validId(subject)?{owner:subject}:undefined;
  const r=ownRecord(subject,["owner","client","grant","permissions"]);
  if(!r||!["owner","client","grant","permissions"].every(k=>Object.hasOwn(r,k)))return;
  if(!validId(r.owner)||typeof r.client!=="string"||!r.client.length||r.client.length>256||
     typeof r.grant!=="string"||!r.grant.length||r.grant.length>512||
     !Array.isArray(r.permissions)||r.permissions.length>64)return;
  // Actual verified-token scopes are dense strings; inherited or accessor
  // entries cannot supply an extra permission even to the internal SDK.
  if(Reflect.ownKeys(r.permissions).length!==r.permissions.length+1)return;
  const permissions:string[]=[];
  for(let i=0;i<r.permissions.length;i++){
    const d=Object.getOwnPropertyDescriptor(r.permissions,String(i));
    if(!d||!Object.hasOwn(d,"value")||typeof d.value!=="string")return;
    permissions.push(d.value);
  }
  return {owner:r.owner,actor:{owner:r.owner,client:r.client,grant:r.grant,permissions}};
}
/** Internal registrar receives a trusted actor; validate/copy scope claims. */
export function financeActor(actor:Actor):Actor|undefined{
  return actor&&typeof actor==="object"?subjectIdentity(actor)?.actor:undefined;
}
function ownRecord(value:unknown,keys:readonly string[]) {
  if(!value||typeof value!=="object"||![null,Object.prototype].includes(Object.getPrototypeOf(value)))return;
  for(const key of Reflect.ownKeys(value))if(typeof key!=="string"||!keys.includes(key)||!Object.hasOwn(Object.getOwnPropertyDescriptor(value,key)!,"value"))return;
  return value as Record<string,unknown>;
}
function pageLimit(v:Record<string,unknown>) {
  const limit=Object.hasOwn(v,"limit")?v.limit:30;
  return typeof limit==="number"&&Number.isInteger(limit)&&limit>=1&&limit<=MAX_PAGE?limit:undefined;
}
function accountPage(input:unknown) {
  const v=ownRecord(input,["after_id","through","limit"]);if(!v)return;
  const limit=pageLimit(v);if(limit===undefined)return;
  const result:{limit:number;after_id?:string;through?:string}=Object.assign(Object.create(null),{limit});
  if(Object.hasOwn(v,"after_id")){if(!validId(v.after_id))return;result.after_id=v.after_id;}
  if(Object.hasOwn(v,"through")){try{result.through=localFinanceDay(v.through);}catch{return;}}
  return result;
}
function eventPage(input:unknown){
  const v=ownRecord(input,["after_version","limit"]);if(!v)return;
  const limit=pageLimit(v);if(limit===undefined)return;
  const after_version=Object.hasOwn(v,"after_version")?v.after_version:0;
  if(typeof after_version!=="number"||!Number.isInteger(after_version)||after_version<0||after_version>MAX_VERSION||Object.is(after_version,-0))return;
  return {limit,after_version};
}
function summaryRange(input:unknown) {
  const v=ownRecord(input,["from","through"]);if(!v||!Object.hasOwn(v,"from")||!Object.hasOwn(v,"through"))return;
  try{
    const from=localFinanceDay(v.from),through=localFinanceDay(v.through);
    if(from>through||(Date.parse(through)-Date.parse(from))/86400000>365)return;
    return {from,through};
  }catch{return;}
}
