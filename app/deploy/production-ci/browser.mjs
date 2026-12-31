// Real HTTPS via isolated Caddy and edge. Synthetic only, no raw error or credentials in logs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { X509Certificate, createHash, randomBytes, randomUUID } from "node:crypto";
import { request } from "node:https";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
const origin="https://life.example.test";
let ca,pin,input,browser,step="tls certificate";
function safeError(name,error) {
 const code=typeof error?.code==="string" && /^(?:ERR_(?:SSL|TLS)_[A-Z0-9_]{1,60}|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|CERT_HAS_EXPIRED|CERT_NOT_YET_VALID|DEPTH_ZERO_SELF_SIGNED_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT_LOCALLY|SELF_SIGNED_CERT_IN_CHAIN|PROBE_TIMEOUT|PROBE_TOO_LARGE|PROBE_ABORTED)$/.test(error.code)?error.code:"OTHER";
 console.log("QA tls error "+name+" code="+code);
}
function reportProbe(name,r) {
 const h=r?.headers??{};
 const cc=h["cache-control"];
 const cache=cc==="no-store"?"no-store":cc==="public, max-age=0"?"public-max-age-0":cc===undefined?"missing":"other";
 const b=v=>v?1:0;
 const status=Number.isInteger(r?.status)&&r.status>=100&&r.status<=599?r.status:0;
 const bytes=Number.isInteger(r?.bytes)&&r.bytes>=0&&r.bytes<=65536?r.bytes:0;
 console.log("QA probe "+name+" status="+status+" bytes="+bytes+" hsts="+b(h["strict-transport-security"]==="max-age=31536000")+" cache="+cache+" csp="+b(h["content-security-policy"]==="frame-ancestors 'none'")+" cookie="+b(h["set-cookie"]!==undefined)+" proof="+b(h["x-life-proxy"]!==undefined)+" cors="+b(h["access-control-allow-origin"]!==undefined));
 return r;
}
function probe(path="/",options={},body) {
 return new Promise((resolve,reject)=>{
  const req=request(origin+path,{ca,timeout:5000,...options},res=>{
   let bytes=0;
   res.on("data",chunk=>{bytes+=chunk.length;if(bytes>65536)req.destroy(Object.assign(Error("Probe response exceeds bound"),{code:"PROBE_TOO_LARGE"}));});
   res.once("end",()=>resolve({status:res.statusCode,headers:res.headers,bytes}));
   res.once("error",reject);
   res.once("aborted",()=>reject(Object.assign(Error("Probe aborted"),{code:"PROBE_ABORTED"})));
  });
  req.once("error",reject);req.once("timeout",()=>req.destroy(Object.assign(Error("Probe timeout"),{code:"PROBE_TIMEOUT"})));req.end(body);
 });
}
async function observed(name,path="/",options={},body) {
 try {return reportProbe(name,await probe(path,options,body));}
 catch(error){safeError(name,error);throw error;}
}
function assertLifeRoot(r) {
 assert.equal(r?.status,200);
 assert(r.bytes>0);
 assert.equal(r.headers["strict-transport-security"],"max-age=31536000");
 assert.equal(r.headers["cache-control"],"no-store");
 assert.equal(r.headers["content-security-policy"],"frame-ancestors 'none'");
 assert(!r.headers["x-life-proxy"] && !r.headers["access-control-allow-origin"]);
}
// One UI-driven registration submission, with bounded fixed-shape evidence only.
// Never retry a POST: the database may have committed even if the reply was lost.
async function registerOnce(page,i,login) {
 const deadline=performance.now()+20000;
 const remaining=()=>Math.max(1,Math.floor(deadline-performance.now()));
 const account=page.getByText(login+" · Сеансы");
 const evidence={posts:0,responses:0,status:0,csrf:0,me:0,failures:0,transport:"none",cookie:0,session:0};
 const boundedCount=n=>Math.min(9,n);
 const responseStatus=r=>Number.isInteger(r.status())&&r.status()>=100&&r.status()<=599?r.status():0;
 function routeKind(req) {
  const url=req.url(),method=req.method();
  if(method==="POST"&&url===origin+"/api/auth/register")return "register";
  if(method==="GET"&&url===origin+"/api/auth/csrf")return "csrf";
  if(method==="GET"&&url===origin+"/api/auth/me")return "me";
 }
 const failureKinds=new Map([["net::ERR_CONNECTION_RESET","reset"],["net::ERR_CONNECTION_CLOSED","closed"],["net::ERR_EMPTY_RESPONSE","empty"],["net::ERR_HTTP2_PROTOCOL_ERROR","http2"],["net::ERR_TIMED_OUT","timeout"],["net::ERR_ABORTED","aborted"],["net::ERR_FAILED","failed"]]);
 const onRequest=req=>{if(routeKind(req)==="register")evidence.posts=boundedCount(evidence.posts+1);};
 const onResponse=res=>{
  const kind=routeKind(res.request());
  if(kind==="register"){evidence.responses=boundedCount(evidence.responses+1);evidence.status=responseStatus(res);}
  else if(kind==="csrf"||kind==="me")evidence[kind]=responseStatus(res);
 };
 const onFailed=req=>{
  if(routeKind(req)){
   evidence.failures=boundedCount(evidence.failures+1);
   evidence.transport=failureKinds.get(req.failure()?.errorText)??"other";
  }
 };
 page.on("request",onRequest);page.on("response",onResponse);page.on("requestfailed",onFailed);
 try {
  step="register "+i+" single submit";
  const [response]=await Promise.all([
   page.waitForResponse(r=>routeKind(r.request())==="register",{timeout:remaining()}),
   page.getByRole("button",{name:"Создать аккаунт",exact:true}).click({timeout:remaining()}),
  ]);
  step="register "+i+" response";
  assert.equal(response.status(),204);
  assert.equal(evidence.posts,1);assert.equal(evidence.responses,1);
  step="register "+i+" account session";
  await account.waitFor({timeout:remaining()});
  const cookie=(await page.context().cookies()).find(c=>c.name==="__Host-life");
  assert(cookie?.secure && cookie.httpOnly && cookie.sameSite==="Strict" && cookie.path==="/" && cookie.domain==="life.example.test");
  evidence.session=1;
  assert.equal(evidence.posts,1);assert.equal(evidence.responses,1);
 } finally {
  page.off("request",onRequest);page.off("response",onResponse);page.off("requestfailed",onFailed);
  let alert="unavailable";
  try {
   const diagnostic=await Promise.race([ (async()=>{
    const cookie=(await page.context().cookies()).find(c=>c.name==="__Host-life");
    const alert=await page.evaluate(()=>{
    const node=document.querySelector('[role="alert"]');
    if(!node)return "none";
    switch(node.textContent){
     case "Слишком много попыток. Повторите позже.":return "rate";
     case "Не удалось выполнить действие. Проверьте данные и повторите.":return "rejected";
     case "Нет связи с сервером. Повторите попытку.":return "network";
     case "Не удалось проверить сеанс. Обновите страницу.":return "session";
     default:return "other";
    }
    });
    return {cookie:cookie?1:0,alert};
   })(),delay(1000).then(()=>null)]);
   if(diagnostic){evidence.cookie=diagnostic.cookie;alert=diagnostic.alert;}
  } catch { /* fixed unavailable diagnostic only */ }
  console.log("QA register i="+i+" posts="+evidence.posts+" responses="+evidence.responses+" status="+evidence.status+" csrf="+evidence.csrf+" me="+evidence.me+" failures="+evidence.failures+" transport="+evidence.transport+" cookie="+evidence.cookie+" session="+evidence.session+" alert="+alert);
 }
}
try {
 ca=readFileSync("/run/life-caddy/certificate");
 const certificate=new X509Certificate(ca);
 assert.equal(certificate.checkHost("life.example.test"),"life.example.test");
 assert(Date.parse(certificate.validFrom)<=Date.now() && Date.now()<Date.parse(certificate.validTo));
 pin=createHash("sha256").update(certificate.publicKey.export({type:"spki",format:"der"})).digest("base64");
 step="synthetic input";
 input=readFileSync(0,"utf8").trim().split("\n");
 assert(input.length===4 && /^qa_[a-f0-9]{16}_a$/.test(input[0]) && /^qa_[a-f0-9]{16}_b$/.test(input[2]) && /^[A-Za-z0-9_-]{43}$/.test(input[1]) && /^[A-Za-z0-9_-]{43}$/.test(input[3]));
 step="tls canonical root readiness";
 let root,lastError;
 for(let i=0;i<30;i++) {
  try{root=await probe();lastError=undefined;}catch(error){root=null;lastError=error;}
  if(root?.status===200) break;
  await delay(500);
 }
 if(lastError)safeError("canonical-root",lastError);
 reportProbe("canonical-root",root);
 assert.equal(root?.status,200);
 step="tls root security headers";
 assertLifeRoot(root);
 step="tls internal routes";
 for(const [name,path] of [["health-live","/health/live"],["health-ready","/health/ready"],["admin","/admin"],["api-admin","/api/admin"],["api-access","/api/access"],["mcp","/mcp"]])
  assert.equal((await observed(name,path)).status,404);
 // Distinguish invalid TLS SNI from a valid TLS connection with an unmatched Host.
 // Caddy may give an unmatched host an empty HTTP 200 instead of a site-local 403.
 // In every case it must not provide the Life body, backend CSP, cookies or proof.
 step="tls wrong SNI";
 await assert.rejects(observed("wrong-sni","/",{servername:"wrong.example.test"}));
 // Control request after the rejected handshake ensures the verified TLS site is still reachable.
 assertLifeRoot(await observed("canonical-after-sni"));
 step="tls wrong Host";
 for(const [name,path] of [["wrong-host-root","/"],["wrong-host-auth","/api/auth/me"]]) {
  const wrong=await observed(name,path,{servername:"life.example.test",headers:{host:"wrong.example.test"}});
  assert([403,421].includes(wrong.status)||(wrong.status===200 && wrong.bytes===0));
  assert(!wrong.headers["set-cookie"] && !wrong.headers["content-security-policy"] && !wrong.headers["x-life-proxy"] && !wrong.headers["access-control-allow-origin"]);
 }
 step="tls origin negatives";
 assert.equal((await observed("wrong-origin-get","/",{headers:{origin:"https://wrong.example.test"}})).status,403);
 for(const [name,headers] of [["missing-origin-post",{}],["wrong-origin-post",{origin:"https://wrong.example.test"}]])
  assert.equal((await observed(name,"/api/auth/login",{method:"POST",headers:{"content-type":"application/json",...headers}},"{}")).status,403);
 step="tls duplicate cookie";
 assert.equal((await observed("duplicate-cookie","/",{headers:{cookie:"__Host-life=a; __Host-life=b"}})).status,403);
 step="tls excessive body";
 const excessive="x".repeat(33000);
 assert([403,413].includes((await observed("excessive-body","/api/auth/login",{method:"POST",headers:{origin,"content-type":"application/json","content-length":Buffer.byteLength(excessive)}},excessive)).status));
 step="tls spoofed forwarding";
 const spoof=await observed("spoofed-forwarding","/",{headers:{"x-forwarded-host":"wrong.example.test","x-forwarded-for":"192.0.2.123","x-forwarded-proto":"http","x-life-proxy":"fake","forwarded":"for=192.0.2.123","x-real-ip":"192.0.2.123"}});
 assertLifeRoot(spoof);
 console.log("PROD_TLS_PROBES_PASS");

 step="browser launch";
 browser=await chromium.launch({args:["--ignore-certificate-errors-spki-list="+pin]});
 async function make(i) {
  const page=await browser.newPage();
  page.setDefaultTimeout(20000);
  await page.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  await page.goto(origin);
  const login=input[2*i],token=input[2*i+1],password=randomBytes(32).toString("base64url");
  async function call(path,body,options={}) {
   return page.evaluate(async({path,body,options})=>{
    const headers={...options.headers};
    if(options.sid)headers["x-session-id"]=options.sid;
    if(body!==undefined){
      headers["content-type"]="application/json";
      if(options.csrf!==false){
       const csrf=await fetch("/api/auth/csrf",{cache:"no-store",signal:AbortSignal.timeout(6000)});
       if(csrf.status!==200)throw Error("CSRF endpoint unavailable");
       const token=(await csrf.json()).token;
       if(typeof token!=="string"||!token)throw Error("CSRF token unavailable");
       headers["x-csrf-token"]=token;
      }
      if(options.key)headers["idempotency-key"]=options.key;
    }
    const r=await fetch(path,{method:body===undefined?"GET":"POST",headers,body:body===undefined?undefined:JSON.stringify(body),cache:"no-store",signal:AbortSignal.timeout(6000)});
    return {status:r.status,body:r.ok && r.status!==204 && r.headers.get("content-type")?.includes("json")?await r.json():null};
   },{path,body,options});
  }
  if(i===0){
   step="invite negatives";
   assert.equal((await call("/api/auth/register",{login:"uninvited_qa",password,token:randomBytes(32).toString("base64url")},{headers:{"x-forwarded-for":"192.0.2.123"}})).status,400);
   assert.equal((await call("/api/auth/register",{login:"wrong_qa",password,token})).status,400);
   assert.equal((await call("/api/auth/register",{login,password,token},{csrf:false})).status,403);
  }
  step="register "+i+" read-only preflight";
  assert.equal((await call("/api/auth/me")).status,401);
  step="register "+i+" form";
  await page.getByText("По приглашению").click();
  await page.getByLabel("Код приглашения").fill(token);
  const click=name=>page.getByRole("button",{name,exact:true}).click();
  await page.getByLabel("Логин").fill(login);
  await page.getByLabel("Пароль",{exact:true}).fill(password);
  assert.equal(await page.locator("form").evaluate(form=>form.checkValidity()),true);
  await registerOnce(page,i,login);
  await click("Выйти");
  await page.getByLabel("Логин").fill(login);
  await page.getByLabel("Пароль",{exact:true}).fill(password);
  await click("Войти");
  await page.getByText(login+" · Сеансы").waitFor();
  const me=await call("/api/auth/me");
  assert.equal(me.status,200);assert.equal(me.body.login,login);assert.equal(me.body.showAccess,false);
  const cookie=(await page.context().cookies()).find(c=>c.name==="__Host-life");
  assert(cookie?.secure && cookie.httpOnly && cookie.sameSite==="Strict" && cookie.path==="/" && cookie.domain==="life.example.test");
  // An old dev cookie carrying the exact opaque current value must not authenticate.
  if(i===0){
    const isolated=await browser.newPage();await isolated.context().addCookies([{name:"life_local",value:cookie.value,url:origin}]);
    await isolated.goto(origin);
    assert.equal(await isolated.evaluate(async()=> (await fetch("/api/auth/me")).status),401);
    await isolated.close();
    assert.equal((await call("/api/auth/register",{login,password,token})).status,400);
  }
  return {page,cookie,sid:me.body.sid, call:(path,body,options={})=>call(path,body,{sid:me.body.sid,...options})};
 }
 const a=await make(0),b=await make(1);
 step="task journal inbox isolation";
 const task={action:"create",title:"Synthetic production QA",day:"2026-01-02",show_on_calendar:true};
 const key=randomUUID();
 assert.equal((await a.call("/api/tasks",task,{key,csrf:false})).status,403);
 const created=await a.call("/api/tasks",task,{key});assert.equal(created.status,200);
 const tasks=(await a.call("/api/tasks")).body;assert.equal(tasks.length,1);
 assert.deepEqual(created.body,{id:tasks[0].id,version:tasks[0].version});
 assert.deepEqual((await b.call("/api/tasks")).body,[]);
 assert.equal((await b.call("/api/tasks",{action:"delete",id:tasks[0].id,version:tasks[0].version},{key:randomUUID()})).status,404);
 const journal={action:"create",day:"2026-01-02",text:"Synthetic QA diary",key:randomUUID(),mark:{mood:4,moodVersion:0}};
 assert.equal((await a.call("/api/journal",journal)).status,200);
 const diary=(await a.call("/api/journal")).body;
 assert.equal(diary.entries.length,1);assert.equal(diary.marks[0].mood,4);
 assert.deepEqual((await b.call("/api/journal")).body.entries,[]);
 assert.equal((await b.call("/api/journal",{action:"edit",id:diary.entries[0].id,day:journal.day,version:1,key:randomUUID(),text:"denied"})).status,404);
 const inbox={action:"create",text:"Synthetic QA inbox",key:randomUUID()};
 const added=await a.call("/api/inbox",inbox);assert.equal(added.status,200);
 assert.equal((await a.call("/api/inbox",inbox)).body.id,added.body.id);
 assert.deepEqual((await b.call("/api/inbox")).body,[]);
 assert.equal((await b.call("/api/inbox",{action:"route_task",id:added.body.id,version:1,key:randomUUID(),day:journal.day,title:"denied",show_on_calendar:true})).status,404);
 step="session revoke";
 assert.equal((await b.call("/api/auth/logout-all",{})).status,204);
 await b.page.context().addCookies([b.cookie]);
 assert.equal((await b.call("/api/tasks")).status,401);
 // The host will not start the stopped web container until the browser has
 // independently observed the outage. The edge can take 15-20s to return a
 // gateway response or close the stream, so only these read-only restart
 // probes get a 25s maximum, still bounded by the 30s/60s phase deadlines.
 const unavailable=new Set([502,503,504]);
 const disconnectCodes=new Map([
  ["net::ERR_CONNECTION_RESET","connection-reset"],
  ["net::ERR_CONNECTION_CLOSED","connection-closed"],
  ["net::ERR_EMPTY_RESPONSE","empty-response"],
  ["net::ERR_HTTP2_PROTOCOL_ERROR","http2-protocol"],
 ]);
 let probeNumber=0;
 function sameTasks(r) {
  assert.equal(r.status,200);
  assert.deepEqual(r.body,tasks);
 }
 async function restartRead(phase,budget) {
  const path="/api/tasks?ci_restart_probe="+(++probeNumber);
  const url=origin+path;
  const failures=[];
  const capture=req=>{
   if(req.method()==="GET"&&req.url()===url)
    failures.push(req.failure()?.errorText);
  };
  const started=performance.now();
  a.page.on("requestfailed",capture);
  let r;
  try {
   r=await a.page.evaluate(async({path,sid,budget})=>{
    let response;
    try {
     response=await fetch(path,{headers:{"x-session-id":sid},cache:"no-store",signal:AbortSignal.timeout(budget)});
    } catch(error) {
     return {status:0,body:null,cache:false,errorKind:error?.name==="TimeoutError"?"client-timeout":error?.name==="AbortError"?"client-abort":error?.name==="TypeError"?"network":"other"};
    }
    // Parsing/reading an invalid or interrupted successful response is an
    // assertion failure, never an outage classification.
    let body=null,empty=false;
    if(response.ok&&response.headers.get("content-type")?.includes("json"))body=await response.json();
    else if([502,503,504].includes(response.status)){
     // A gateway error must be empty; read only its first chunk, not an
     // unbounded response body. Unexpected data fails closed below.
     const reader=response.body?.getReader();
     if(!reader)empty=true;
     else {const chunk=await reader.read();empty=chunk.done;if(!empty)void reader.cancel().catch(()=>{});}
    }
    return {status:response.status,body,empty,cache:response.headers.get("cache-control")==="no-store",safe:!response.headers.has("x-life-proxy")&&!response.headers.has("access-control-allow-origin"),errorKind:"none"};
   },{path,sid:a.sid,budget});
   if(r.errorKind==="network"&&failures.length===0)await delay(100);
  } finally { a.page.off("requestfailed",capture); }
  assert(Number.isInteger(r.status)&&r.status>=0&&r.status<=599&&(r.status===0||r.status>=100));
  let transport;
  if(r.errorKind==="network"&&r.status===0)transport=failures.length===1?disconnectCodes.get(failures[0])??"unknown-network":"unknown-network";
  else if(["client-timeout","client-abort","other"].includes(r.errorKind)&&r.status===0)transport=r.errorKind;
  else if(r.errorKind==="none"&&r.status>=100&&failures.length===0)transport="none";
  else transport="inconsistent";
  const elapsed=Math.round(performance.now()-started);
  assert(Number.isInteger(elapsed)&&elapsed>=0);
  console.log("QA restart read phase="+phase+" status="+r.status+" transport="+transport+" elapsed_ms="+elapsed);
  assert(transport==="none"||[...disconnectCodes.values()].includes(transport));
  return {...r,transport};
 }
 // An independent fresh CA-validated HTTP/1.1 TLS client reuses only this
 // synthetic browser's verified credentials. It must see the same exact
 // authenticated task snapshot before stop; no browser-specific timeout can
 // substitute for a real bounded outage through the actual proxy.
 let directProbeNumber=0;
 function directRestartRead(phase,budget) {
  const path="/api/tasks?ci_restart_direct="+(++directProbeNumber);
  assert(typeof a.cookie.value==="string"&&/^[A-Za-z0-9_-]{43}$/.test(a.cookie.value));
  assert(typeof a.sid==="string"&&a.sid.length>0);
  const started=performance.now();
  return new Promise(resolve=>{
   let timer,finished=false,headersSeen=false;
   function finish(r) {
    if(finished)return;
    finished=true;clearTimeout(timer);
    const elapsed=Math.round(performance.now()-started);
    console.log("QA restart direct phase="+phase+" status="+r.status+" transport="+r.transport+" elapsed_ms="+elapsed);
    resolve(r);
   }
   const req=request(origin+path,{ca,servername:"life.example.test",rejectUnauthorized:true,agent:false,method:"GET",headers:{cookie:"__Host-life="+a.cookie.value,"x-session-id":a.sid,accept:"application/json","cache-control":"no-store"}},res=>{
    headersSeen=true;
    const chunks=[];let size=0;
    const invalid=()=>finish({status:0,body:null,cache:false,transport:"invalid-response"});
    res.on("data",chunk=>{size+=chunk.length;if(size>65536){invalid();req.destroy();}else chunks.push(chunk);});
    res.once("error",invalid);res.once("aborted",invalid);
    res.once("end",()=>{
     const status=res.statusCode??0;
     if(!Number.isInteger(status)||status<100||status>599){invalid();return;}
     let body=null;
     if(status===200){
      try{assert(res.headers["content-type"]?.includes("application/json"));body=JSON.parse(Buffer.concat(chunks).toString("utf8"));}
      catch{invalid();return;}
     }
     finish({status,body,empty:size===0,cache:res.headers["cache-control"]==="no-store",safe:res.headers["set-cookie"]===undefined&&res.headers["x-life-proxy"]===undefined&&res.headers["access-control-allow-origin"]===undefined,transport:"none"});
    });
   });
   req.once("error",error=>{
    const transport=headersSeen?"invalid-response":error?.code==="ECONNRESET"?"connection-reset":error?.code==="ECONNABORTED"?"connection-aborted":"unknown-network";
    finish({status:0,body:null,cache:false,transport});
   });
   timer=setTimeout(()=>{finish({status:0,body:null,cache:false,transport:"client-timeout"});req.destroy();},budget);
   req.end();
  });
 }
 let directDown=false;
 async function compareOutage(budget) {
  const [browserResult,directResult]=await Promise.allSettled([restartRead("down",budget),directRestartRead("down",budget)]);
  // Wait for both observations while the host remains verified stopped. Never
  // suppress an assertion or accept a direct or browser client timeout.
  assert.equal(directResult.status,"fulfilled");
  const direct=directResult.value;
  assert(direct.transport==="none"&&unavailable.has(direct.status));
  console.log("QA restart gateway policy client=direct empty="+Number(Boolean(direct.empty))+" cache="+Number(Boolean(direct.cache))+" safe="+Number(Boolean(direct.safe)));
  assert(direct.empty&&direct.cache&&direct.safe);
  console.log("PROD_RESTART_DIRECT_DOWN status="+direct.status+" transport="+direct.transport);
  directDown=true;
  assert.equal(browserResult.status,"fulfilled");
  return browserResult.value;
 }
 async function awaitRead(phase,deadline) {
  const until=performance.now()+deadline;
  while(performance.now()<until){
   const remaining=Math.floor(until-performance.now());
   if(remaining<=0)break;
   const budget=Math.min(25000,remaining);
   const r=phase==="down"&&!directDown?await compareOutage(budget):await restartRead(phase,budget);
   if(performance.now()>=until)break;
   const gateway=unavailable.has(r.status)&&r.transport==="none";
   const disconnected=r.status===0&&[...disconnectCodes.values()].includes(r.transport);
   if(gateway||(phase==="up"&&disconnected)){
    if(phase==="down"){
     console.log("QA restart gateway policy client=browser empty="+Number(Boolean(r.empty))+" cache="+Number(Boolean(r.cache))+" safe="+Number(Boolean(r.safe)));
     assert(directDown&&gateway&&r.empty&&r.cache&&r.safe);
     const current=(await a.page.context().cookies()).find(c=>c.name==="__Host-life");
     assert.deepEqual(current,a.cookie);
     console.log("PROD_RESTART_DOWN status="+r.status+" transport="+r.transport);
     return;
    }
   }else{
    assert.equal(r.transport,"none");assert.equal(r.cache,true);sameTasks(r);
    if(phase==="up"){
     console.log("PROD_RESTART_UP status=200");
     return;
    }
   }
   await delay(200);
  }
  throw Error("bounded restart observation expired");
 }
 const control="/run/life-restart-control/";
 function marker(name) {
  try {return readFileSync(control+name,"utf8");}
  catch(error){if(error?.code==="ENOENT")return null;throw error;}
 }
 async function awaitMarker(name,value,deadline) {
  const until=performance.now()+deadline;
  while(performance.now()<until){
   const current=marker(name);
   if(current!==null){assert.equal(current,value+"\n");return;}
   await delay(100);
  }
  throw Error("bounded host restart marker expired");
 }
 step="restart waiting for verified stop";
 assert.equal(marker("stopped"),null);assert.equal(marker("started"),null);
 sameTasks(await a.call("/api/tasks"));
 step="restart independent HTTPS baseline";
 const directBaseline=await directRestartRead("baseline",6000);
 assert.equal(directBaseline.transport,"none");assert.equal(directBaseline.cache,true);assert.equal(directBaseline.safe,true);sameTasks(directBaseline);
 console.log("PROD_RESTART_DIRECT_BASELINE_PASS");
 step="restart waiting for verified stop";
 console.log("PROD_RESTART_READY");
 await awaitMarker("stopped","STOPPED",30000);
 assert.equal(marker("started"),null);
 step="restart outage observation";
 await awaitRead("down",30000);
 step="restart waiting for verified start";
 await awaitMarker("started","STARTED",30000);
 assert.equal(marker("stopped"),"STOPPED\n");
 step="restart authenticated recovery";
 await awaitRead("up",60000);
 step="restart task receipt replay";
 const replay=await a.call("/api/tasks",task,{key});
 assert.equal(replay.status,200);assert.deepEqual(replay.body,created.body);
 sameTasks(await a.call("/api/tasks"));
 step="restart journal inbox persisted data";
 const restoredDiary=await a.call("/api/journal");
 assert.equal(restoredDiary.status,200);assert.deepEqual(restoredDiary.body,diary);
 const restoredInbox=await a.call("/api/inbox");
 assert.equal(restoredInbox.status,200);
 assert.equal(restoredInbox.body.length,1);assert.equal(restoredInbox.body[0].id,added.body.id);
 console.log("PRODUCTION_BROWSER_PASS");
} catch {
 console.error("QA failed at "+step);
 process.exitCode=1;
} finally { await browser?.close(); }
