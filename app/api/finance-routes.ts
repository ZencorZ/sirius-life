import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Database } from "./database";
import { identity } from "./auth";
import { FinanceService, devFinanceClock, devFinanceTimeZone } from "./finance-service";
import type { LedgerError } from "../contracts/finance-ledger";

function resultStatus(status:"ok"|"accepted"|"replay"|LedgerError) {
  switch(status) {
    case "ok":case "accepted":case "replay":return 200;
    case "invalid_input":return 400;
    case "forbidden":return 403;
    case "not_found":return 404;
    case "invalid_context":return 503;
    default:return 409;
  }
}
function send<T extends {status:"ok"|"accepted"|"replay"|LedgerError}>(res:FastifyReply,result:T) {
  return res.code(resultStatus(result.status)).send(result);
}
function queryInput(raw:unknown) {
  if(!raw||typeof raw!=="object"||![null,Object.prototype].includes(Object.getPrototypeOf(raw)))return;
  const descriptor=Object.getOwnPropertyDescriptor(raw,"action");
  if(!descriptor||!Object.hasOwn(descriptor,"value"))return;
  const action=descriptor.value;
  if(action!=="accounts"&&action!=="events"&&action!=="summary")return;
  const keys=action==="accounts"?["after_id","through","limit"]:
    action==="events"?["after_version","limit"]:["from","through"];
  const values=Object.create(null) as Record<string,unknown>;
  for(const key of Reflect.ownKeys(raw)){
    if(typeof key!=="string"||(key!=="action"&&!keys.includes(key)))return;
    const d=Object.getOwnPropertyDescriptor(raw,key)!;
    if(!Object.hasOwn(d,"value"))return;
    if(key!=="action")values[key]=d.value;
  }
  return {action,values};
}

/** DEV JSON endpoints only. Global server policy supplies same-origin, CSRF,
 * cookie/session and no-store handling; each endpoint rechecks SID. */
export function financeRoutes(app:FastifyInstance,db:Database) {
  if(process.env.NODE_ENV==="production")return;
  const service=new FinanceService(db,devFinanceClock);
  async function current(req:FastifyRequest,res:FastifyReply) {
    res.header("Cache-Control","no-store");
    const me=await identity(db,req);
    if(!me||req.headers["x-session-id"]!==me.sid){
      res.code(401).send();
      return;
    }
    return me.id;
  }
  app.post("/api/finance",async(req,res)=>{
    const owner=await current(req,res);if(!owner)return;
    return send(res,await service.write(owner,req.body));
  });
  app.post("/api/finance/query",async(req,res)=>{
    const owner=await current(req,res);if(!owner)return;
    const input=queryInput(req.body);
    if(!input)return send(res,{status:"invalid_input"});
    switch(input.action){
      case "accounts":return send(res,await service.accounts(owner,input.values));
      case "events":return send(res,await service.events(owner,input.values));
      case "summary":return send(res,await service.summary(owner,input.values));
    }
  });
  app.get("/api/finance/clock",async(req,res)=>{
    const owner=await current(req,res);if(!owner)return;
    const result=await service.context(owner);
    return send(res,result.status==="ok"?{...result,time_zone:devFinanceTimeZone}:result);
  });
}
